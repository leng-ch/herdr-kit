// A cmd-click on a file path in a terminal. The session of the terminal can work on a pull
// request that is not checked out (pr/link.py keeps which one). Then the path of a file that
// the agent names is not on this disk, or it is another version. This opens the version of the
// pull request in the viewer. It answers "pass" for every other path: the click then does what
// it always did.

import { exec, appHome, readTextFile, panes, run, shared, setShared } from "herdr";
import { findClone } from "./clones.js";

const WAIT = { timeout: 12000 }; // Herdr gives a handler 30 seconds.

// The path of the text, with no line number: "b/x.go:12:3", "x.go#L5-L9" -> "x.go" of them.
export const pathIn = (raw) => raw.replace(/#L\d+(?:-L?\d+)?$/, "").replace(/:\d+(?:[:-]\d+)?$/, "").replace(/^\.\//, "");

// The paths in the repository that the text can mean, the most probable one first. top is the
// root of the repository on this disk and cwd a folder in it, or both are null.
export function candidates(raw, top, cwd) {
  let path = pathIn(raw);
  if (path.startsWith("/")) {
    if (!top || !path.startsWith(top + "/")) return [];
    path = path.slice(top.length + 1);
  } else if (/^(~|[a-z]+:)/i.test(path)) return [];
  const inside = top && cwd?.startsWith(top + "/") ? cwd.slice(top.length + 1) + "/" : "";
  const paths = [path, inside && !raw.startsWith("/") ? inside + path : "", /^[ab]\//.test(path) ? path.slice(2) : ""];
  return [...new Set(paths)].filter((one) => one && !one.split("/").includes(".."));
}

async function call(command, args) {
  try {
    const result = await exec(command, args, WAIT);
    return result.code === 0 ? result.stdout.trim() : null;
  } catch {
    return null;
  }
}

async function linked(terminal) {
  try {
    const { host, owner, name, number } = JSON.parse(await readTextFile(appHome() + "/pr-links/" + terminal + ".json"));
    return host && owner && name && Number.isInteger(number) ? { host, owner, name, number } : null;
  } catch {
    return null;
  }
}

function show(source, props) {
  const open = panes().find((pane) => pane.mod === "viewer" && pane.tab === source.tab);
  if (open) {
    setShared("viewer.goto", { ...props, n: Date.now() });
    run("viewer.show");
    run("pane.focus", { pane: open.pane });
  } else run("pane.split", { direction: "right", ...(source.pane ? { pane: source.pane } : {}), mod: "viewer", props });
}

export async function handleLink({ link, source }) {
  if (link.kind !== "file" || source.machine || !source.terminal || /^file:/i.test(link.raw)) return "pass";
  const where = await linked(source.terminal);
  if (!where) return "pass";
  const repo = where.owner + "/" + where.name, api = (...args) => call("gh", ["api", ...(where.host === "github.com" ? [] : ["--hostname", where.host]), ...args]);
  const git = (...args) => (source.cwd ? call("git", ["-C", source.cwd, ...args]) : null);
  const [top, here, oid, listed] = await Promise.all([git("rev-parse", "--show-toplevel"), git("rev-parse", "HEAD"),
    api("repos/" + repo + "/pulls/" + where.number, "--jq", ".head.sha"),
    api("--paginate", "repos/" + repo + "/pulls/" + where.number + "/files?per_page=100", "--jq", '.[] | select(.status != "removed") | .filename')]);
  if (!oid) return "pass";
  if (link.path && here === oid) return "pass"; // The folder has this version.
  const changed = (listed ?? "").split("\n").filter(Boolean), paths = candidates(link.raw, top, source.cwd);
  let path = paths.find((one) => changed.includes(one));
  // An agent often leaves out the first folders. One changed file that ends like this is enough.
  const ends = path || link.path ? [] : changed.filter((one) => paths.some((part) => part.includes("/") && one.endsWith("/" + part)));
  if (ends.length === 1) path = ends[0];
  // A file that the pull request does not change: the one on this disk is good enough, if there is one.
  if (!path && link.path) return "pass";
  for (const one of path ? [] : paths) {
    if ((await api("repos/" + repo + "/contents/" + one.split("/").map(encodeURIComponent).join("/") + "?ref=" + oid, "--jq", "if type == \"object\" then .type else \"dir\" end")) === "file") { path = one; break; }
  }
  if (!path) return "pass";
  // A clone makes the search in the viewer possible. It is used only when it has the commit: nothing is fetched here.
  const clone = await findClone(where, { run: exec, folders: top ? [top] : [], known: shared("pr.clones") });
  const has = clone && (await call("git", ["-C", clone, "cat-file", "-e", oid + "^{commit}"])) !== null;
  show(source, { target: (where.host + "/" + repo).toLowerCase() + "#" + where.number, host: where.host, repo, number: where.number, oid, clone: has ? clone : null, path, line: link.line ?? 1, changed });
  return "handled";
}
