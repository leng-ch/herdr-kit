// Run: node ~/.config/herdr-app/mods/pr/local.test.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocal, parseStatus, parseLog } from "./local.js";
import { parseDiff } from "./diff.js";

assert.deepEqual(parseStatus(" M a.txt\0R  new name.txt\0old.txt\0?? fresh.txt\0?? dir/x\0"), { changed: 4, untracked: ["fresh.txt", "dir/x"] });
assert.deepEqual(parseStatus(""), { changed: 0, untracked: [] });
assert.deepEqual(parseLog("abc\tAnn Lee\t2026-01-05T08:00:00+00:00\tFix\ta tab\n"), [{ sha: "abc", author: "Ann Lee", at: "2026-01-05T08:00:00+00:00", subject: "Fix\ta tab" }]);

const run = (command, args, options = {}) => new Promise((resolve) => execFile(command, args, { cwd: options.cwd, maxBuffer: 1 << 24 }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr })));
const local = createLocal(run);
const root = realpathSync(mkdtempSync(join(tmpdir(), "pr-local-")));
const git = (...args) => run("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: root });
try {
  assert.equal((await local.load(root)).reason, "no-git");
  await git("init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "one\ntwo\n");
  writeFileSync(join(root, "gone.txt"), "x\n");
  await git("add", "."); await git("commit", "-q", "-m", "First");
  await git("checkout", "-q", "-b", "feature");
  writeFileSync(join(root, "a.txt"), "one\nTWO\n");
  await git("commit", "-q", "-am", "Change two");
  writeFileSync(join(root, "a.txt"), "one\nTWO\nthree\n");
  await git("rm", "-q", "gone.txt");
  mkdirSync(join(root, "sub dir"));
  writeFileSync(join(root, "sub dir", "new file.txt"), "fresh\n");

  const loaded = await local.load(join(root, "sub dir"));
  assert.equal(loaded.ok, true);
  const { cwd, branch, base, commits, changed, untracked, hiddenNew } = loaded.local;
  assert.deepEqual({ cwd, branch, base, changed, untracked, hiddenNew }, { cwd: root, branch: "feature", base: "main", changed: 3, untracked: 1, hiddenNew: 0 });
  assert.deepEqual(commits.map((commit) => commit.subject), ["Change two"]);
  const diff = parseDiff(loaded.diff);
  assert.deepEqual(diff.files.map((file) => [file.path, file.status, file.add, file.del]), [["a.txt", "M", 2, 1], ["gone.txt", "D", 0, 1], ["sub dir/new file.txt", "A", 1, 0]]);

  await git("add", "-A"); await git("commit", "-q", "-m", "Rest");
  await git("checkout", "-q", "main");
  writeFileSync(join(root, "a.txt"), "edited\n");
  const onParent = await local.load(root);
  assert.equal(onParent.local.base, null, "the parent branch itself shows the changes that are not committed");
  assert.deepEqual([onParent.local.commits, onParent.local.changed], [[], 1]);
  assert.deepEqual(parseDiff(onParent.diff).files.map((file) => file.path), ["a.txt"]);
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log("local: ok");
