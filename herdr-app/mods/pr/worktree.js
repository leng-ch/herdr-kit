// The worktree of a pull request: where it goes, how it is made, what is in it, and when it
// can go away. createWorktree(run) takes the function that runs a program, as createLocal
// does. run(command, args, { cwd, timeout }) resolves { code, stdout, stderr }.
//
// A call never throws: it resolves { ok: true, ... } or { ok: false, reason, message }.
// Nothing here uses --force, and only remove() removes something.

import { parseLog } from "./local.js";

const SLOW = 600000;
const MAX_PATHS = 100;
export const MAX_LIST = 1000;
const LOG_FORMAT = "%h%x09%an%x09%aI%x09%s";
// A relative core.hooksPath points into the worktree, so a checkout could run a file of the
// pull request. exec has no env option, and gh gives its environment to git.
const NO_HOOKS = ["GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=core.hooksPath", "GIT_CONFIG_VALUE_0=/dev/null"];

const isOid = (oid) => /^[0-9a-f]{40,64}$/.test(oid ?? "");
const refuse = (reason, message, more) => ({ ok: false, reason, message, ...more });

// The line of the output that says what is wrong: git writes its progress before it.
function why(result) {
  const lines = String(result.stderr || result.stdout || "").slice(-10000).split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => /^(fatal|error):/.test(line)) ?? lines[lines.length - 1] ?? "The command ended with code " + result.code + ".";
}

// The answer of "git worktree list --porcelain -z". The first one is the main worktree.
export function parseWorktrees(text) {
  const list = [];
  let entry = null;
  for (const field of String(text ?? "").split("\0")) {
    if (!field) { entry = null; continue; }
    const space = field.indexOf(" ");
    const key = space < 0 ? field : field.slice(0, space), value = space < 0 ? "" : field.slice(space + 1);
    if (key === "worktree") list.push(entry = { path: value, main: !list.length, locked: false, detached: false });
    else if (entry && (key === "locked" || key === "detached")) entry[key] = true;
  }
  return list;
}

// The answer of "git status --porcelain -z": a renamed file has its old path as the next field.
// At most MAX_LIST files: a folder of packages can have more than the engine can read in one run.
export function parseFiles(text) {
  const fields = String(text ?? "").split("\0"), files = [];
  for (let index = 0; index < fields.length && files.length < MAX_LIST; index++) {
    if (fields[index].length < 4) continue;
    const state = fields[index].slice(0, 2);
    files.push({ state: state.trim(), path: fields[index].slice(3) });
    if (/[RC]/.test(state)) index++;
  }
  return files;
}

export function createWorktree(run) {
  const call = async (command, args, options) => {
    try {
      return await run(command, args, options);
    } catch (error) {
      return { code: -1, stdout: "", stderr: String(error?.message ?? error) };
    }
  };
  const safe = (command, args, options) => call("env", [...NO_HOOKS, command, ...args], options);
  const git = (cwd, args, timeout) => safe("git", args, timeout ? { cwd, timeout } : { cwd });

  // ls also finds a link that points to nothing. When ls cannot run, the answer is yes.
  const exists = async (path) => (await call("ls", ["-d", "--", path], {})).code <= 0;

  // The root of the worktree that dir is, as git writes it, or null for a folder inside one.
  async function rootOf(dir) {
    const inside = await git(dir, ["rev-parse", "--show-prefix"]);
    if (inside.code !== 0 || inside.stdout.trim()) return null;
    const root = await git(dir, ["rev-parse", "--show-toplevel"]);
    return root.code === 0 ? root.stdout.replace(/\n$/, "") : null;
  }

  async function list(clone) {
    const result = await git(clone, ["worktree", "list", "--porcelain", "-z"]);
    return result.code === 0 ? { ok: true, entries: parseWorktrees(result.stdout) } : refuse("git", why(result));
  }

  // Finds dir in the worktrees of clone. It is never the main worktree, or the clone itself.
  async function find(dir, clone) {
    const known = await list(clone);
    if (!known.ok) return known;
    const root = await rootOf(dir);
    const entry = root && known.entries.find((item) => item.path === root);
    if (!entry) return refuse("unlisted", dir + " is not a worktree of " + clone + ".");
    if (entry.main || root === await rootOf(clone)) return refuse("main", dir + " is your own checkout.");
    return { ok: true, entry };
  }

  // headOid is the commit that Herdr checked out: the head of a fork is in no remote ref.
  // changed and unpushed stop at MAX_LIST. locked: git does not remove this worktree.
  async function state(dir, headOid) {
    if (!isOid(headOid)) return refuse("git", "Herdr does not know which commit it checked out.");
    // First, so that the files and the commits are the last thing read before a removal.
    const known = await list(dir), root = await rootOf(dir);
    if (!known.ok) return known;
    const status = await git(dir, ["--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=none"]);
    if (status.code !== 0) return refuse("git", why(status));
    const log = await git(dir, ["rev-list", "--max-count=" + MAX_LIST, "--format=" + LOG_FORMAT, "HEAD", "--not", "--remotes", headOid]);
    if (log.code !== 0) return refuse("git", why(log));
    const files = parseFiles(status.stdout);
    // rev-list writes a line "commit <sha>" before each formatted line.
    const commits = parseLog(log.stdout.split("\n").filter((line) => !line.startsWith("commit ")).join("\n"));
    return { ok: true, changed: files.length, files, unpushed: commits.length, commits, locked: known.entries.some((entry) => entry.path === root && entry.locked) };
  }

  // The state when nothing can be lost, or the reason to leave the worktree alone.
  async function clean(dir, headOid) {
    const now = await state(dir, headOid);
    if (!now.ok) return now;
    if (now.changed) return refuse("changed", "The worktree has " + now.changed + (now.changed === 1 ? " file" : " files") + " with changes that are not committed.", { state: now });
    if (now.unpushed) return refuse("unpushed", "The worktree has " + now.unpushed + (now.unpushed === 1 ? " commit that is" : " commits that are") + " not pushed.", { state: now });
    return now;
  }

  return {
    state,

    // The folder for the worktree: the one that exists for this pull request, or a free
    // path. null when git cannot list the worktrees of the clone. Herdr makes a worktree
    // with a detached HEAD, so one on a branch is not ours, also when it has our name.
    async plan(clone, where) {
      const known = await list(clone);
      if (!known.ok) return null;
      const base = clone.replace(/\/+$/, "") + "-pr-" + where.number;
      for (let count = 1; count <= MAX_PATHS; count++) {
        const path = count === 1 ? base : base + "-" + count;
        if (await exists(path) ? (await find(path, clone)).entry?.detached : !known.entries.some((entry) => entry.path === path)) return path;
      }
      return null;
    },

    // Makes the worktree at path, or moves the one that is there to the head of the pull
    // request. idle: the caller knows that no agent works there. knownOid: the commit that
    // Herdr checked out there before, when it knows it. A failure has exists and listed: what
    // is at the path now.
    async create(clone, where, { path, headOid, knownOid = headOid, idle = false }) {
      const now = async () => {
        const known = await list(clone), root = await rootOf(path);
        return { dir: path, exists: await exists(path), listed: known.ok && known.entries.some((entry) => entry.path === path || entry.path === root) };
      };
      const stop = async (reason, message, more) => refuse(reason, message, { ...more, ...await now() });

      if (!isOid(headOid)) return stop("git", "The pull request has no head commit.");
      const reused = await exists(path);
      if (reused) {
        const found = await find(path, clone);
        if (!found.ok) return stop(found.reason, found.message);
        if (!found.entry.detached) return stop("branch", path + " is on a branch, so Herdr does not use it.");
        if (!idle) return stop("busy", "An agent can be at work in " + path + ".");
        const kept = await clean(path, knownOid);
        if (!kept.ok) return stop(kept.reason, kept.message, kept.state && { state: kept.state });
      }
      const repo = (where.host === "github.com" ? "" : where.host + "/") + where.owner + "/" + where.name;
      const made = await safe("gh", ["pr", "checkout", String(where.number), "-R", repo, "--worktree", path, "--detach"], { cwd: clone, timeout: SLOW });
      if (made.code !== 0) return stop("checkout", why(made));
      const head = await git(path, ["rev-parse", "HEAD"]);
      if (head.code !== 0) return stop("git", why(head));
      const got = head.stdout.trim();
      if (got !== headOid) return stop("moved", "The worktree is at " + got.slice(0, 7) + ", and the pull request was at " + headOid.slice(0, 7) + ". Refresh the pull request.", { headOid: got });
      return { ok: true, dir: path, headOid, reused };
    },

    // Removes the worktree when nothing in it can be lost. It reads the state itself: the
    // person can confirm a long time after the state on the screen was read.
    async remove(dir, clone, headOid) {
      const found = await find(dir, clone);
      if (!found.ok) return found;
      if (found.entry.locked) return refuse("locked", "The worktree is locked.");
      const now = await clean(dir, headOid);
      if (!now.ok) return now;
      const result = await git(clone, ["worktree", "remove", "--", dir], SLOW);
      return result.code === 0 ? { ok: true } : refuse("git", why(result));
    },
  };
}
