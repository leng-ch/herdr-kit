// Finds the local clone of a GitHub repository among folders, from the remotes that git
// knows. No network, and no change to a clone. pr/clones.js and viewer/clones.js are the
// same file, because a mod cannot import a file of another mod (clones.test.mjs compares them).
// run(command, args, options) resolves { code, stdout, stderr }, as exec does.

const keyOf = (where) => (where.host + "/" + where.owner + "/" + where.name).toLowerCase();

// GitHub also takes SSH on port 443 of another host.
const hostOf = (host) => host.toLowerCase().replace(/:\d+$/, "").replace(/^ssh\.github\.com$/, "github.com");

// "https://host/owner/name.git", "ssh://git@host:22/owner/name" and "git@host:owner/name"
// -> "host/owner/name" in lower case, or null.
export function remoteKey(url) {
  const match = /^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/]+)\/(.+)$/i.exec(url) ?? /^(?:[^@/:]+@)?([^@/:]+):(?!\/\/)(.+)$/.exec(url);
  if (!match) return null;
  const path = match[2].replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  return /^[^/]+\/[^/]+$/.test(path) ? hostOf(match[1]) + "/" + path.toLowerCase() : null;
}

// The name of the remote that is this repository, from the output of "git remote -v", or null.
export function remoteOf(where, text) {
  const key = keyOf({ ...where, host: hostOf(where.host) });
  for (const line of String(text ?? "").split("\n")) {
    const match = /^([^\t]+)\t(.+) \(fetch\)/.exec(line);
    if (match && remoteKey(match[2]) === key) return match[1];
  }
  return null;
}

export async function checkClone(where, folder, { run }) {
  if (typeof folder !== "string" || !folder.startsWith("/")) return { ok: false, reason: "The folder must have an absolute path." };
  try {
    const top = await run("git", ["-C", folder, "rev-parse", "--show-toplevel"], {});
    if (top.code !== 0) return { ok: false, reason: "This folder is not in a git repository." };
    const dir = top.stdout.replace(/\r?\n$/, "");
    const remotes = await run("git", ["-C", dir, "remote", "-v"], {});
    if (remotes.code === 0 && remoteOf(where, remotes.stdout)) return { ok: true, dir };
    return { ok: false, reason: "This folder has no remote for " + where.owner + "/" + where.name + " on " + where.host + "." };
  } catch (error) {
    return { ok: false, reason: "Git did not answer: " + String(error?.message ?? error) };
  }
}

// known is the value of "pr.clones". Its folder comes first, but it can be gone by now.
export async function findClone(where, { run, folders, known }) {
  for (const folder of new Set([known?.[keyOf(where)], ...(folders ?? [])])) {
    if (!folder) continue;
    const found = await checkClone(where, folder, { run });
    if (found.ok) return found.dir;
  }
  return null;
}

export const withClone = (known, where, dir) => ({ ...known, [keyOf(where)]: dir });
