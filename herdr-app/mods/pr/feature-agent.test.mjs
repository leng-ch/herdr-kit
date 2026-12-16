// Run: node ~/.config/herdr-app/mods/pr/feature-agent.test.mjs
// Drives the review by an agent through the pane (main.js), from the choice of the review to
// the last finding. git, gh, hc, the agent and the files are stand-ins from this file.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

// harness.mjs has no hc, pickFolder, writeTextFile and no focus() of a text box.
const harness = new URL("./harness.mjs", import.meta.url).href;
const herdr = harness + "?herdr";
const MORE = `export * from "./harness.mjs";
import { world, TextareaState as Base } from "./harness.mjs";
export const hc = async (args) => { world.hcs.push(args); return world.hc(args); };
export const pickFolder = async () => world.pick;
export const writeTextFile = async (path, text, expected) => {
  if (world.full) throw new Error(world.full);
  if ((world.files[path] ?? null) !== expected) throw new Error("stale");
  world.files[path] = text;
  world.written.push(path);
};
export const TextareaState = { new: (options) => { const state = Base.new(options); return Object.assign(state, { focus() { state.emit("focus", { notify() {} }); } }); } };`;
registerHooks({
  resolve: (specifier, context, next) => (["gpui-kit", "gpui-base", "herdr"].includes(specifier) ? { url: herdr, shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) => (url === herdr ? { format: "module", source: MORE, shortCircuit: true } : next(url, context)),
});
const { world, reset, mount, settle, cx, shared } = await import("./harness.mjs");
const { default: PullRequest } = await import("./main.js");

const HEAD = "a".repeat(40), PUSHED = "b".repeat(40), KEY = "github.com/o/r#7", CLONE = "/repo", WORK = "/repo-pr-7";
const DIFF = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n@@ -10,2 +10,3 @@\n ten\n+new\n eleven\n";
const page = (nodes) => ({ pageInfo: { hasNextPage: false }, nodes });
const thread = { id: "T1", isResolved: false, isOutdated: false, path: "a.txt", line: 2, startLine: null, diffSide: "RIGHT", originalLine: 2, viewerCanResolve: true, viewerCanUnresolve: true, viewerCanReply: true,
  comments: page([{ id: "T1c", author: { login: "bob" }, body: "Why?", createdAt: "2026-01-03T10:00:00Z", state: "SUBMITTED" }]) };
const answer = () => ({ data: { viewer: { login: "me" }, repository: { pullRequest: {
  id: "PR_1", number: 7, title: "Fix it", body: "Why.", url: "https://github.com/o/r/pull/7", state: "OPEN", isDraft: false, author: { login: "ann" }, headRefName: "fix", baseRefName: "main", headRefOid: world.head,
  reviewDecision: null, additions: 3, deletions: 1, changedFiles: 1, viewerDidAuthor: false, commits: { nodes: [] }, pending: { nodes: [] }, comments: page([]), reviews: page([]), reviewThreads: page([thread]) } } } });
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const bad = (stderr) => ({ code: 1, stdout: "", stderr });

// Every program. A write to GitHub fails the test, but for the one test that submits.
function programs(command, args) {
  const all = [command, ...args].filter((arg) => !/^GIT_CONFIG/.test(arg)), text = all.join(" ");
  for (const [word, result] of Object.entries(world.fail)) if (text.includes(word)) return result;
  if (text.includes("query=mutation(")) {
    assert.ok(world.mayWrite, "a write to GitHub: " + text);
    world.sent.push(args);
    return ok(JSON.stringify({ data: { [/\{(\w+)\(/.exec(text)[1]]: { pullRequestReview: { id: "NEW" } } } }));
  }
  if (text.startsWith("gh pr view")) return ok('{"number":7,"url":"https://github.com/o/r/pull/7"}');
  if (text.startsWith("gh pr diff")) return ok(DIFF);
  if (text.startsWith("gh api graphql")) return ok(JSON.stringify(answer()));
  if (text.startsWith("env gh pr checkout")) { world.made = true; return ok(); }
  if (command === "gh") assert.fail("not a known gh call: " + text);
  if (text.includes("--show-toplevel")) return ok((args.includes("-C") ? args[args.indexOf("-C") + 1] : world.calls.at(-1).options.cwd) + "\n");
  if (text.includes("remote -v")) return args[1] === CLONE ? ok("origin\tgit@github.com:o/r.git (fetch)\n") : ok("origin\tgit@github.com:x/y.git (fetch)\n");
  if (text.includes("worktree list")) return ok("worktree /repo\0HEAD 1\0branch refs/heads/main\0\0" + (world.made ? "worktree /repo-pr-7\0HEAD 2\0detached\0\0" : ""));
  if (command === "ls") return world.made ? ok() : bad("No such file");
  if (text.includes("rev-parse HEAD")) return ok(world.checkout + "\n");
  return ok();
}

const agent = (status, extra = {}) => ({ address: "t50", state: "live", status, turn: 0, cwd: WORK, ...extra });
const finding = (line, title, extra = {}) => ({ path: "a.txt", side: "RIGHT", line, startLine: null, severity: "high", title, body: "Body of " + title, ...extra });
const report = (findings, headOid = HEAD) => JSON.stringify({ version: 1, pr: { repo: "o/r", number: 7, headOid }, findings });
const THREE = [finding(11, "Second", { severity: "medium" }), finding(2, "First", { body: "Ask @bob about it" }), finding(12, "Third", { severity: "low" })];

async function open(extra = {}) {
  world.storage = new Map();
  reset({
    panes: [{ pane: "p1", terminal: "t1", tab: "tab", cwd: CLONE, branch: "fix", status: "idle" }, { pane: "p2", terminal: null, mod: "pr", tab: "tab" }],
    focused: { tab: "tab", pane: "p2", terminal: null }, agents: [{ address: "t1", status: "idle" }],
    run: programs, fail: {}, sent: [], hcs: [], written: [], pick: null, full: null, made: false, mayWrite: false, head: HEAD, checkout: HEAD,
    hc: () => ok(JSON.stringify({ address: "t50", state: "live" })), files: {}, shared: {}, ...extra,
  });
  return await restart();
}
// The app starts again: only the shared data, the files and the terminals stay.
async function restart() { const ui = mount(PullRequest); await settle(); return { ui, view: ui.view }; }
const RECORD = { dir: WORK, clone: CLONE, headOid: HEAD, terminal: "t50", reviewDir: "/app/reviews/one/", type: "code-review", startedAt: 1 };
const FILE = RECORD.reviewDir + "findings.json";
// A pane with a review that ended with these findings.
const ended = (findings, extra = {}) => open({ shared: { ["pr.worktree:" + KEY]: RECORD }, terminals: [agent("idle", { turn: 1 })], files: { [FILE]: report(findings) }, ...extra });
async function at(now, work) { const clock = Date.now; Date.now = () => now.ms; try { return await work(); } finally { Date.now = clock; } }
const drafts = () => shared("pr.drafts:" + KEY) ?? [];
const outside = () => shared("pr.outside:" + KEY) ?? [];
const record = () => shared("pr.worktree:" + KEY);
const titles = (list) => list.map((item) => item.title);
const selected = (view) => view.drafts.find((draft) => draft.id === view.sel?.id)?.title;
const keeps = () => world.runs.filter(([name]) => name === "terminal.keep");
const has = (text, ...parts) => { for (const part of parts) assert.ok(text.includes(part), "no “" + part + "” in:\n" + text); };

{ // R1, 2.1: the button opens the choice, and nothing starts.
  const { ui } = await open();
  const before = world.calls.length;
  has(await ui.click("pr-agent"), "review-fix", "/code-review", "Write my own instruction");
  assert.deepEqual([world.calls.length, world.hcs, world.written, record()], [before, [], [], null]);
  await ui.click("pr-agent-cancel");
  assert.equal(ui.has("pr-agent-type-own"), false);
}
{ // R1: your own instruction needs a text, and its box stops the keys of the pane.
  const { ui, view } = await open();
  await ui.click("pr-agent"); await ui.click("pr-agent-type-own");
  has(await ui.click("pr-agent-next"), "Write the instruction first.");
  view.ext.agent.instruction.emit("focus", cx);
  assert.equal(view.typing, true);
  view.ext.agent.instruction.set_value("Check the locks only.");
  has(await ui.click("pr-agent-next"), "Start your own review on #7");
  assert.equal(view.typing, false);
  await ui.click("pr-agent-start");
  has(world.files[record().reviewDir + "task.md"], "Check the locks only.");
}
{ // R1: a pull request of another computer.
  const { ui, view } = await open();
  Object.defineProperty(view, "machine", { value: "vps" });
  has(await ui.click("pr-agent"), "on this computer only");
  assert.equal(view.ext.agent.ask, null);
}
{ // R2, 2.2: the question shows the folder and the clone, and Start does each step in order.
  const { ui, view } = await open();
  await ui.click("pr-agent");
  has(await ui.click("pr-agent-type-code-review"), "Start /code-review on #7", WORK, CLONE, "fix at aaaaaaa");
  assert.deepEqual([world.made, world.hcs, shared("pr.clones")], [false, [], { "github.com/o/r": CLONE }]);
  world.terminals = [agent(null)];
  has(await ui.click("pr-agent-start"), "The agent starts.");
  const stored = record(), dir = stored.reviewDir;
  assert.deepEqual(stored, { dir: WORK, clone: CLONE, headOid: HEAD, terminal: "t50", reviewDir: dir, type: "code-review", startedAt: stored.startedAt });
  assert.ok(dir.startsWith("/app/reviews/github.com_o_r_7/") && dir.endsWith("/"));
  assert.deepEqual(world.calls.filter((call) => call.command === "mkdir").map((call) => call.args), [["-p", "--", dir]]);
  assert.deepEqual([world.written.sort(), world.files[dir + "pr.diff"]], [[dir + "pr.diff", dir + "task.md"], DIFF]);
  const [args] = world.hcs;
  assert.deepEqual([world.hcs.length, args[0], args[args.indexOf("--cwd") + 1], args[args.indexOf("--add-dir") + 1]], [1, "run", WORK, dir]);
  assert.deepEqual(keeps(), [["terminal.keep", { terminal: "t50", place: "right" }]]);
  assert.equal(view.ext.agent.ask, null);
  assert.equal(ui.has("pr-agent"), false, "no second review while one starts");
  await ui.command("review_with_agent");
  assert.equal(view.ext.agent.ask, null, "also not with the command");
}
{ // R2: no clone. A wrong folder says why, the correct one is remembered.
  const { ui } = await open({ panes: [{ pane: "p1", terminal: "t1", tab: "tab", cwd: "/other", branch: "fix", status: "idle" }, { pane: "p2", terminal: null, mod: "pr", tab: "tab" }] });
  await ui.click("pr-agent");
  has(await ui.click("pr-agent-type-code-review"), "No clone of o/r");
  assert.equal(ui.has("pr-agent-start"), false);
  await ui.click("pr-agent-pick");
  assert.equal(shared("pr.clones"), null, "a closed dialog changes nothing");
  world.pick = "/wrong";
  has(await ui.click("pr-agent-pick"), "has no remote for o/r");
  world.pick = CLONE;
  has(await ui.click("pr-agent-pick"), WORK);
  assert.deepEqual(shared("pr.clones"), { "github.com/o/r": CLONE });
}
{ // R2: each failure says why and stores no review. Start works again, with the worktree that is there.
  const now = { ms: 1e9 };
  await at(now, async () => {
    const { ui } = await open();
    const start = async (part) => { now.ms += 1000; has(await ui.click("pr-agent-start"), part); assert.deepEqual([record(), ui.has("pr-agent-start")], [null, true], part); };
    await ui.click("pr-agent"); await ui.click("pr-agent-type-code-review");
    world.fail = { "pr checkout": bad("fatal: no space left") }; await start("no space left");
    world.fail = { mkdir: bad("read-only") }; await start("read-only");
    assert.equal(world.made, true);
    world.fail = {}; world.full = "disk full"; await start("disk full");
    world.full = null;
    world.hc = () => bad("claude: not found"); await start("claude: not found");
    world.hc = () => ok("not json"); await start("The agent did not start");
    world.hc = () => ok("{}"); await start("The agent did not start");
    world.hc = () => ok('{"address":"t50"}');
    now.ms += 1000;
    await ui.click("pr-agent-start");
    assert.equal(record().dir, WORK);
  });
}
{ // R2: the head moved between the read and the checkout. After Refresh, Start knows the commit of the worktree.
  const { ui } = await open({ checkout: PUSHED });
  await ui.click("pr-agent"); await ui.click("pr-agent-type-code-review");
  has(await ui.click("pr-agent-start"), "Refresh the pull request");
  world.head = world.checkout = "c".repeat(40); // One more push: the worktree is still at the commit before it.
  await ui.click("pr-refresh"); await ui.click("pr-agent-start");
  assert.equal(record().headOid, world.head);
  assert.ok(world.calls.some((call) => call.args.includes("rev-list") && call.args.includes(PUSHED)));
}
{ // R2: an agent at work in the worktree stops a new start.
  const { ui } = await open({ made: true, terminals: [agent("working", { address: "t9", cwd: WORK + "/sub" })] });
  await ui.click("pr-agent"); await ui.click("pr-agent-type-code-review");
  has(await ui.click("pr-agent-start"), "An agent can be at work");
  assert.deepEqual(world.hcs, []);
}
{ // R3: the person is in another tab when the agent starts. The bar shows the agent later.
  const { ui } = await open();
  await ui.click("pr-agent"); await ui.click("pr-agent-type-code-review");
  world.terminals = [agent("working")];
  world.focused = { tab: "far", pane: "p8", terminal: "t8" };
  await ui.click("pr-agent-start");
  assert.ok(record() && !keeps().length);
  has(await ui.click("pr-agent-show"), "Go to the tab of this pull request");
  assert.equal(keeps().length, 0);
  world.focused = { tab: "tab", pane: "p2", terminal: null };
  await ui.click("pr-agent-show");
  assert.equal(keeps().length, 1);
  world.panes = [...world.panes, { pane: "p3", terminal: "t50", tab: "tab", cwd: WORK }];
  assert.equal(ui.has("pr-agent-show"), false);
}
{ // R3, 2.3: what the bar says for each state. The states come from the app: no hc, and no read of GitHub.
  const now = { ms: 1e9 };
  await at(now, async () => {
    const { ui } = await open({ shared: { ["pr.worktree:" + KEY]: { ...RECORD, startedAt: 1e9 } }, terminals: [agent(null)] });
    const ghCalls = () => world.calls.filter((call) => call.command === "gh").length, before = ghCalls();
    has(ui.draw(), "The agent starts.");
    world.terminals = [agent("idle")]; has(await ui.tick(), "The agent starts.");
    now.ms += 61000;
    has(await ui.tick(), "gives no status", "Go to the terminal");
    world.terminals = [agent(null)]; has(await ui.tick(), "gives no status");
    world.terminals = [agent("working")]; has(await ui.tick(), "The agent reviews the change.", "Stop review");
    world.terminals = [agent("blocked")]; has(await ui.tick(), "The agent needs an answer.");
    world.panes = [...world.panes, { pane: "p3", terminal: "t50", tab: "tab", cwd: WORK }];
    await ui.click("pr-agent-show");
    assert.deepEqual(world.runs.at(-1), ["pane.focus", { terminal: "t50" }]);
    world.terminals = [agent("idle")]; has(await ui.tick(), "ended with no findings file");
    world.terminals = [agent("working")]; await ui.tick();
    world.files[FILE] = "{"; world.terminals = [agent("idle")]; has(await ui.tick(), "not correct", "not complete JSON");
    world.terminals = [agent("working")]; await ui.tick();
    world.files[FILE] = report([finding(2, "One"), { ...finding(2, "Two"), severity: "huge" }]);
    world.terminals = [agent("done")]; has(await ui.tick(), "The review is done with 1 finding.", "1 finding not correct. The first one: “Two”");
    assert.deepEqual([world.hcs, ghCalls()], [[], before]);
  });
}
{ // R3: the end is also known from a finished terminal, or from one that is gone.
  for (const terminals of [[agent(null, { state: "finished" })], []]) {
    const { ui } = await open({ shared: { ["pr.worktree:" + KEY]: RECORD }, terminals });
    has(await ui.tick(), "ended with no findings file");
    assert.ok(ui.has("pr-agent"));
  }
}
{ // R3: Stop runs hc interrupt one time, after the click.
  const { ui } = await open({ shared: { ["pr.worktree:" + KEY]: RECORD }, terminals: [agent("working")], hc: () => ok('{"outcome":"still_working"}') });
  assert.deepEqual(world.hcs, []);
  has(await ui.click("pr-agent-stop"), "The agent still works.");
  assert.deepEqual(world.hcs, [["interrupt", "--json", "t50"]]);
  world.hc = () => ok('{"outcome":"stopped"}');
  has(await ui.click("pr-agent-stop"), "Done: Stop the review");
}
{ // R4, 2.4: the findings come when the agent stops, one time, with a notice.
  const { ui, view } = await open({ shared: { ["pr.worktree:" + KEY]: RECORD }, terminals: [agent("working")] });
  await ui.tick();
  world.files = { [FILE]: report([...THREE, finding(90, "Far")]), "/app/reviews/other/findings.json": report([finding(2, "Wrong file")]) };
  const order = [], target = world.shared;
  world.shared = new Proxy(target, { set(object, key, value) { order.push(key.split(":")[0]); object[key] = value; return true; } });
  world.terminals = [agent("idle", { turn: 1 })];
  has(await ui.tick(), "4 to check · 2 high · 1 medium · 1 low · 1 outside the diff");
  assert.deepEqual(order, ["pr.drafts", "pr.outside", "pr.imported"]);
  assert.deepEqual([titles(drafts()).sort(), titles(outside())], [["First", "Second", "Third"], ["Far"]]);
  assert.ok(drafts().every((draft) => draft.state === "proposed" && draft.from === "agent"));
  assert.deepEqual(world.notices.map((notice) => [notice.title, notice.body]), [["Review of #7 is complete", "4 findings. Nothing was sent to GitHub."]]);
  let reads = 0;
  world.read = (path) => { if (path === FILE) reads++; return world.files[path] ?? null; };
  await ui.tick(); await ui.tick();
  assert.deepEqual([order.length, world.notices.length, reads], [3, 1, 0]);
  view.open.add("a.txt"); view.view = "files"; view.relayout();
  has(ui.draw(), "Proposed (high): First");
}
{ // R4, 2.5: the raw text and its warnings are there before Accept.
  const { ui } = await ended(THREE);
  has(await ui.click("pr-finding-next"), "First", "Ask @bob about it", "It has an @name", "1 of 3");
  assert.ok(["accept", "edit", "drop", "ask"].every((id) => ui.has("pr-finding-" + id)));
}
{ // R5: Next and Previous, and the same keys. With no finding selected, n goes to the threads.
  const { ui, view } = await ended(THREE);
  const seen = [];
  for (const id of ["next", "next", "next", "next", "prev"]) { await ui.click("pr-finding-" + id); seen.push(selected(view)); }
  assert.deepEqual(seen, ["First", "Second", "Third", "First", "Third"]);
  await ui.key("n"); assert.equal(selected(view), "First");
  await ui.key("n", { shift: true }); assert.equal(selected(view), "Third");
  await ui.command("clear"); await ui.key("n");
  assert.deepEqual(view.sel, { kind: "thread", id: "T1" });
}
{ // R5: a accepts, and the next finding is selected.
  const { ui, view } = await ended(THREE);
  await ui.click("pr-finding-next"); await ui.key("a");
  assert.deepEqual([drafts().find((draft) => draft.title === "First").state, selected(view)], ["accepted", "Second"]);
  await ui.click("pr-finding-accept"); await ui.click("pr-finding-accept");
  assert.deepEqual([drafts().every((draft) => draft.state === "accepted"), view.sel], [true, null]);
  await ui.key("a");
  assert.equal(drafts().length, 3);
}
{ // R5, 2.6: Edit keeps the id. Cancel keeps the text. The warnings follow the new text.
  const { ui, view } = await ended(THREE);
  const all = view.open.size;
  await ui.key("e");
  assert.notEqual(view.open.size, all, "with no finding, e is the key of the pane");
  await ui.click("pr-finding-next");
  const { id } = view.sel, editor = view.ext.agent.editor;
  await ui.key("e");
  assert.deepEqual([editor.value(), view.typing], ["Ask @bob about it", true]);
  editor.set_value("Changed"); await ui.key("a");
  assert.equal(drafts().find((draft) => draft.id === id).state, "proposed", "a letter in the box is not a key");
  await ui.click("pr-finding-cancel");
  assert.deepEqual([drafts().find((draft) => draft.id === id).body, view.typing], ["Ask @bob about it", false]);
  await ui.click("pr-finding-edit"); editor.set_value("  ");
  has(await ui.click("pr-finding-save"), "Write the text of the comment first.");
  editor.set_value("x".repeat(65537));
  has(await ui.click("pr-finding-save"), "longer than 65536 characters");
  editor.set_value("See https://example.com"); editor.emit("change", cx);
  has(ui.draw(), "It has a link.");
  await ui.click("pr-finding-save");
  const saved = drafts().find((draft) => draft.id === id);
  assert.deepEqual([saved.state, saved.body, saved.warn, selected(view)], ["accepted", "See https://example.com", ["It has a link."], "Second"]);
}
{ // R5: the open text stops the commands that would lose it.
  const { ui, view } = await ended(THREE);
  await ui.click("pr-finding-next"); await ui.click("pr-finding-edit");
  has(await ui.command("drop_finding"), "Save or cancel");
  has(await ui.command("accept_finding"), "Save or cancel");
  assert.equal(drafts().filter((draft) => draft.state === "proposed").length, 3);
  assert.equal(selected(view), "First");
}
{ // R5, 2.7: Undo puts the same object back. A dropped finding stays away after Refresh and a restart.
  const { ui, view } = await ended(THREE);
  await ui.click("pr-finding-next");
  const before = drafts().find((draft) => draft.title === "First");
  has(await ui.key("x"), "Dropped: First");
  assert.deepEqual([titles(drafts()).sort(), selected(view)], [["Second", "Third"], "Second"]);
  await ui.click("pr-finding-undo");
  assert.deepEqual([drafts().find((draft) => draft.title === "First"), selected(view)], [before, "First"]);
  await ui.key("x");
  await ui.click("pr-refresh"); await ui.tick();
  assert.deepEqual(titles(drafts()).sort(), ["Second", "Third"]);
  const again = await restart();
  await again.ui.click("pr-refresh"); await again.ui.tick();
  assert.deepEqual(titles(drafts()).sort(), ["Second", "Third"]);
  has(again.ui.draw(), "The review is done with 3 findings.", "2 to check");
}
{ // R5: Ask agent puts the question in the input of the review agent, with no Enter.
  const { ui } = await ended(THREE);
  world.panes = [...world.panes, { pane: "p3", terminal: "t50", tab: "tab", cwd: WORK }];
  await ui.click("pr-finding-next"); await ui.click("pr-finding-ask");
  has(world.clipboard, "a.txt:2", "Ask @bob about it", "Question: ");
  assert.deepEqual(world.runs.slice(-2), [["pane.focus", { terminal: "t50" }], ["terminal.paste", undefined]]);
  assert.deepEqual(world.hcs, []);
}
{ // R6, 2.8: findings off the diff. Both submit ways take the text from summary(), and what was sent goes.
  const { ui, view } = await ended([finding(90, "Far", { body: "Far body" }), finding(5, "Gone", { path: "worker.go" })]);
  await ui.click("pr-tab-files");
  const [far, gone] = ["Far", "Gone"].map((title) => outside().find((item) => item.title === title).id);
  has(ui.draw(), "Outside the diff · a.txt:90 · Far", "Far body", "Outside the diff · worker.go:5 · Gone");
  await ui.click("pr-outside-open-" + gone);
  const opened = JSON.stringify([world.runs, world.overlays, world.shared["viewer.request"] ?? null]);
  assert.ok(opened.includes('"path":"worker.go"') && opened.includes('"line":5'), "the viewer gets the place: " + opened);
  await ui.click("pr-outside-drop-" + gone);
  assert.deepEqual(titles(outside()), ["Far"]);
  await ui.click("pr-finding-undo");
  assert.deepEqual(titles(outside()).sort(), ["Far", "Gone"]);
  await ui.click("pr-outside-drop-" + gone);
  assert.equal(view.summary(), "");
  await ui.click("pr-outside-add-" + far);
  assert.deepEqual([outside()[0].state, view.summary()], ["accepted", "`a.txt:90`\nFar body"]);
  await ui.click("pr-refresh");
  assert.deepEqual(titles(outside()), ["Far"]);
  world.mayWrite = true; // The submit of the pane, into a stand-in: it is not a write of this feature.
  has(await ui.click("pr-submit"), "Far body");
  await ui.click("pr-confirm");
  assert.ok(world.sent.length === 1 && world.sent[0].includes("body=`a.txt:90`\nFar body"), JSON.stringify(world.sent));
  assert.deepEqual(outside(), []);
  await ui.click("pr-refresh");
  assert.deepEqual(outside(), [], "a sent finding does not come back");
}
{ // R7: a push. The findings for the old commit do not go on the diff, and a new review is offered.
  const { ui, view } = await ended(THREE, { head: PUSHED });
  has(await ui.tick(), "A push changed the pull request", "aaaaaaa", "bbbbbbb", "They are not placed on the diff.");
  assert.deepEqual([drafts(), outside(), shared("pr.imported:" + KEY)], [[], [], null]);
  await ui.click("pr-agent-again");
  assert.equal(view.ext.agent.ask.step, "type");
}
{ // R2: two panes have the question open. The second Start does not start a second agent.
  const { ui } = await open(), other = await restart();
  for (const pane of [ui, other.ui]) { await pane.click("pr-agent"); await pane.click("pr-agent-type-code-review"); }
  world.terminals = [agent(null)];
  await ui.click("pr-agent-start");
  has(await other.ui.click("pr-agent-start"), "A review of this pull request runs now.");
  assert.equal(world.hcs.length, 1);
}
{ // R2: the same, when the other pane starts its agent while git works for this one.
  const { ui } = await open();
  await ui.click("pr-agent"); await ui.click("pr-agent-type-code-review");
  const run = world.run;
  world.run = (command, args) => {
    if (command === "mkdir") { world.terminals = [agent("working")]; world.shared["pr.worktree:" + KEY] = RECORD; }
    return run(command, args);
  };
  has(await ui.click("pr-agent-start"), "A review of this pull request runs now.");
  assert.deepEqual([world.hcs, record()], [[], RECORD]);
}
{ // R4: the work of an import is in three runs, with a host call between them: parse, store, layout. A stop in the layout keeps pr.imported.
  const { ui, view } = await open({ shared: { ["pr.worktree:" + KEY]: RECORD }, terminals: [agent("idle", { turn: 1 })] });
  const steps = [], target = world.shared, relayout = view.relayout, files = { [FILE]: report([...THREE, finding(90, "Far")]) };
  world.read = (path) => { if (!path.includes("/pr-links/")) steps.push("read " + path.split("/").pop()); return files[path] ?? null; };
  world.shared = new Proxy(target, { set(object, key, value) { steps.push(key.split(":")[0]); object[key] = value; return true; } });
  view.relayout = function () { steps.push("layout"); return relayout.call(this); };
  view.ext.agent.read = null;
  await ui.tick();
  assert.deepEqual(steps, ["read findings.json", "read task.md", "pr.drafts", "pr.outside", "pr.imported", "read task.md", "layout"]);
  assert.equal(view.full.at.has("d" + drafts()[0].id), true);
}
{ // R4: the review, or the commit on the screen, changed during the wait: nothing is stored.
  for (const change of [(view) => { world.shared["pr.worktree:" + KEY] = { ...RECORD, reviewDir: "/app/reviews/two/" }; }, (view) => { view.pr = { ...view.pr, headOid: PUSHED }; }]) {
    const { ui, view } = await open({ shared: { ["pr.worktree:" + KEY]: RECORD }, terminals: [agent("idle", { turn: 1 })] });
    world.read = (path) => { if (path === FILE) return report(THREE); change(view); return null; };
    view.ext.agent.read = null;
    await ui.tick();
    assert.deepEqual([drafts(), shared("pr.imported:" + KEY)], [[], null]);
  }
}
{ // R7: a push after the import. The findings are still on the diff, and the bar does not deny it.
  const { ui } = await ended(THREE);
  world.head = PUSHED;
  const text = await ui.click("pr-refresh");
  has(text, "A push changed the pull request", "were imported before the push. Check the ones that are left again.", "3 to check");
  assert.ok(!text.includes("not placed"));
}
{ // R5: Ask agent only copies when the terminal has no agent: a shell can run the lines of the text.
  for (const [terminals, agents] of [[[agent(null)], [{ address: "t1", status: "idle" }]], [[], []]]) {
    const { ui } = await ended(THREE, { terminals, agents });
    world.panes = [...world.panes, { pane: "p3", terminal: "t50", tab: "tab", cwd: WORK }];
    await ui.click("pr-finding-next");
    const before = world.runs.length;
    has(await ui.click("pr-finding-ask"), "Copied. Not put in an input: no agent runs in " + (terminals.length ? "t50" : "t1"));
    has(world.clipboard, "Ask @bob about it");
    assert.equal(world.runs.length, before);
  }
}
{ // R5: an open text is not lost by Next, or by Edit on another finding.
  const { ui, view } = await ended(THREE);
  await ui.click("pr-finding-next"); await ui.click("pr-finding-edit");
  const editor = view.ext.agent.editor;
  editor.set_value("Half done");
  has(await ui.click("pr-finding-next"), "Save or cancel");
  assert.equal(selected(view), "First");
  view.select({ kind: "draft", id: drafts().find((draft) => draft.title === "Second").id }, cx);
  has(await ui.click("pr-finding-edit"), "Save or cancel");
  assert.deepEqual([selected(view), editor.value()], ["First", "Half done"]);
}
{ // R6: each accepted finding has Drop and its full text, in each tab and also while others wait.
  const long = "Start " + "word ".repeat(60) + "end of the text";
  const { ui, view } = await ended(["A", "B", "C", "D", "E"].map((title, index) => finding(90 + index, title, { body: title + long })));
  const id = (title) => outside().find((item) => item.title === title).id;
  await ui.click("pr-tab-files");
  for (const title of ["A", "B", "C"]) await ui.click("pr-outside-add-" + id(title));
  for (const tab of ["files", "conversation"]) {
    await ui.click("pr-tab-" + tab);
    for (const title of ["A", "B", "C"]) {
      assert.ok(ui.has("pr-outside-drop-" + id(title)), tab + " " + title);
      has(await ui.click("pr-outside-read-" + id(title)), title + long);
    }
  }
  await ui.click("pr-outside-drop-" + id("C"));
  assert.ok(!view.summary().includes("C" + long));
}
{ // R6: a finding on the old version opens the file at line 1, and the pane says why.
  const { ui } = await ended([finding(80, "Old", { side: "LEFT" })]);
  await ui.click("pr-tab-files");
  has(ui.draw(), "a.txt:80 (old version)");
  has(await ui.click("pr-outside-open-" + outside()[0].id), "line 80 of the old version");
  assert.equal(world.runs.find(([name]) => name === "pane.split")[1].props.line, 1);
}
{ // R4: two panes on one pull request. One of them stores the findings, and both show them. With the same drafts on the screen, no layout runs.
  const { ui, view } = await open({ shared: { ["pr.worktree:" + KEY]: RECORD }, terminals: [agent("working")] }), other = await restart();
  await ui.tick(); // This is the timer of both panes.
  const files = { [FILE]: report(THREE) };
  let layouts = 0, reads = 0, compared = 0;
  world.read = (path) => { if (path === FILE) reads++; return files[path] ?? null; };
  for (const pane of [view, other.view]) {
    const { relayout, store } = pane;
    pane.relayout = function () { layouts++; return relayout.call(this); };
    pane.store = { ...store, read: (key) => { compared++; return store.read(key); } };
  }
  world.terminals = [agent("idle", { turn: 1 })];
  await ui.tick();
  for (const pane of [ui, other.ui]) {
    assert.deepEqual([titles(pane.view.drafts).sort(), pane.has("pr-finding-next")], [["First", "Second", "Third"], true]);
    has(pane.draw(), "The review is done with 3 findings.", "3 to check");
  }
  assert.deepEqual([layouts, reads, world.notices.length], [2, 2, 1]);
  layouts = reads = compared = 0;
  await ui.tick(); await ui.tick();
  assert.deepEqual([layouts, reads, compared], [0, 0, 0], "a tick with no new stop does not look at the drafts");
  world.terminals = [agent("idle", { turn: 2 })];
  await ui.tick();
  assert.deepEqual([layouts, reads, compared], [0, 2, 2], "the file was read again, and the drafts are the same");
}
{ // R3: Stop is also there while the agent waits for an answer.
  const { ui } = await open({ shared: { ["pr.worktree:" + KEY]: RECORD }, terminals: [agent("blocked")], hc: () => ok('{"outcome":"stopped"}') });
  has(await ui.command("review_with_agent"), "Stop it first.");
  await ui.click("pr-agent-stop");
  assert.deepEqual(world.hcs, [["interrupt", "--json", "t50"]]);
}
{ // R5: another pane dropped the finding whose text is open. Save says so and keeps the text.
  const { ui, view } = await ended(THREE), other = await restart();
  await ui.click("pr-finding-next"); await ui.click("pr-finding-edit");
  view.ext.agent.editor.set_value("My text");
  await other.ui.click("pr-finding-next"); await other.ui.click("pr-finding-drop");
  has(await ui.click("pr-finding-save"), "The text was not saved: another pane dropped this finding.");
  assert.deepEqual([ui.has("pr-finding-save"), view.ext.agent.editor.value(), titles(drafts()).sort()], [true, "My text", ["Second", "Third"]]);
  await ui.click("pr-finding-cancel");
  assert.equal(ui.has("pr-finding-save"), false);
}
{ // R6: a submit takes away only the findings that it sent. The one that nobody accepted stays.
  const { ui } = await ended([finding(90, "Sent"), finding(91, "Stays")]);
  await ui.click("pr-tab-files");
  await ui.click("pr-outside-add-" + outside().find((item) => item.title === "Sent").id);
  world.mayWrite = true; // As above: the submit of the pane, into a stand-in.
  await ui.click("pr-submit"); await ui.click("pr-confirm");
  assert.equal(world.sent.length, 1);
  assert.deepEqual(outside().map((item) => [item.title, item.state]), [["Stays", "proposed"]]);
}
// Two panes on one pull request. The first one shows the tab Submit and the question for One. Two waits.
async function asked() {
  const { ui, view } = await ended([finding(90, "One"), finding(91, "Two")]), other = await restart();
  const id = (title) => outside().find((item) => item.title === title).id;
  await ui.click("pr-tab-files");
  await ui.click("pr-outside-add-" + id("One"));
  await ui.click("ship-open-submit");
  world.mayWrite = true; // As above: the submit of the pane, into a stand-in.
  has(await ui.click("ship-event-COMMENT"), "Body of One");
  return { ui, view, other, id };
}
// Does the work when the review is on its way to GitHub.
function whileSending(work) {
  world.run = async (...call) => {
    const sent = world.sent.length, result = programs(...call);
    if (world.sent.length > sent) work();
    return result;
  };
}
const bodyOf = (args) => args.find((arg) => arg.startsWith("body=")).slice(5);
{ // R6: another pane adds a finding to the summary while the question is open. Confirm sends nothing, and no finding is lost.
  const { ui, other, id } = await asked();
  await other.ui.click("pr-tab-files");
  await other.ui.click("pr-outside-add-" + id("Two"));
  has(await ui.click("pr-confirm"), "The summary changed. Press the button again.");
  assert.deepEqual([world.sent.length, titles(outside())], [0, ["One", "Two"]]);
  has(await ui.click("ship-event-COMMENT"), "Body of One", "Body of Two");
  await ui.click("pr-confirm");
  assert.deepEqual([world.sent.length, bodyOf(world.sent[0]), outside()], [1, "`a.txt:90`\nBody of One\n\n`a.txt:91`\nBody of Two", []]);
}
{ // R6: another pane drops the finding while the question is open. Its text does not go out.
  const { ui, other, id } = await asked();
  await other.ui.click("pr-outside-drop-" + id("One"));
  has(await ui.click("pr-confirm"), "The summary changed. Press the button again.");
  assert.deepEqual([world.sent.length, titles(outside())], [0, ["Two"]]);
  await other.ui.click("pr-finding-undo");
  assert.deepEqual(titles(outside()).sort(), ["One", "Two"]);
}
{ // R6: both panes have the question. The second Confirm does not send the review again.
  const { ui, other } = await asked();
  has(await other.ui.click("pr-submit"), "Body of One");
  await ui.click("pr-confirm");
  has(await other.ui.click("pr-confirm"), "The summary changed. Press the button again.");
  assert.deepEqual([world.sent.length, bodyOf(world.sent[0]), titles(outside())], [1, "`a.txt:90`\nBody of One", ["Two"]]);
}
{ // R6: a finding that another pane adds while the request runs was not sent, so it stays.
  const { ui, other, id } = await asked();
  await other.ui.click("pr-tab-files");
  whileSending(() => { other.ui.draw(); world.clicks.get("pr-outside-add-" + id("Two"))({}, cx); ui.draw(); });
  await ui.click("pr-confirm");
  assert.deepEqual([world.sent.length, bodyOf(world.sent[0]), outside().map((item) => [item.title, item.state])], [1, "`a.txt:90`\nBody of One", [["Two", "accepted"]]]);
}
{ // R6: the same, when a draw before Confirm had the finding in the summary for a moment.
  const { ui, view, other, id } = await asked();
  await other.ui.click("pr-tab-files");
  await other.ui.click("pr-outside-add-" + id("Two"));
  ui.draw();
  await other.ui.click("pr-outside-drop-" + id("Two"));
  whileSending(() => { other.ui.draw(); world.clicks.get("pr-finding-undo")({}, cx); });
  view.act("confirm", cx); // The key or the command: no draw comes before it.
  await settle();
  assert.deepEqual([world.sent.length, bodyOf(world.sent[0]), outside().map((item) => [item.title, item.state])], [1, "`a.txt:90`\nBody of One", [["Two", "accepted"]]]);
}
{ // R6: the question came while another action ran. What was sent goes, so no second review has it.
  const { ui, view } = await ended([finding(90, "One")]);
  await ui.click("pr-tab-files");
  world.mayWrite = true;
  let end;
  view.runs("Work", () => new Promise((resolve) => { end = resolve; }), cx);
  ui.draw();
  world.clicks.get("pr-outside-add-" + outside()[0].id)({}, cx);
  view.act("submit", cx);
  end();
  await settle();
  await ui.click("pr-confirm");
  assert.deepEqual([world.sent.length, outside()], [1, []]);
}
{ // R6: the question is for one pull request. Confirm sends nothing when the pane shows another one.
  const { ui, view } = await asked();
  view.draftKey = "pr.drafts:github.com/o/r#8";
  has(await ui.click("pr-confirm"), "The pane shows another pull request. Press the button again.");
  assert.deepEqual([world.sent.length, titles(outside())], [0, ["One", "Two"]]);
}
{ // R5: Next takes the text box away, and Herdr can give no blur for it. The keys work at once.
  const { ui, view } = await ended(THREE);
  const next = async () => { view.input.emit("focus", cx); await ui.click("pr-finding-next"); };
  await next();
  await ui.key("a");
  assert.deepEqual(drafts().filter((draft) => draft.state === "accepted").map((draft) => draft.title), ["First"]);
  view.select(null, cx); await next();
  await ui.key("n");
  assert.equal(selected(view), "Third");
  view.select(null, cx); await next();
  await ui.key("e");
  assert.equal(ui.has("pr-finding-save"), true);
  await ui.click("pr-finding-cancel");
  view.select(null, cx); await next();
  await ui.key("x");
  assert.deepEqual(titles(drafts()).sort(), ["First", "Third"]);
}
{ // R5: Next does not take the focus from a box that stays: the search of the files, and your own instruction.
  const { ui, view } = await ended(THREE);
  await ui.click("pr-tab-files");
  view.search.emit("focus", cx);
  let before = world.focusedView;
  await ui.click("pr-finding-next");
  assert.deepEqual([view.typing, world.focusedView], [true, before]);
  view.search.emit("blur", cx);
  await ui.click("pr-agent"); await ui.click("pr-agent-type-own");
  view.ext.agent.instruction.emit("focus", cx);
  before = world.focusedView;
  await ui.click("pr-finding-next");
  assert.deepEqual([view.typing, world.focusedView, ui.has("pr-agent-next")], [true, before, true]);
}
{ // R5: the search had the focus before. Next takes the text box away, or the search itself when another tab shows.
  const { ui, view } = await ended(THREE);
  await ui.click("pr-tab-files");
  view.search.emit("focus", cx); view.search.emit("blur", cx);
  view.input.emit("focus", cx);
  await ui.click("pr-finding-next");
  assert.equal(view.typing, false, "the text box went away");
  view.search.emit("focus", cx);
  await ui.click("pr-tab-conversation");
  await ui.click("pr-finding-next");
  assert.equal(view.typing, false, "the search went away");
}
{ // R5: a new choice takes the box of your own instruction away, and Herdr can give no blur for it. The search keeps the focus.
  const { ui, view } = await ended(THREE);
  await ui.click("pr-agent"); await ui.click("pr-agent-type-own");
  view.ext.agent.instruction.emit("focus", cx);
  await ui.click("pr-agent");
  assert.deepEqual([view.typing, ui.has("pr-agent-next")], [false, false]);
  await ui.click("pr-finding-next");
  await ui.key("a");
  assert.deepEqual(drafts().filter((draft) => draft.state === "accepted").map((draft) => draft.title), ["First"]);
  await ui.click("pr-agent-type-own");
  view.search.emit("focus", cx);
  await ui.click("pr-agent");
  assert.equal(view.typing, true);
}
assert.ok(!/setInterval|setTimeout|cx\.timer/.test(readFileSync(new URL("./feature-agent.js", import.meta.url), "utf8")), "no timer of its own");
console.log("feature-agent: ok");
