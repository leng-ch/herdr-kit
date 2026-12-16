// Where the viewer reads: the commit of a pull request in a local clone, the same commit
// from GitHub when there is no clone, or the files of a folder (oid is null). Read only.
// given is { target, host, repo, number, oid, clone, changed }, see the props of main.js.
// run(command, args, options) is exec, readText(path) is readTextFile.

import { remoteOf } from "./clones.js";
import { parseGrep, PER_FILE } from "./search.js";

export const MAX_FILE = 1024 * 1024;
export const MAX_PATHS = 50000; // Herdr needs about 100 ms for a search of this list, and stops a script at 500 ms.
const MAX_LINES = 100000; // The Editor needs about 50 ms for them, also when they are empty.
const MAX_OUTPUT = 4000000;
const SLOW = 120000;

const firstLine = (text) => String(text ?? "").trim().split("\n", 1)[0].slice(0, 500);
const no = (message) => ({ ok: false, message });
const TOO_LARGE = "This file is larger than 1 MiB. The viewer does not show it.";
const TOO_LONG = "This file has more than 100,000 lines. The viewer does not show it.";
const BINARY = "This file is binary. The viewer does not show it.";
const NOT_FILE = "This is not a file.";
const ABSENT = "This file does not exist in this version.";
const NEWER = "The pull request has a newer commit. Press Refresh in the pull request pane, then open the file again.";

export const keyOf = (given) => given.target + "\n" + (given.oid ?? "");

export function createSource(given, { run, readText }) {
  const { host, oid, clone, number } = given;
  const [owner, name] = String(given.repo ?? "").split("/");
  let checked = null;

  const call = async (command, args, options = {}) => {
    try {
      return await run(command, args, options);
    } catch (error) {
      return { code: -1, stdout: "", stderr: String(error?.message ?? error) };
    }
  };
  const git = (args, options) => call("git", ["-C", clone, ...args], options);
  const hasCommit = async () => (await git(["cat-file", "-e", oid + "^{commit}"])).code === 0;

  // Gets the commit of the pull request. The empty refmap and the other options keep every
  // ref of the clone and FETCH_HEAD as they are: git only adds objects.
  async function fetchCommit() {
    const remotes = await git(["remote", "-v"]);
    if (remotes.code !== 0) return "The local clone did not answer: " + firstLine(remotes.stderr);
    const remote = remoteOf({ host, owner, name }, remotes.stdout);
    if (!remote || !Number.isInteger(number)) return "The local clone has no remote for " + given.repo + ".";
    const fetched = await git(["fetch", "--quiet", "--no-tags", "--no-prune", "--no-write-fetch-head", "--no-recurse-submodules", "--no-auto-gc", "--refmap=", "--", remote, "refs/pull/" + number + "/head"], { timeout: SLOW });
    if (await hasCommit()) return null;
    return fetched.code === 0 ? NEWER : "Git could not get the commit: " + firstLine(fetched.stderr);
  }

  async function prepare() {
    if (oid === null) return "folder";
    if (!/^[0-9a-f]{40,64}$/i.test(oid)) { source.message = "The pull request pane gave no commit. Press Refresh there."; return "none"; }
    if (!clone) return "github";
    source.message = (await hasCommit()) ? null : await fetchCommit();
    return source.message ? "github" : "clone";
  }

  // This gives one character for each byte of UTF-8. The engine of Herdr has no TextEncoder, and a loop is slow.
  const bytesOf = (text) => unescape(encodeURIComponent(text)).length;
  const asText = (text) => (text.length > MAX_FILE ? no(TOO_LARGE) : text.includes("\0") ? no(BINARY) : text.split("\n", MAX_LINES + 1).length > MAX_LINES ? no(TOO_LONG) : { ok: true, text });

  async function readFolder(path) {
    try {
      const text = await readText(clone.replace(/\/$/, "") + "/" + path);
      return text === null ? no(ABSENT) : asText(text);
    } catch {
      return no("This file is binary, larger than 1 MiB, or not readable.");
    }
  }

  async function readClone(path) {
    const entry = await git(["--literal-pathspecs", "ls-tree", "-z", "-l", oid, "--", path]);
    if (entry.code !== 0) return no("Git did not read this file: " + firstLine(entry.stderr));
    const found = /^\d+ (\w+) \S+ +(\S+)\t/.exec(entry.stdout);
    if (!found) return no(ABSENT);
    if (found[1] !== "blob") return no(NOT_FILE);
    if (+found[2] > MAX_FILE) return no(TOO_LARGE);
    const shown = await git(["show", oid + ":" + path]);
    return shown.code === 0 ? asText(shown.stdout) : no("Git did not read this file: " + firstLine(shown.stderr));
  }

  // For a folder or a submodule GitHub gives a JSON description, also with this Accept header.
  // A real JSON file can have the same text, so -i asks for the headers: only the type of the
  // answer tells the two apart.
  // gh refuses a text that has an escape character unless a flag allows it, and an older gh
  // does not know that flag.
  async function readGithub(path) {
    const args = ["api", "-i", ...(host === "github.com" ? [] : ["--hostname", host]), "-H", "Accept: application/vnd.github.raw", "repos/" + owner + "/" + name + "/contents/" + path.split("/").map(encodeURIComponent).join("/") + "?ref=" + oid];
    let result = await call("gh", [...args, "--allow-escape-sequences"]);
    if (result.code !== 0 && /unknown flag/i.test(result.stderr)) result = await call("gh", args);
    if (result.code === 0) {
      const blank = /\r?\n\r?\n/.exec(result.stdout);
      if (!blank) return no("GitHub did not give this file: the answer has no type.");
      if (/^content-type: *application\/json/im.test(result.stdout.slice(0, blank.index))) return no(NOT_FILE);
      const text = result.stdout.slice(blank.index + blank[0].length);
      return text.length <= MAX_FILE && bytesOf(text) > MAX_FILE ? no(TOO_LARGE) : asText(text);
    }
    return no(/HTTP 404/.test(result.stderr) ? ABSENT : "GitHub did not give this file: " + firstLine(result.stderr).replace(/^gh: /, ""));
  }

  const source = {
    ...given,
    key: keyOf(given),
    message: null, // Why a local clone was not used.

    // "folder" | "clone" | "github" | "none"
    ready: () => (checked ??= prepare()),

    async read(path) {
      // The path comes from a diff of another person: it must stay in the folder.
      if (!path || path.startsWith("/") || path.split("/").includes("..")) return no("The viewer does not open this path.");
      const mode = await source.ready();
      return mode === "folder" ? readFolder(path) : mode === "clone" ? readClone(path) : mode === "github" ? readGithub(path) : no(source.message);
    },

    // Every file of this version, at most MAX_PATHS (then cut is true). With no clone only the changed files are known (all is false).
    async list() {
      const mode = await source.ready();
      if (mode === "github" || mode === "none") return { ok: true, all: false, paths: source.changed ?? [] };
      const result = await git(mode === "folder" ? ["ls-files", "-z", "-co", "--exclude-standard"] : ["ls-tree", "-r", "-z", "--name-only", oid], { timeout: SLOW });
      if (result.code !== 0) return no("Git did not list the files: " + firstLine(result.stderr));
      const paths = result.stdout.split("\0", MAX_PATHS + 1);
      const cut = paths.length > MAX_PATHS && paths[MAX_PATHS] !== "";
      paths.pop(); // The text after the last NUL, or the first path that is too many.
      return { ok: true, all: true, cut, paths };
    },

    // args is the pattern and the files, from search.js. local is false when there is no clone to search.
    // The shell only cuts the output: every argument goes to git as it is.
    async grep(args) {
      const mode = await source.ready();
      if (mode === "github" || mode === "none") return { ok: false, local: false, message: "This needs a local clone of " + given.repo + "." };
      const at = args.lastIndexOf("--");
      const options = ["-C", clone, "grep", "--no-color", "--no-recurse-submodules", "-n", "-z", "--column", "-I", "-m", String(PER_FILE), ...args.slice(0, at)];
      const rest = [...(mode === "folder" ? ["--untracked"] : [oid]), ...args.slice(at)];
      const result = await call("sh", ["-c", 'git "$@" | head -c ' + MAX_OUTPUT, "sh", ...options, ...rest], { timeout: SLOW });
      // The exit code is the one of head: only the text of an error tells that git failed.
      if (result.code !== 0 || (!result.stdout && /^(fatal|error|usage):|not found/m.test(result.stderr))) return no("Git did not search: " + firstLine(result.stderr));
      return { ok: true, ...parseGrep(result.stdout, mode === "folder" ? "" : oid + ":") };
    },
  };
  return source;
}
