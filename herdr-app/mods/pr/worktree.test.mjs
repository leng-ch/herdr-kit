// Run: node ~/.config/herdr-app/mods/pr/worktree.test.mjs
// Real git in temporary folders. The gh on the PATH is a small script that does what
// "gh pr checkout --worktree --detach" does with git.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorktree, MAX_LIST, parseFiles, parseWorktrees } from "./worktree.js";

assert.deepEqual(parseWorktrees("worktree /a b\0HEAD 1\0branch refs/heads/main\0\0worktree /c\nd\0HEAD 2\0detached\0locked why not\0\0worktree /e\0HEAD 3\0detached\0locked\0\0"),
  [{ path: "/a b", main: true, locked: false, detached: false }, { path: "/c\nd", main: false, locked: true, detached: true }, { path: "/e", main: false, locked: true, detached: true }]);
assert.deepEqual(parseFiles(" M a.txt\0R  new name.txt\0old.txt\0?? x\0"), [{ state: "M", path: "a.txt" }, { state: "R", path: "new name.txt" }, { state: "??", path: "x" }]);

assert.equal(parseFiles("?? x\0".repeat(5000)).length, MAX_LIST, "the list has a limit");

const root = realpathSync(mkdtempSync(join(tmpdir(), "pr worktree-")));
const at = (...parts) => join(root, ...parts);
const env = {
  PATH: at("bin") + ":" + process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com",
};
let calls = [], before = null;
const exec = (command, args, options = {}) => new Promise((resolve) => execFile(command, args, { cwd: options.cwd, env, maxBuffer: 1 << 24 }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr })));
const run = async (command, args, options) => {
  calls.push({ command, args, options });
  await before?.(args);
  return exec(command, args, options);
};
const git = async (cwd, ...args) => {
  const result = await exec("git", args, { cwd });
  assert.equal(result.code, 0, args.join(" ") + ": " + result.stderr);
  return result.stdout.trim();
};
const worktree = createWorktree(run);
const clone = at("my clone"), origin = at("origin.git"), fork = at("fork"), marker = at("hook ran");
const where = { host: "github.com", owner: "o", name: "r", number: 7 };
const NO_HOOKS = ["GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=core.hooksPath", "GIT_CONFIG_VALUE_0=/dev/null"];
const path = clone + "-pr-7";
const listed = async () => parseWorktrees(await git(clone, "worktree", "list", "--porcelain", "-z")).map((entry) => entry.path);

// A refusal must leave the folder, its HEAD, its files and the list of worktrees as they were.
async function refused(reason, action, dir = path) {
  const look = async () => [await listed(), existsSync(dir), existsSync(join(dir, ".git")) && [await git(dir, "rev-parse", "HEAD"), await git(dir, "status", "--porcelain", "-uall")]];
  const then = await look();
  calls = [];
  const result = await action();
  assert.deepEqual([result.ok, result.reason], [false, reason], JSON.stringify(result));
  assert.ok(result.message);
  assert.deepEqual(await look(), then, reason + " changed something");
  assert.equal(calls.some(({ args }) => args.includes("gh") || (args.includes("worktree") && !args.includes("list"))), false, reason + " ran a command that changes a worktree");
  return result;
}

try {
  mkdirSync(at("bin"));
  writeFileSync(at("bin", "gh"), `#!/bin/sh
if [ -f "${at("gh fails")}" ]; then
  [ -s "${at("gh fails")}" ] && mkdir "$7"
  echo "Preparing worktree" >&2; echo "fatal: no space left" >&2; exit 1
fi
if [ -e "$7" ]; then
  cd "$7" && git fetch -q --no-tags origin "refs/pull/$3/head" && git checkout -q --detach FETCH_HEAD
else
  git fetch -q --no-tags origin "refs/pull/$3/head" && git worktree add -q --detach -- "$7" FETCH_HEAD
fi
`);
  chmodSync(at("bin", "gh"), 0o755);

  // The pull request comes from a fork: origin has its head only in refs/pull/7/head.
  await git(root, "init", "-q", "--bare", "-b", "main", origin);
  await git(root, "clone", "-q", origin, clone);
  await git(clone, "checkout", "-q", "-b", "main");
  writeFileSync(join(clone, "a.txt"), "one\n");
  // The project has a hook of its own (as husky does), and the pull request changes it.
  mkdirSync(join(clone, ".hooks"));
  writeFileSync(join(clone, ".hooks", "post-checkout"), '#!/bin/sh\necho project > "' + marker + '"\n');
  chmodSync(join(clone, ".hooks", "post-checkout"), 0o755);
  await git(clone, "add", "."); await git(clone, "commit", "-q", "-m", "First"); await git(clone, "push", "-q", "origin", "main");
  await git(root, "clone", "-q", origin, fork);
  writeFileSync(join(fork, ".hooks", "post-checkout"), '#!/bin/sh\necho pull request > "' + marker + '"\n');
  const commit = async (text) => {
    writeFileSync(join(fork, "a.txt"), text);
    await git(fork, "add", "."); await git(fork, "commit", "-q", "-m", "Change " + text.trim());
    await git(fork, "push", "-q", "-f", "origin", "HEAD:refs/pull/7/head");
    return git(fork, "rev-parse", "HEAD");
  };
  const oid = await commit("two\n");
  await git(clone, "config", "core.hooksPath", ".hooks");
  const create = (more) => worktree.create(clone, where, { path, headOid: oid, ...more });

  { // The path: free, never an existing folder that is not ours.
    assert.equal(await worktree.plan(clone, where), path);
    assert.equal(await worktree.plan(clone + "/", where), path);
    mkdirSync(path);
    assert.equal(await worktree.plan(clone, where), path + "-2");
    symlinkSync(at("nothing"), path + "-2");
    assert.equal(await worktree.plan(clone, where), path + "-3", "a link to nothing is not free");
    await refused("unlisted", () => create({ idle: true }));
    rmSync(path, { recursive: true }); rmSync(path + "-2");
    assert.equal(await worktree.plan(root, where), null, "no clone there");
  }
  { // A worktree on a branch is one that the person made, also with our name.
    await git(clone, "worktree", "add", "-q", "-b", "my-work", path, "main");
    assert.equal(await worktree.plan(clone, where), path + "-2");
    await refused("branch", () => create({ knownOid: oid, idle: true }));
    assert.equal(await git(path, "branch", "--show-current"), "my-work");
    await git(clone, "worktree", "remove", path);
  }
  { // A create that fails says what is there, and removes nothing.
    writeFileSync(at("gh fails"), "");
    const { ok, reason, message, exists, listed: inList } = await create();
    assert.deepEqual([ok, reason, message, exists, inList], [false, "checkout", "fatal: no space left", false, false]);
    writeFileSync(at("gh fails"), "with a folder");
    const left = await create();
    assert.deepEqual([left.ok, left.exists, left.listed, existsSync(path)], [false, true, false, true]);
    rmSync(path, { recursive: true }); rmSync(at("gh fails"));
    const late = createWorktree(async (command, args, options) => {
      const result = await run(command, args, options);
      if (args.includes("gh")) throw new Error("timed out after 600000 ms");
      return result;
    });
    const timeout = await late.create(clone, where, { path, headOid: oid });
    assert.deepEqual([timeout.ok, timeout.message, timeout.exists, timeout.listed], [false, "timed out after 600000 ms", true, true]);
    await git(clone, "worktree", "remove", path);
    assert.equal((await create({ headOid: "--all" })).reason, "git");
  }
  { // A new worktree, at the head of the pull request, with no hook of the pull request.
    await git(clone, "fetch", "-q", "origin", "refs/pull/7/head");
    await git(clone, "worktree", "add", "-q", "--detach", at("control"), "FETCH_HEAD");
    assert.ok(existsSync(marker), "with no protection, a new worktree runs a hook");
    await git(at("control"), "checkout", "-q", "--detach", "HEAD");
    assert.equal(readFileSync(marker, "utf8"), "pull request\n", "with no protection, a checkout in the worktree runs the hook of the pull request");
    await git(clone, "worktree", "remove", at("control"));
    rmSync(marker);

    calls = [];
    assert.deepEqual(await create(), { ok: true, dir: path, headOid: oid, reused: false });
    const gh = calls.find(({ args }) => args.includes("gh"));
    assert.deepEqual([gh.command, gh.args, gh.options], ["env", [...NO_HOOKS, "gh", "pr", "checkout", "7", "-R", "o/r", "--worktree", path, "--detach"], { cwd: clone, timeout: 600000 }]);
    assert.equal(readFileSync(join(path, "a.txt"), "utf8"), "two\n");
    assert.equal(existsSync(marker), false, "no hook runs for a new worktree");
    assert.equal(await git(clone, "rev-parse", "--abbrev-ref", "HEAD"), "main");
    assert.equal(await git(path, "rev-parse", "--abbrev-ref", "HEAD"), "HEAD");
    assert.equal(await worktree.plan(clone, where), path, "the path of our worktree is used again");
    assert.deepEqual(await worktree.state(path, oid), { ok: true, changed: 0, files: [], unpushed: 0, commits: [], locked: false }, "the head of a fork is not work that can be lost");
    calls = [];
    await worktree.create(clone, { ...where, host: "ghe.example.com" }, { path, headOid: oid, idle: true });
    assert.equal(calls.find(({ args }) => args.includes("gh")).args[8], "ghe.example.com/o/r");
  }
  const next = await commit("three\n");
  { // The same worktree again, after a push.
    await refused("busy", () => create({ headOid: next, knownOid: oid }));
    const unknown = await refused("git", () => create({ headOid: next, idle: true }));
    assert.deepEqual([unknown.exists, unknown.listed], [true, true], "a commit that this clone does not have proves nothing");
    assert.deepEqual(await create({ headOid: next, knownOid: oid, idle: true }), { ok: true, dir: path, headOid: next, reused: true });
    assert.equal(readFileSync(join(path, "a.txt"), "utf8"), "three\n");
    assert.equal(existsSync(marker), false, "the hook does not run when the worktree is used again");
    const moved = await create({ headOid: oid, knownOid: next, idle: true });
    assert.deepEqual([moved.ok, moved.reason, moved.headOid, moved.exists, moved.listed], [false, "moved", next, true, true]);
  }
  const remove = (dir = path, from = clone) => worktree.remove(dir, from, next);
  const again = () => create({ headOid: next, idle: true });
  { // A changed file, a new file.
    writeFileSync(join(path, "a.txt"), "edited\n");
    assert.deepEqual(await worktree.state(path, next), { ok: true, changed: 1, files: [{ state: "M", path: "a.txt" }], unpushed: 0, commits: [], locked: false });
    assert.equal((await refused("changed", remove)).state.files.length, 1);
    await refused("changed", again);
    await git(path, "checkout", "-q", "--", "a.txt");
    mkdirSync(join(path, "new dir"));
    writeFileSync(join(path, "new dir", "new file"), "x");
    await git(clone, "config", "status.showUntrackedFiles", "no");
    assert.deepEqual((await worktree.state(path, next)).files, [{ state: "??", path: "new dir/new file" }]);
    await refused("changed", remove);
    await refused("changed", again);
    await git(clone, "config", "--unset", "status.showUntrackedFiles");
    rmSync(join(path, "new dir"), { recursive: true });
  }
  { // A commit on the detached HEAD is lost with the worktree, until a remote has it.
    writeFileSync(join(path, "a.txt"), "fix\n");
    await git(path, "commit", "-q", "-am", "commit the fix");
    const state = await worktree.state(path, next);
    assert.deepEqual([state.changed, state.unpushed, state.commits.map((item) => item.subject)], [0, 1, ["commit the fix"]]);
    assert.equal((await refused("unpushed", remove)).state.unpushed, 1);
    await refused("unpushed", again);
    await git(path, "checkout", "-q", "-b", "keep");
    await refused("unpushed", remove);
    await git(path, "checkout", "-q", "--detach"); await git(path, "push", "-q", "origin", "HEAD:refs/heads/fix");
    assert.equal((await worktree.state(path, next)).unpushed, 0);
  }
  { // Wrong folders, a lock, a commit that is not known.
    await git(clone, "worktree", "lock", "--reason", "mine", path);
    assert.deepEqual(await worktree.state(path, next), { ok: true, changed: 0, files: [], unpushed: 0, commits: [], locked: true });
    await refused("locked", remove);
    await git(clone, "worktree", "unlock", path);
    await refused("main", () => remove(clone), clone);
    await refused("main", () => remove(path, path));
    await refused("main", () => worktree.create(clone, where, { path: clone, headOid: next, idle: true }), clone);
    await refused("unlisted", () => remove(fork), fork);
    mkdirSync(join(path, "sub"));
    await refused("unlisted", () => remove(join(path, "sub")));
    await refused("unlisted", () => remove(at("nothing")));
    for (const oid of [undefined, "", "--all", "f".repeat(40)]) await refused("git", () => worktree.remove(path, clone, oid));
    const broken = createWorktree(async () => { throw new Error("no such program"); });
    assert.deepEqual(await broken.remove(path, clone, next), { ok: false, reason: "git", message: "no such program" });
    assert.equal((await broken.state(path, next)).ok, false);
  }
  { // The last look comes immediately before the removal.
    let reads = 0;
    before = (args) => { if (args.includes("status") && ++reads === 1) writeFileSync(join(path, "late"), "x"); };
    assert.equal((await worktree.state(path, next)).changed, 1);
    before = null;
    await refused("changed", remove);
    rmSync(join(path, "late"));
    calls = [];
    assert.deepEqual(await remove(), { ok: true });
    const names = calls.map(({ args }) => args.slice(4).find((arg) => ["status", "rev-list", "remove", "list", "rev-parse"].includes(arg)));
    assert.deepEqual(names.slice(-3), ["status", "rev-list", "remove"]);
    const last = calls.at(-1);
    assert.deepEqual([last.command, last.args, last.options], ["env", [...NO_HOOKS, "git", "worktree", "remove", "--", path], { cwd: clone, timeout: 600000 }]);
    assert.deepEqual([existsSync(path), (await listed()).includes(path), existsSync(clone)], [false, false, true]);
  }
  { // git still lists a folder that is gone: that path is not free.
    assert.equal((await create({ headOid: next })).ok, true);
    rmSync(path, { recursive: true });
    assert.equal(await worktree.plan(clone, where), path + "-2");
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log("worktree: ok");
