// Run: node ~/.config/herdr-app/mods/session/main.test.mjs
// Drives the panel with the stand-in for Herdr of the pull request pane (../pr/harness.mjs).
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const harness = new URL("../pr/harness.mjs", import.meta.url).href;
registerHooks({ resolve: (specifier, context, next) => (["gpui-kit", "gpui-base", "herdr"].includes(specifier) ? { url: harness, shortCircuit: true } : next(specifier, context)) });
const { world, reset, cx, settle, collect } = await import("../pr/harness.mjs");
const { default: Session, sessionTerminal, groupFiles } = await import("./main.js");

// Which session: the focused terminal, else the agent of the tab of the focused pane.
const two = [{ pane: "p1", terminal: "t1", tab: "a" }, { pane: "p2", terminal: "t2", tab: "a", status: "idle" }, { pane: "p3", terminal: null, mod: "pr", tab: "a" }, { pane: "p4", terminal: "t9", tab: "b", status: "idle" }];
assert.equal(sessionTerminal({ tab: "a", pane: "p1", terminal: "t1" }, two), "t1");
assert.equal(sessionTerminal({ tab: "a", pane: "p3", terminal: null }, two), "t2", "from the pull request pane: the agent of the same tab, not of another tab");
assert.equal(sessionTerminal({ tab: "c", pane: "p8", terminal: null }, two), null);
assert.equal(sessionTerminal(null, two), null);
assert.deepEqual(groupFiles([{ path: "/a", repo: null }, { path: "/r/b", repo: "/r" }]), { artifacts: [{ path: "/a", repo: null }], edited: [{ path: "/r/b", repo: "/r" }] });

const LAYOUT = (active, hidden) => ({ id: "root", children: [{ id: "panel", hidden, children: [{ id: "panel-body", active, children: [{ id: "files" }, { id: "changes" }, { id: "session" }] }] }] });
const scans = {
  "/tr/one.jsonl": { size: 10, files: [
    { path: "/tmp/handoff a.md", tool: "Write", count: 1, at: "x", exists: true, repo: null },
    { path: "/tmp/plan.md", tool: "Write", count: 3, at: "x", exists: false, repo: null },
    { path: "/repo/pkg/a.go", tool: "Edit", count: 2, at: "x", exists: true, repo: "/repo" }],
    tasks: [{ id: "b1", label: "npm run dev", status: "running", output: "/tmp/tasks/b1.output", at: "x" }, { id: "b2", label: "Review the diff", status: "completed", output: null, at: "x" }] },
  "/tr/two.jsonl": { size: 20, files: [{ path: "/tmp/other-session.md", tool: "Write", count: 1, at: "x", exists: true, repo: null }], tasks: [] },
};
function world1(extra = {}) {
  reset({
    panes: [{ pane: "p1", terminal: "t1", tab: "a", cwd: "/repo", branch: "fix", status: "idle" }, { pane: "p2", terminal: "t2", tab: "b", cwd: "/other", branch: "main", status: "idle" }],
    focused: { tab: "a", pane: "p1", terminal: "t1" },
    terminals: [{ address: "t1" }, { address: "t7", parent: "t1", name: "reviewer", status: "working", state: "live" }, { address: "t8", parent: "t2", name: "of two", state: "live" }, { address: "t6", parent: "t1", name: "ended-helper", state: "finished" }],
    layout: LAYOUT("session", false),
    files: { "/app/briefs/t1.json": JSON.stringify({ terminal: "t1", transcript: "/tr/one.jsonl", cwd: "/repo", branch: "fix", pr: "12" }), "/app/briefs/t2.json": JSON.stringify({ terminal: "t2", transcript: "/tr/two.jsonl", cwd: "/other" }) },
    run: async (command, args) => {
      if (command === "python3") { const found = scans[args[1]]; return { code: 0, stdout: JSON.stringify(!found ? { error: "no such file" } : args[2] === String(found.size) ? { same: true } : found), stderr: "" }; }
      if (command === "git") return { code: 0, stdout: " M a.go\n?? b.go\n", stderr: "" };
      if (command === "head") return args[2] === "/tmp/plan.md" ? { code: 1, stdout: "", stderr: "No such file" } : { code: 0, stdout: "# Handoff\nbody", stderr: "" };
      if (command === "tail") return { code: 0, stdout: "server started", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    ...extra,
  });
  const view = new Session();
  view.init(null, cx);
  const draw = () => { collect(view.render(cx)); return world.texts.join("\n"); };
  const click = async (id) => { draw(); const handler = world.clicks.get(id); if (!handler) throw new Error("no button " + id); handler({}, cx); await settle(); return draw(); };
  return { view, draw, click };
}

{ // The session of the focused terminal: its files in two groups, its tasks, its folder.
  const { view, draw, click } = world1();
  draw(); await settle();
  let text = draw();
  for (const part of ["Session", "t1", "~" === "" ? "" : "/repo", "fix", "#12", "handoff a.md", "plan.md (deleted)", "3 edits", "a.go", "/repo/pkg", "2 uncommitted files in the folder.", "npm run dev", "running", "Review the diff", "done", "reviewer", "agent t7 · working"]) assert.ok(text.includes(part), part);
  assert.equal(text.includes("other-session.md"), false, "nothing of another session");
  assert.equal(text.includes("of two") || text.includes("ended-helper"), false, "a helper of another agent, or one that ended, is not listed");
  assert.deepEqual(world.calls.filter((call) => call.command === "python3").map((call) => call.args), [["/app/mods/session/scan.py", "/tr/one.jsonl"]]);
  // Copy the path, with the button and with a right click.
  await click("ses-a-0-copy");
  assert.equal(world.clipboard, "/tmp/handoff a.md");
  assert.ok(draw().includes("Copied /tmp/handoff a.md"));
  world.rights.get("ses-e-0")({}, cx);
  assert.equal(world.clipboard, "/repo/pkg/a.go");
  await click("ses-folder-copy");
  assert.equal(world.clipboard, "/repo");
  // A click shows the file; back goes to the lists.
  text = await click("ses-a-0");
  assert.ok(text.includes("# Handoff\nbody") && text.includes("handoff a.md") && !text.includes("npm run dev"));
  assert.deepEqual(world.calls.at(-1), { command: "head", args: ["-c", "400000", "/tmp/handoff a.md"], options: undefined });
  await click("session-view-copy");
  assert.equal(world.clipboard, "/tmp/handoff a.md");
  text = await click("session-back");
  assert.ok(text.includes("npm run dev"));
  assert.ok((await click("ses-a-1")).includes("This file is not there now."));
  await click("session-back");
  // A task with an output shows its end; one with none has no click.
  assert.ok((await click("ses-t-0")).includes("server started"));
  assert.equal(world.calls.at(-1).command, "tail");
  await click("session-back");
  draw(); assert.equal(world.clicks.has("ses-t-1"), false);
  await click("ses-h-0");
  assert.deepEqual(world.runs.at(-1), ["agent.focus", { terminal: "t7" }]);
  await click("ses-changes");
  assert.deepEqual(world.runs.at(-1), ["layout.select", { stack: "panel-body", child: "changes" }]);
  // The next look asks only if the transcript grew, and keeps the lists when it did not.
  world.timers[0](cx); await settle();
  assert.deepEqual(world.calls.filter((call) => call.command === "python3").at(-1).args, ["/app/mods/session/scan.py", "/tr/one.jsonl", "10"]);
  assert.ok(draw().includes("handoff a.md"));
  assert.equal(world.calls.filter((call) => call.command === "git").length, 1, "the folder is not counted at each look");

  // The focus goes to another terminal: its session only, and the viewer closes.
  await click("ses-a-0");
  world.focused = { tab: "b", pane: "p2", terminal: "t2" };
  draw(); await settle();
  text = draw();
  assert.ok(text.includes("other-session.md") && text.includes("t2"));
  for (const gone of ["handoff a.md", "a.go", "npm run dev", "reviewer", "# Handoff", "#12", "Copied"]) assert.equal(text.includes(gone), false, gone + " of the first session is gone");
  assert.equal(view.viewing, null);
  assert.ok(text.includes("of two"));
}
{ // An answer that comes late, for the terminal that had the focus before, changes nothing.
  let release;
  const { view, draw } = world1();
  const run = world.run;
  world.run = async (command, args, options) => { if (command === "python3" && args[1] === "/tr/one.jsonl") await new Promise((resolve) => { release = resolve; }); return run(command, args, options); };
  draw();
  await new Promise((resolve) => setTimeout(resolve));
  world.focused = { tab: "b", pane: "p2", terminal: "t2" };
  draw();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(draw().includes("other-session.md"), "the session of t2 does not wait for the answer of t1");
  release();
  await new Promise((resolve) => setTimeout(resolve, 20)); await settle();
  const text = draw();
  assert.equal(view.terminal, "t2");
  assert.ok(text.includes("other-session.md") && !text.includes("handoff a.md"), "the late answer of t1 is not shown for t2");
}
{ // A brief that is read late, for the terminal that had the focus before, changes nothing.
  let release;
  const { draw } = world1();
  world.read = async (path) => { if (path.endsWith("/t1.json")) await new Promise((resolve) => { release = resolve; }); return world.files[path] ?? null; };
  draw();
  await new Promise((resolve) => setTimeout(resolve));
  world.focused = { tab: "b", pane: "p2", terminal: "t2" };
  draw();
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  await new Promise((resolve) => setTimeout(resolve, 20)); await settle();
  const text = draw();
  assert.ok(text.includes("other-session.md") && !text.includes("#12") && !text.includes("handoff a.md"), "the pull request of t1 is not shown for t2");
}
{ // Two quick changes of the focus: the loads of both run, and the last terminal wins.
  const { view, draw } = world1();
  draw(); await settle();
  world.focused = { tab: "b", pane: "p2", terminal: "t2" };
  draw();
  world.focused = { tab: "a", pane: "p1", terminal: "t1" };
  draw();
  await settle();
  const text = draw();
  assert.equal(view.terminal, "t1");
  assert.ok(text.includes("handoff a.md") && !text.includes("other-session.md"), "two quick changes of focus end on the session of the last one");
}
{ // What the panel says when it has no session to show.
  const cases = [
    [{ files: {} }, "No Claude Code session is known for t1."],
    [{ files: { "/app/briefs/t1.json": "{not json" } }, "No Claude Code session is known for t1."],
    [{ files: { "/app/briefs/t1.json": JSON.stringify({ transcript: "/tr/none.jsonl" }) } }, "no such file"],
    [{ focused: { tab: "a", pane: "p1", terminal: "box/t1" }, panes: [{ pane: "p1", terminal: "box/t1", tab: "a" }] }, "This terminal is on another machine."],
    [{ focused: null }, "No terminal has the focus."],
  ];
  for (const [extra, expected] of cases) {
    const { draw } = world1(extra);
    draw(); await settle();
    assert.ok(draw().includes(expected), expected);
  }
}
{ // A panel that is not shown does no work, and takes no session.
  for (const state of [LAYOUT("files", false), LAYOUT("session", true)]) {
    const { view, draw } = world1({ layout: state });
    draw(); world.timers[0](cx); await settle();
    assert.equal(world.calls.length, 0);
    assert.equal(view.terminal, null);
  }
  const { draw } = world1({ window: { visible: true, active: false } });
  draw(); await settle();
  const before = world.calls.length;
  world.timers[0](cx); await settle();
  assert.equal(world.calls.length, before, "no look while the window is not the active one");
}
{ // With the focus on a pane with no terminal, the agent of the same tab; in a tab with none, the last session stays.
  const { view, draw } = world1();
  draw(); await settle();
  world.panes.push({ pane: "p5", terminal: null, mod: "pr", tab: "a" });
  world.focused = { tab: "a", pane: "p5", terminal: null };
  draw(); await settle();
  assert.equal(view.terminal, "t1");
  world.focused = { tab: "z", pane: "p9", terminal: null };
  draw(); await settle();
  assert.ok(draw().includes("handoff a.md"));
}
console.log("session: ok");
