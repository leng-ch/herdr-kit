// Run: node clones.test.mjs
// Real git repositories in a temporary folder. No network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remoteKey, remoteOf, checkClone, findClone, withClone } from "./clones.js";

assert.equal(readFileSync(new URL("./clones.js", import.meta.url), "utf8"), readFileSync(new URL("../viewer/clones.js", import.meta.url), "utf8"), "pr/clones.js and viewer/clones.js are the same");

for (const [url, key] of [
  ["https://github.com/Acme/Pay.git", "github.com/acme/pay"],
  ["https://user:token@GitHub.com/acme/pay/", "github.com/acme/pay"],
  ["git@github.com:acme/pay.git", "github.com/acme/pay"],
  ["ssh://git@github.com:22/acme/pay", "github.com/acme/pay"],
  ["ssh://git@ssh.github.com:443/acme/pay.git", "github.com/acme/pay"],
  ["github.com:acme/pay.js", "github.com/acme/pay.js"],
  ["/srv/git/acme/pay.git", null], ["file:///srv/acme/pay", null], ["https://github.com/pay", null], ["https://example.com/github.com/acme/pay", null],
]) assert.equal(remoteKey(url), key, url);
assert.equal(remoteOf({ host: "github.com", owner: "acme", name: "pay" }, "origin\tgit@github.com:me/pay.git (fetch)\norigin\tgit@github.com:acme/pay.git (push)\nup\thttps://github.com/ACME/pay (fetch)\n"), "up", "the fetch address of a fork counts, not where it pushes");

const root = realpathSync(mkdtempSync(join(tmpdir(), "clones-")));
try {
  const run = async (command, args) => { try { return { code: 0, stdout: execFileSync(command, args, { stdio: "pipe" }).toString(), stderr: "" }; } catch (error) { return { code: error.status, stdout: "", stderr: String(error.stderr) }; } };
  const make = (name, url) => { const dir = join(root, name); mkdirSync(join(dir, "sub"), { recursive: true }); execFileSync("git", ["init", "-q", dir]); if (url) execFileSync("git", ["-C", dir, "remote", "add", "origin", url]); return dir; };
  const pay = make("-pay it", "git@github.com:Acme/Pay.git"), other = make("other", "https://github.com/acme/other"), enterprise = make("ghe", "https://git.corp.com/acme/pay"), none = make("none");
  const where = { host: "github.com", owner: "acme", name: "pay", number: 1 };
  assert.deepEqual(await checkClone(where, join(pay, "sub"), { run }), { ok: true, dir: pay }, "a folder in the clone gives the clone");
  for (const folder of [other, enterprise, none, root, join(root, "gone"), "relative", null]) { const found = await checkClone(where, folder, { run }); assert.equal(found.ok, false, String(folder)); assert.ok(found.reason); }
  assert.equal(await findClone(where, { run, folders: [other, root, pay], known: null }), pay);
  assert.equal(await findClone(where, { run, folders: [other], known: { "github.com/acme/pay": pay } }), pay, "the known folder");
  assert.equal(await findClone(where, { run, folders: [pay], known: { "github.com/acme/pay": join(root, "gone") } }), pay, "a known folder that is gone");
  assert.equal(await findClone(where, { run, folders: [other] }), null);
  assert.equal(await findClone(where, { run: async () => { throw new Error("no git"); }, folders: [pay] }), null);
  const known = { "a/b/c": "/x" };
  assert.deepEqual(withClone(known, { ...where, owner: "ACME" }, pay), { "a/b/c": "/x", "github.com/acme/pay": pay });
  assert.deepEqual(known, { "a/b/c": "/x" }, "the old value stays");
  assert.deepEqual(withClone(null, where, pay), { "github.com/acme/pay": pay });
} finally { rmSync(root, { recursive: true, force: true }); }
console.log("clones ok");
