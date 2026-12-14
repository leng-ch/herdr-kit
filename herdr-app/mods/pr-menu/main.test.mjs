// Run: node ~/.config/herdr-app/mods/pr-menu/main.test.mjs
// Uses the stand-in for Herdr of the pull request pane (../pr/harness.mjs).
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const harness = new URL("../pr/harness.mjs", import.meta.url).href;
registerHooks({ resolve: (specifier, context, next) => (["gpui-kit", "gpui-base", "herdr"].includes(specifier) ? { url: harness, shortCircuit: true } : next(specifier, context)) });
const { world, reset, cx, settle } = await import("../pr/harness.mjs");
const { default: FileMenu, absolutePath } = await import("./main.js");

const git = (top, exists) => async (command, args) => (command === "git" ? top : { code: exists ? 0 : 1, stdout: "" });
assert.deepEqual(await absolutePath(git({ code: 0, stdout: "/repo/\n" }, true), { path: "a/b.go", cwd: "/repo/a", on: null }), { text: "/repo/a/b.go", problem: null });
assert.equal((await absolutePath(git({ code: 0, stdout: "/repo\n" }, false), { path: "gone.go", cwd: "/repo", on: null })).problem, "This file is not in the folder of the terminal.");
assert.deepEqual(await absolutePath(git({ code: 128, stdout: "" }, true), { path: "a.go", cwd: "/tmp", on: null }), { text: "a.go", problem: "The folder of the terminal is not a git repository: this is the path in the repository." });
assert.equal((await absolutePath(git({ code: 0, stdout: "/repo" }, true), { path: "a.go", cwd: null, on: null })).text, "a.go", "no terminal: no git call can say the folder");
assert.equal((await absolutePath(async () => { throw new Error("failed to spawn"); }, { path: "a.go", cwd: "/repo", on: null })).text, "a.go", "a git that cannot start is an answer");
const calls = [];
await absolutePath(async (command, args, options) => { calls.push([command, args, options]); return { code: 0, stdout: "/repo\n" }; }, { path: "with space.txt", cwd: "/repo/sub", on: "box" });
assert.deepEqual(calls, [["git", ["rev-parse", "--show-toplevel"], { cwd: "/repo/sub", on: "box" }], ["test", ["-e", "/repo/with space.txt"], { on: "box" }]]);

// The menu: each item copies, tells the person, and closes the popup.
for (const [id, text] of [["pr-menu-absolute", "/repo/a.txt"], ["pr-menu-relative", "a.txt"]]) {
  reset({ props: { path: "a.txt", cwd: "/repo", on: null, overlay: "o1" }, gh: async (args) => (args[0] === "rev-parse" ? { code: 0, stdout: "/repo\n" } : { code: 0, stdout: "" }) });
  const view = new FileMenu();
  view.init(world.props, cx);
  const { collect } = await import("../pr/harness.mjs");
  collect(view.render(cx));
  assert.ok(world.texts.includes("a.txt") && world.texts.includes("Copy the absolute path"));
  world.clicks.get(id)({}, cx);
  await settle();
  assert.equal(world.clipboard, text);
  assert.deepEqual(world.closed, ["o1"]);
  assert.equal(world.notices[0].body, text);
}
console.log("pr-menu: ok");
