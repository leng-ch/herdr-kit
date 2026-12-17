// Run: node ~/.config/herdr-app/mods/pr/main.test.mjs
// Drives the view (main.js) with a stand-in for Herdr (harness.mjs) and a gh that
// answers from this file: every button, key and state, with no window.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

process.env.TZ = "Asia/Singapore"; // The dates on screen are in the time zone of this computer.

const harness = new URL("./harness.mjs", import.meta.url).href;
registerHooks({ resolve: (specifier, context, next) => (["gpui-kit", "gpui-base", "herdr"].includes(specifier) ? { url: harness, shortCircuit: true } : next(specifier, context)) });
const { world, reset, mount, settle, cx, div, shared, setShared } = await import("./harness.mjs");
const { default: PullRequest } = await import("./main.js");
const { features } = await import("./features.js");
const cards = await import("./cards.js");

{ // A date has the local time and its offset, also when the day or the sign changes.
  const at = (zone, iso) => { process.env.TZ = zone; const text = cards.when(iso); process.env.TZ = "Asia/Singapore"; return text; };
  assert.equal(at("Asia/Singapore", "2026-12-16T18:05:09Z"), "17-Dec-2026 02:05:09+0800");
  assert.equal(at("America/St_Johns", "2026-01-01T02:00:00Z"), "31-Dec-2025 22:30:00-0330");
  assert.equal(at("America/New_York", "2026-07-01T12:00:00Z"), "01-Jul-2026 08:00:00-0400", "summer time");
  assert.equal(at("UTC", "2026-01-05T08:00:00+08:00"), "05-Jan-2026 00:00:00+0000");
  for (const none of [null, undefined, "", "soon"]) assert.equal(cards.when(none), "");
}

const DIFF = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n@@ -10,2 +10,3 @@\n ten\n+new\n eleven\ndiff --git a/b.txt b/b.txt\nnew file mode 100644\n--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1 @@\n+b\n";
// rows: r0 file a.txt, r1 hunk, r2 ctx 1, r3 del 2, r4 add 2, r5 ctx 3, r6 hunk, r7 ctx 10, r8 add 11, r9 ctx 12, r10 file b.txt, r11 hunk, r12 add 1
const page = (nodes) => ({ pageInfo: { hasNextPage: false }, nodes });
const thread = (id, path, line, extra = {}) => ({ id, isResolved: false, isOutdated: false, path, line, startLine: null, diffSide: "RIGHT", originalLine: line, viewerCanResolve: true, viewerCanUnresolve: true, viewerCanReply: true,
  comments: page([{ id: id + "c", author: { login: "bob" }, body: "Why " + id + "?", createdAt: "2026-01-03T10:00:00Z", state: "SUBMITTED" }]), ...extra });
const answer = (extra = {}) => ({ data: { viewer: { login: "me" }, repository: { pullRequest: {
  id: "PR_1", number: 7, title: "Fix it", body: "The **why**.", url: "https://github.com/o/r/pull/7", state: "OPEN", isDraft: false, author: { login: "ann" }, headRefName: "fix", baseRefName: "main", headRefOid: "abc",
  reviewDecision: "REVIEW_REQUIRED", additions: 3, deletions: 1, changedFiles: 2, viewerDidAuthor: false, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] }, pending: { nodes: [] },
  comments: page([{ id: "C1", author: { login: "bob" }, body: "Looks fine.", createdAt: "2026-01-02T09:00:00Z" }]),
  reviews: page([{ id: "V1", author: { login: "bob" }, state: "CHANGES_REQUESTED", body: "Please fix.", submittedAt: "2026-01-04T09:00:00Z" }]),
  reviewThreads: page([thread("T1", "a.txt", 2), thread("T2", "b.txt", 1, { isResolved: true }), thread("T3", "a.txt", null, { isOutdated: true }), thread("T4", "zzz.txt", 1)]),
  ...extra } } } });

// A gh for one test. "state" can change between calls; "fail" maps a word of the call to a failure.
function gh(state = {}) {
  const s = { answer: answer(), diff: DIFF, view: { stdout: '{"number":7,"url":"https://github.com/o/r/pull/7"}' }, fail: {}, mutations: [], ...state };
  world.gh = async (args, _options, command) => {
    const text = args.join(" ");
    if (command === "git" || command === "sh") return s.git ? s.git(command, args) : { code: 128, stdout: "", stderr: "fatal: not a git repository" };
    for (const [word, result] of Object.entries(s.fail)) if (text.includes(word)) { if (result instanceof Error) throw result; return { code: 1, stdout: "", stderr: "", ...result }; }
    if (args[0] === "pr" && args[1] === "view" && !args.includes("--web")) return { code: 0, stdout: "", stderr: "", ...s.view };
    if (args[0] === "pr" && args[1] === "diff") return { code: 0, stdout: s.diff, stderr: "" };
    if (text.includes("query=query(")) return { code: 0, stdout: JSON.stringify(s.answer), stderr: "" };
    if (text.includes("query=mutation(")) {
      const fields = Object.fromEntries(args.filter((arg) => /^\w+=/.test(arg) && !arg.startsWith("query=")).map((arg) => [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]));
      const name = /\{(\w+)\(/.exec(text)[1];
      s.mutations.push({ name, ...fields });
      return { code: 0, stdout: JSON.stringify({ data: { [name]: { pullRequestReview: { id: "NEW" } } } }), stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  return s;
}
const beside = (extra = {}) => ({ panes: [{ pane: "p1", terminal: "t1", tab: "tab", cwd: "/repo", branch: "fix", status: "idle" }, { pane: "p2", terminal: null, mod: "pr", tab: "tab" }], focused: { tab: "tab", pane: "p2", terminal: null }, agents: [{ address: "t1", status: "idle" }], ...extra });
// Most tests work on the rows of the diff: every file is open for them.
function unfold(view) {
  if (!view.pr) return;
  for (const file of view.diff.files) view.open.add(file.path);
  view.relayout();
}
async function open(state, extra) {
  world.storage = new Map();
  reset(beside(extra));
  const github = gh(state);
  const ui = mount(PullRequest, cards);
  await settle();
  if (!extra?.closed) unfold(ui.view);
  return { ui, github, view: ui.view };
}

{ // The pull request of the terminal beside the pane, in both views.
  const { ui, view } = await open();
  assert.deepEqual(world.calls[0], { command: "gh", args: ["pr", "view", "--json", "number,url"], options: { cwd: "/repo", on: null } });
  assert.equal(view.phase, "ready");
  const conversation = ui.draw();
  for (const text of ["#7 Fix it", "Open", "Review required", "Checks pass", "Conversation 7", "Files 2", "The **why**.", "Looks fine.", "Please fix.", "requested changes · 04-Jan-2026 17:00:00+0800", "zzz.txt:1", "fix → main · @ann"]) assert.ok(conversation.includes(text), text);
  const files = await ui.click("pr-tab-files");
  for (const text of ["a.txt", "Why T1?", "Line 2", "Hide comments", "1 on older code", "Show 1 hidden", "TWO", "@@ -10,2 +10,3 @@"]) assert.ok(files.includes(text), text);
  assert.equal(files.includes("Why T4?"), false, "a thread on a file outside the diff is in the conversation only");
  assert.deepEqual([ui.has("pr-send"), ui.has("pr-clear"), ui.has("pr-comment")], [false, false, true], "with nothing selected there is nothing to send");
}
{ // Every reason for no pull request has a screen, and Refresh reads again.
  const cases = [
    [{ fail: { "pr view": { stderr: "failed to run git: fatal: not a git repository" } } }, "This folder is not a git repository."],
    [{ fail: { "pr view": { stderr: 'no pull requests found for branch "fix"' } } }, 'The branch "fix" has no pull request.'],
    [{ fail: { "pr view": { code: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login" } } }, "The GitHub CLI is not signed in."],
    [{ fail: { "pr view": new Error("failed to spawn gh: No such file or directory") } }, "The GitHub CLI (gh) did not start."],
    [{ fail: { "pr view": new Error("failed to spawn gh: No such file or directory"), "-d /repo": { code: 1 } } }, "The folder of this terminal does not exist."],
    [{ fail: { "pr view": { stderr: "failed to run git: fatal: not a git repository" }, "-d /repo": { code: 1 } } }, "Folder: /repo"],
    [{ fail: { "pr view": { stderr: "none of the git remotes configured for this repository point to a known GitHub host" } } }, "This repository has no GitHub remote."],
    [{ fail: { "query=query(": { stderr: "gh: Something odd (HTTP 500)" } } }, "Something odd (HTTP 500)"],
    [{ view: { stdout: "{}" } }, "GitHub did not give the pull request."],
    [{ answer: { data: { viewer: null, repository: { pullRequest: null } } } }, 'The branch "fix" has no pull request.'],
  ];
  for (const [state, text] of cases) {
    const { ui, github, view } = await open(state);
    assert.equal(view.phase, "empty");
    assert.ok(ui.draw().includes(text), text);
    for (const command of ["files", "down", "send", "resolve", "confirm", "next_thread", "clear"]) await ui.command(command);
    await ui.key("j"); await ui.key("escape");
    github.fail = {}; github.view = { stdout: '{"number":7,"url":"https://github.com/o/r/pull/7"}' }; github.answer = answer();
    await ui.click("pr-refresh");
    assert.equal(view.phase, "ready", "after " + text);
  }
  const alone = await open({}, { panes: [{ pane: "p2", terminal: null, mod: "pr", tab: "tab" }] });
  assert.ok(alone.ui.draw().includes("No terminal in this tab."));
  assert.equal(world.calls.length, 0, "no gh call with no folder");
}
{ // A branch with no pull request shows its changes from git, and a pull request that comes later replaces them.
  const git = (command, args) => {
    const text = args.join(" "), out = (stdout) => ({ code: 0, stdout, stderr: "" });
    if (command === "sh") return out("diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+fresh\n");
    if (text.startsWith("rev-parse")) return out("/repo\nfix\n");
    if (text.startsWith("symbolic-ref")) return out("origin/main\n");
    if (text.startsWith("merge-base")) return out("abc123\n");
    if (text.startsWith("diff")) return out(DIFF);
    if (text.includes("status")) return out(" M a.txt\0A  b.txt\0?? new.txt\0");
    if (text.startsWith("log")) return out("1a2b3c4\tann\t2026-01-05T08:00:00+00:00\tAdd b\n");
    return { code: 1, stdout: "", stderr: "" };
  };
  for (const [fail, pullRequest] of [
    [{ "pr view": { stderr: 'no pull requests found for branch "fix"' } }, "None. Open one with: gh pr create"],
    [{ "pr view": { code: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login" } }, "Not known. Run in a terminal: gh auth login"],
    [{ "pr view": { stderr: "none of the git remotes configured for this repository point to a known GitHub host" } }, "None. This repository has no GitHub remote."],
  ]) {
    const { ui, github, view } = await open({ fail, git });
    assert.equal(view.phase, "ready");
    assert.equal(view.view, "files");
    const files = ui.draw();
    for (const text of ["Local", "fix → origin/main", "Files 3", "a.txt", "new.txt", "fresh", "+4", "−1"]) assert.ok(files.includes(text), text);
    for (const id of ["pr-open", "pr-comment", "pr-submit", "pr-approve", "pr-composer"]) assert.equal(ui.has(id), false, id);
    const overview = await ui.click("pr-tab-conversation");
    for (const text of ["Parent branch", "origin/main", "/repo", "3 · +4 −1", "3 files (1 new)", pullRequest, "Commits not in origin/main: 1", "1a2b3c4", "Add b"]) assert.ok(overview.includes(text), text);
    await ui.click("pr-tab-files");
    await ui.item("r4");
    assert.ok(ui.draw().includes("a.txt L2"));
    for (const command of ["submit", "approve", "resolve", "confirm"]) await ui.command(command);
    assert.equal(view.note, null, "a review command does nothing with no pull request");
    await ui.click("pr-send");
    assert.ok(world.clipboard === "> a.txt:2\n", world.clipboard);
    github.fail = {};
    await ui.click("pr-refresh");
    assert.equal(view.pr.number, 7, "the pull request replaces the local changes");
    assert.ok(ui.has("pr-open"));
  }
}
{ // Files start closed. A click opens one, the search box and a status chip filter them.
  const { ui, view } = await open({}, { closed: true });
  let files = await ui.click("pr-tab-files");
  assert.deepEqual(view.layout.items.map((item) => item.kind), ["file", "file"]);
  for (const text of ["a.txt", "b.txt", "Modified 1", "Added 1", "2 files", "Expand all", "2 comments", "1 comment"]) assert.ok(files.includes(text), text);
  assert.equal(files.includes("TWO"), false, "a closed file shows no line");
  files = await ui.item("r0");
  assert.ok(files.includes("TWO") && files.includes("Why T1?") && files.includes("Collapse all"));
  assert.equal(view.sel, null, "a click on a file selects nothing");
  await ui.item("r4");
  await ui.item("r0");
  assert.deepEqual([view.sel, view.layout.items.length], [null, 2], "a closed file takes its selection with it");
  files = ui.find("B.TXT");
  assert.deepEqual(view.layout.items.map((item) => view.diff.files[item.file].path), ["b.txt"]);
  assert.ok(files.includes("1 of 2"));
  assert.ok(ui.find("zzz").includes("No file matches."));
  ui.find("");
  await ui.click("pr-only-A");
  assert.deepEqual(view.layout.items.map((item) => view.diff.files[item.file].path), ["b.txt"]);
  await ui.click("pr-only-A");
  await ui.click("pr-toggle-all");
  assert.equal(view.open.size, 2, "Expand all opens every file");
  await ui.click("pr-toggle-all");
  assert.equal(view.layout.items.length, 2);
  await ui.key("j"); await ui.key("enter");
  assert.ok(view.open.has("a.txt"), "Enter opens the file of the selected row");
  await ui.key("e"); await ui.key("n");
  assert.deepEqual(view.sel, { kind: "thread", id: "T1" }, "the next thread opens its file");
  await ui.key("/");
  assert.equal(view.search.focused, 1);
}
{ // Lines: a click takes one line, the same click again clears it, a drag takes a range.
  const { ui, view } = await open();
  const at = (key) => view.layout.at.get(key);
  await ui.click("pr-tab-files");
  let text = await ui.item("r4");
  assert.ok(text.includes("a.txt L2"));
  await ui.item("r5");
  assert.deepEqual(view.sel, { kind: "lines", a: "r5", b: "r5" }, "a click on another line moves the selection: no range");
  await ui.item("r5");
  assert.equal(view.sel, null, "a click on the selected line clears it");
  ui.press(at("r4")); ui.release();
  assert.equal(view.sel, null, "a press that does not move selects nothing: the click does");
  ui.press(at("r4")); ui.drag(at("r4"));
  assert.equal(view.sel, null, "a move inside the line of the press is not a drag");
  ui.drag(at("r5"));
  assert.deepEqual(view.sel, { kind: "lines", a: "r4", b: "r5" });
  await ui.item("r5");
  assert.deepEqual(view.sel, { kind: "lines", a: "r4", b: "r5" }, "a click during the drag changes nothing");
  ui.release();
  await ui.item("r5");
  assert.deepEqual(view.sel, { kind: "lines", a: "r4", b: "r5" }, "the click that ends the drag changes nothing");
  view.dragEnd = 0;
  assert.ok(ui.draw().includes("a.txt L2-L3"));
  text = await ui.click("pr-send");
  assert.equal(world.clipboard, "> a.txt:2-3\n", "the thread item between the lines is not in the block");
  assert.deepEqual(world.runs, [["pane.focus", { terminal: "t1" }], ["terminal.paste", undefined]]);
  assert.ok(text.includes("Put in the input of t1."));
  await ui.item("r4");
  assert.deepEqual(view.sel, { kind: "lines", a: "r4", b: "r4" }, "a click on a line of the range takes that one line");
  ui.drag(at("r9"));
  assert.deepEqual(view.sel, { kind: "lines", a: "r4", b: "r4" }, "a move with no press before it is not a drag");
  // A drag upward, to a thread, past the end of the file, and one that loses its release.
  ui.press(at("r8")); ui.drag(at("r3"));
  assert.deepEqual(view.range(), [at("r3"), at("r8")]);
  ui.drag(at("tT1"));
  assert.deepEqual(view.sel, { kind: "lines", a: "r8", b: "r5" }, "a drag that ends on a thread ends on the line before it");
  ui.drag(at("r12"));
  assert.deepEqual(view.sel, { kind: "lines", a: "r8", b: "r9" }, "a drag stays in the file where it started");
  ui.drag(-40);
  assert.deepEqual(view.sel, { kind: "lines", a: "r8", b: "r1" }, "above the list is the first line of the file");
  ui.drag(at("r3"), { pressed_button: undefined });
  assert.equal(view.drag, null, "a move without the button ends a drag that got no release");
  ui.drag(at("r9"));
  assert.deepEqual(view.sel, { kind: "lines", a: "r8", b: "r1" });
  view.dragEnd = 0;
  ui.press(at("tT1")); ui.drag(at("r9"));
  assert.equal(view.drag, null, "a thread starts no drag");
  ui.press(at("r4"), { local_position: { x: 795, y: 3 } });
  assert.equal(view.drag, null, "a press on the scrollbar starts no drag");
  // Shift and a click: from the first line of the selection to the line of the click.
  await ui.item("r8");
  ui.press(at("r3"), { modifiers: { shift: true } }); ui.drag(at("r5")); ui.release();
  assert.deepEqual(view.sel, { kind: "lines", a: "r8", b: "r8" }, "with Shift the press starts no drag");
  await ui.item("r3");
  assert.deepEqual(view.sel, { kind: "lines", a: "r8", b: "r3" });
  ui.press(at("r3")); ui.release(); await ui.item("r3");
  assert.deepEqual(view.sel, { kind: "lines", a: "r3", b: "r3" }, "without Shift the next click is one line again");
  world.modifiers({ modifiers: { shift: true } }, cx); await ui.item("r8");
  assert.deepEqual(view.sel, { kind: "lines", a: "r3", b: "r8" }, "Shift is known from the keyboard when the press does not say it");
  world.modifiers({ modifiers: { shift: false } }, cx);
  assert.ok(ui.draw().includes("A comment cannot cross two hunks."));
  assert.equal(await ui.click("pr-draft").then(() => view.drafts.length), 0, "a range that cannot take a comment makes no draft");
  // At a zoom, the events are in window px. Near an edge, the list scrolls by one line.
  world.zoom = 2;
  ui.press(at("r3")); ui.drag(at("r5")); ui.release(); view.dragEnd = 0;
  assert.deepEqual(view.sel, { kind: "lines", a: "r3", b: "r5" });
  world.zoom = 1;
  view.fold(view.pr.threads, false, cx);
  view.scroll.at = view.tops[4]; view.scroll.view = 95; view.scroll.scrolled.length = 0;
  ui.press(6); ui.drag(4);
  assert.deepEqual(view.scroll.scrolled, [3], "at the top edge the list goes up by one line");
  ui.drag(8);
  assert.deepEqual(view.scroll.scrolled, [3, 5], "at the bottom edge it goes down by one line");
  ui.release(); view.dragEnd = 0; view.scroll.at = 0; view.scroll.view = 0;
  await ui.click("pr-clear");
  assert.equal(view.sel, null);
  assert.ok((await ui.click("pr-tab-conversation") , await ui.command("send")).includes("Select a line, a comment or some text first."));
}
{ // Send to agent takes what the person typed: on lines, in a reply, and on an entry of the conversation.
  const { ui, view } = await open();
  await ui.click("pr-tab-files");
  await ui.item("r4");
  ui.type("  Why not a constant?  ");
  let text = await ui.click("pr-send");
  assert.ok(world.clipboard === "> a.txt:2\nWhy not a constant?\n", world.clipboard);
  assert.ok(text.includes("Put in the input of t1, with your comment."));
  assert.equal(view.input.value(), "", "it does not go out again with other lines");
  await ui.click("pr-send");
  assert.equal(world.clipboard.includes("Why not a constant?"), false);
  await ui.press_button("aT1", "reply"); ui.answer("Is bob right?");
  await ui.press_button("wT1", "send");
  assert.ok(world.clipboard.startsWith("> a.txt:2\n> @bob: ") && world.clipboard.endsWith("\nIs bob right?\n"), world.clipboard);
  assert.deepEqual([view.replying, view.replyInput.value()], ["T1", "Is bob right?"], "the reply can still be posted");
  await ui.item("r4");
  await ui.click("pr-send");
  assert.equal(world.clipboard.includes("Is bob right?"), false, "a reply does not go out with other lines");
  await ui.click("pr-tab-conversation");
  await ui.click("pr-card-cC1");
  ui.type("Do this one.");
  await ui.click("pr-send");
  assert.ok(world.clipboard.endsWith("\nDo this one.\n"));
  assert.equal(view.input.value(), "Do this one.");
}
{ // Text that did not reach the agent stays in the box.
  const { ui, view } = await open({}, { props: { terminal: "t1" }, agents: [{ address: "t1", status: "blocked" }] });
  await ui.click("pr-tab-files");
  await ui.item("r4");
  ui.type("Keep me.");
  await ui.click("pr-send");
  assert.ok(world.clipboard.endsWith("\nKeep me.\n"));
  assert.equal(view.input.value(), "Keep me.");
}
{ // Key x shows the hidden lines that are nearest to the selected line.
  const { ui, view } = await open(), before = world.gh;
  world.gh = async (args, ...rest) => (args.join(" ").includes("/contents/") ? { code: 0, stderr: "", stdout: ["one", "TWO", "three", "l4", "l5", "l6", "l7", "l8", "l9", "ten", "new", "eleven"].join("\n") } : before(args, ...rest));
  await ui.click("pr-tab-files");
  assert.ok((await ui.key("x")).includes("Select a line first."));
  await ui.item("r12");
  assert.ok((await ui.key("x")).includes("This file has no hidden lines"));
  await ui.item("r4");
  await ui.key("x");
  assert.ok(view.layout.at.has("rx0:4"));
  await ui.item("r0"); // A closed file.
  view.sel = { kind: "lines", a: "r0", b: "r0" };
  assert.ok((await ui.key("x")).includes("or it is closed"));
}
{ // The hidden lines between two hunks: a click reads the file once and shows them.
  const BODY = ["one", "TWO", "three", "l4", "l5", "l6", "l7", "l8", "l9", "ten", "new", "eleven"].join("\n") + "\n";
  const { ui, view } = await open();
  const answerAs = (result) => { const before = world.gh; world.gh = async (args, ...rest) => (args.join(" ").includes("/contents/") ? { code: 0, stderr: "", ...result } : before(args, ...rest)); };
  const reads = () => world.calls.filter((call) => call.args.join(" ").includes("/contents/")).length;
  await ui.click("pr-tab-files");
  assert.ok(ui.draw().includes("Show 6 lines"));
  answerAs({ code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" });
  assert.ok((await ui.tap("r6", { x: 400, y: 5 })).includes("The file did not come: Not Found (HTTP 404)"));
  answerAs({ stdout: "other\n" + BODY });
  assert.ok((await ui.tap("r6", { x: 400, y: 5 })).includes("Press Refresh."));
  assert.equal(view.layout.at.has("rx0:4"), false);
  answerAs({ stdout: BODY });
  let text = await ui.press_button("r6", "all");
  for (const line of ["l4", "l9"]) assert.ok(text.includes(line), line);
  assert.deepEqual([view.layout.at.has("r6"), text.includes("Show 6 lines")], [false, false], "the code reads on");
  assert.ok(world.calls.some((call) => call.args.includes("repos/o/r/contents/a.txt?ref=abc")));
  await ui.item("rx0:5");
  ui.type("What is this?");
  text = await ui.click("pr-draft");
  assert.ok(text.includes("GitHub takes a comment only on the lines of the diff."));
  assert.equal(view.drafts.length, 0);
  await ui.click("pr-send");
  assert.ok(world.clipboard === "> a.txt:5\nWhat is this?\n", world.clipboard);
  await ui.click("pr-refresh");
  assert.ok(view.layout.at.has("rx0:5"), "Refresh with the same diff keeps the lines");
  const count = reads();
  await ui.item("r0"); await ui.item("r0");
  assert.equal(view.layout.at.has("rx0:5"), false, "a file that was closed shows only its diff");
  await ui.press_button("r6", "all");
  assert.deepEqual([view.layout.at.has("rx0:5"), reads()], [true, count], "the file is not read again");
}
{ // Send to agent when the block cannot go in the input: it is copied, and the person is told.
  for (const [extra, why] of [
    [{ agents: [{ address: "t1", status: "blocked" }] }, "the agent waits for your answer"],
    [{ focused: { tab: "other", pane: "p9", terminal: null } }, "its pane is not shown"],
  ]) {
    const { ui } = await open({}, { props: { terminal: "t1" }, ...extra });
    await ui.click("pr-card-body");
    const text = await ui.click("pr-send");
    assert.ok(world.clipboard.endsWith("> Description by @ann:\n> The **why**.\n"));
    assert.deepEqual(world.runs, [], why);
    assert.ok(world.notices[0].body.includes(why) && text.includes(why));
  }
  const { ui, view } = await open(); // The terminal closes while the pane is open.
  await ui.click("pr-card-cC1");
  world.panes = world.panes.slice(1);
  assert.ok((await ui.click("pr-send")).includes("this tab has no terminal"));
  world.panes = [{ pane: "p5", terminal: "t5", tab: "tab", cwd: "/repo", branch: "fix", status: null }, ...world.panes];
  await ui.click("pr-send"); // A new terminal in the tab takes its place.
  assert.equal(view.terminal, "t5");
  assert.deepEqual(world.runs[0], ["pane.focus", { terminal: "t5" }]);
}
{ // Text selected with the pointer wins over the selected entry; every kind of entry gives a block.
  const { ui, view } = await open();
  await ui.click("pr-card-vV1");
  await ui.click("pr-send");
  assert.ok(world.clipboard.includes("> @bob (changes requested): Please fix."));
  await ui.click("pr-card-tT4");
  await ui.click("pr-send");
  assert.ok(world.clipboard.includes("> zzz.txt:1\n> @bob: Why T4?"));
  const text = await ui.pick("pr-md-cC1", "fine");
  assert.ok(text.includes("Send the selected text to the agent"));
  await ui.click("pr-send");
  assert.ok(world.clipboard === "> fine\n");
  await ui.pick("pr-md-cC1", null);
  assert.equal(view.picked, null);
  await ui.click("pr-clear");
  assert.equal(view.sel, null);
}
{ // A right click on a file opens its menu: in the list of files and on its header in the diff.
  const { ui } = await open();
  await ui.click("pr-tab-files");
  await ui.itemRight("r10");
  assert.deepEqual(world.overlays, [{ mod: "pr-menu", kind: "popup", width: 260, height: 90, props: { path: "b.txt", cwd: "/repo", on: null } }]);
  await ui.itemRight("r0");
  assert.equal(world.overlays[1].props.path, "a.txt");
  await ui.itemRight("r4"); await ui.itemRight("tT1");
  assert.equal(world.overlays.length, 2, "a right click on a line or a thread opens no menu");
  world.panes = world.panes.filter((pane) => !pane.terminal);
  await ui.itemRight("r0");
  assert.equal(world.overlays[2].props.cwd, null, "with no terminal the menu still opens");
}
{ // A draft: made from a selection, kept on the machine, shown in the diff, deleted.
  const { ui, view } = await open();
  await ui.click("pr-tab-files");
  ui.press(view.layout.at.get("r3")); ui.drag(view.layout.at.get("r5")); ui.release(); view.dragEnd = 0;
  assert.ok((await ui.click("pr-draft")).includes("Write the comment first."));
  ui.type("  Keep the old name.  ");
  let text = await ui.click("pr-draft");
  assert.equal(view.drafts.length, 1);
  assert.deepEqual({ ...view.drafts[0], id: 0 }, { id: 0, path: "a.txt", side: "RIGHT", line: 3, startSide: "LEFT", startLine: 2, text: "three", body: "Keep the old name." });
  assert.ok(text.includes("Draft: Keep the old name.") && text.includes("Draft on a.txt old L2-L3") && text.includes("1 draft comment"));
  assert.equal(view.input.value(), "");
  assert.equal(world.shared["pr.drafts:github.com/o/r#7"].length, 1);
  await ui.click("pr-send");
  assert.ok(world.clipboard.endsWith("\nKeep the old name.\n") && world.clipboard.startsWith("> a.txt:3"));
  await ui.item("d" + view.drafts[0].id);
  text = await ui.click("pr-draft-drop");
  assert.equal(view.drafts.length, 0);
  assert.equal(world.shared["pr.drafts:github.com/o/r#7"], null);
  assert.ok(text.includes("No draft comments"));
}
{ // A draft outlives the pane, and belongs to its pull request.
  const first = await open();
  await first.ui.click("pr-tab-files"); await first.ui.item("r4"); first.ui.type("Later."); await first.ui.click("pr-draft");
  const saved = new Map(), shared = world.shared;
  reset(beside({ shared })); gh();
  const again = mount(PullRequest, cards); await settle();
  assert.equal(again.view.drafts[0].body, "Later.");
  reset(beside({ props: { repo: "o/other", number: 9 }, shared }));
  gh({ answer: answer({ number: 9 }) });
  const other = mount(PullRequest, cards); await settle();
  assert.equal(other.view.phase, "ready");
  assert.equal(other.view.drafts.length, 0);
  assert.equal(world.calls.some((call) => call.args[1] === "view"), false, "a pull request given in the props needs no lookup");
  reset(beside()); world.storage = saved; world.storage.set("drafts:github.com/o/r#7", '[{"path":1},null,{"path":"a.txt","body":"ok","line":2,"side":"RIGHT"}]'); gh();
  const mended = mount(PullRequest, cards); await settle();
  assert.deepEqual(mended.view.drafts.map((draft) => draft.body), ["ok"], "a stored draft that is not whole is dropped");
}
{ // Submit the review: nothing goes out before Confirm; the drafts go, then they are gone.
  const { ui, view, github } = await open();
  await ui.click("pr-tab-files"); await ui.item("r4"); ui.type("One."); await ui.click("pr-draft");
  await ui.item("r12"); ui.type("Two."); await ui.click("pr-draft");
  await ui.click("pr-clear"); ui.type("Overall fine.");
  let text = await ui.click("pr-submit");
  assert.ok(text.includes("Submit the review on o/r#7 with 2 comments, the summary in the box?"));
  assert.equal(github.mutations.length, 0);
  await ui.click("pr-cancel");
  assert.equal(view.confirm, null);
  await ui.click("pr-approve");
  text = await ui.click("pr-confirm");
  assert.deepEqual(github.mutations.map((mutation) => mutation.name), ["addPullRequestReview", "addPullRequestReviewThread", "addPullRequestReviewThread", "submitPullRequestReview"]);
  assert.deepEqual(github.mutations[1], { name: "addPullRequestReviewThread", review: "NEW", path: "a.txt", body: "One.", side: "RIGHT", line: "2" });
  assert.deepEqual(github.mutations[3], { name: "submitPullRequestReview", review: "NEW", event: "APPROVE", body: "Overall fine." });
  assert.equal(view.drafts.length, 0);
  assert.equal(view.input.value(), "");
  assert.ok(text.includes("Done: Approve"));
  assert.equal(world.calls.filter((call) => call.args.join(" ").includes("query=query(")).length, 2, "the pull request is read again after a write");
}
{ // A review that fails in the middle keeps what GitHub did not take, and the next try sends only that.
  const { ui, view, github } = await open();
  await ui.click("pr-tab-files"); await ui.item("r4"); ui.type("One."); await ui.click("pr-draft");
  await ui.item("r12"); ui.type("Two."); await ui.click("pr-draft");
  github.fail = { "body=Two.": { stdout: '{"errors":[{"message":"line must be part of the diff"}]}' } };
  await ui.click("pr-submit");
  let text = await ui.click("pr-confirm");
  assert.ok(text.includes("line must be part of the diff"));
  assert.deepEqual(view.drafts.map((draft) => draft.body), ["Two."]);
  github.fail = {}; github.mutations.length = 0;
  github.answer = answer({ pending: { nodes: [{ id: "NEW" }] } }); // What GitHub says now.
  await ui.click("pr-refresh");
  assert.ok(ui.draw().includes("pending review on GitHub"));
  await ui.click("pr-submit");
  assert.ok(ui.draw().includes("with 1 comment, your pending review on GitHub?"));
  await ui.click("pr-confirm");
  assert.deepEqual(github.mutations.map((mutation) => [mutation.name, mutation.review]), [["addPullRequestReviewThread", "NEW"], ["submitPullRequestReview", "NEW"]]);
  assert.equal(view.drafts.length, 0);
}
{ // What cannot be submitted says why, and sends nothing.
  const { ui, github } = await open();
  assert.ok((await ui.click("pr-submit")).includes("Add a comment to a line, or write a summary in the box."));
  assert.ok((await ui.click("pr-changes")).includes("Say what must change"));
  const mine = await open({ answer: answer({ viewerDidAuthor: true }) });
  await mine.ui.click("pr-approve"); await mine.ui.click("pr-changes");
  assert.equal(mine.view.confirm, null, "your own pull request takes no approval");
  const merged = await open({ answer: answer({ state: "MERGED" }) });
  merged.ui.type("Late.");
  assert.ok((await merged.ui.click("pr-submit")).includes("The pull request is merged."));
  assert.equal(github.mutations.length + mine.github.mutations.length + merged.github.mutations.length, 0);
}
{ // A comment and a reply: empty text is refused; Confirm sends once.
  const { ui, view, github } = await open();
  assert.ok((await ui.click("pr-comment")).includes("Write the comment first."));
  ui.type("Thanks.");
  assert.ok((await ui.click("pr-comment")).includes("Post this comment on o/r#7?"));
  ui.draw();
  const confirm = world.clicks.get("pr-confirm");
  confirm({}, cx); confirm({}, cx); // Two presses before the first one ends.
  await settle();
  await ui.click("pr-tab-files");
  assert.deepEqual(github.mutations, [{ name: "addComment", subject: "PR_1", body: "Thanks." }]);
  assert.equal(view.input.value(), "");
  await ui.item("tT1");
  assert.equal(ui.has("pr-comment"), false, "a thread has its actions on its card, not in the panel");
  await ui.command("reply");
  assert.deepEqual([view.replying, view.replyInput.focused], ["T1", 1]);
  assert.ok((await ui.command("post_reply")).includes("Write the reply first."));
  ui.answer("Because.");
  assert.ok((await ui.command("post_reply")).includes("Post this reply on a.txt:2?"));
  await ui.click("pr-confirm");
  assert.deepEqual(github.mutations[1], { name: "addPullRequestReviewThreadReply", thread: "T1", body: "Because." });
  github.fail = { "query=mutation(": { stderr: "gh: Resource not accessible (HTTP 403)" } };
  assert.equal(view.replying, null, "a reply that is posted closes its box");
  await ui.command("reply"); ui.answer("Again."); await ui.command("post_reply");
  assert.ok((await ui.click("pr-confirm")).includes("Resource not accessible (HTTP 403)"));
  assert.equal(view.replyInput.value(), "Again.", "the text stays when GitHub refuses it");
}
{ // Resolve and unresolve, and a thread that GitHub does not let you change.
  const { ui, view, github } = await open({ answer: answer({ reviewThreads: page([thread("T1", "a.txt", 2), thread("T2", "b.txt", 1, { isResolved: true }), thread("T3", "a.txt", 3, { viewerCanResolve: false, viewerCanReply: false })]) }) });
  await ui.click("pr-tab-files");
  await ui.item("tT1"); await ui.command("resolve");
  view.fold([view.thread("T2")], true, cx);
  await ui.item("tT2"); await ui.command("resolve");
  assert.deepEqual(github.mutations, [{ name: "resolveReviewThread", thread: "T1" }, { name: "unresolveReviewThread", thread: "T2" }]);
  await ui.item("tT3");
  assert.ok((await ui.command("reply")).includes("GitHub does not let you reply to this thread."));
  assert.deepEqual([github.mutations.length, view.replying], [2, null]);
  assert.ok((await ui.command("resolve")).includes("GitHub does not let you change this thread."));
}
{ // Keys and commands move the selection; typing in the box keeps the keys.
  const { ui, view } = await open({ answer: answer({ reviewThreads: page([thread("T1", "a.txt", 2), thread("T2", "b.txt", 1), thread("T3", "a.txt", 3), thread("T5", "a.txt", 10, { isResolved: true })]) }) });
  await ui.key("2");
  assert.equal(view.view, "files");
  await ui.key("j"); await ui.key("j"); await ui.key("j", { shift: true });
  assert.deepEqual(view.sel, { kind: "lines", a: "r1", b: "r2" });
  await ui.key("k");
  assert.deepEqual(view.sel, { kind: "lines", a: "r1", b: "r1" });
  await ui.key("k"); await ui.key("k");
  assert.deepEqual(view.sel, { kind: "lines", a: "r0", b: "r0" }, "the top is the end");
  for (let press = 0; press < 40; press++) await ui.key("down");
  assert.deepEqual(view.sel, { kind: "lines", a: "r12", b: "r12" }, "the bottom is the end; thread items are passed over");
  await ui.key("n");
  assert.deepEqual(view.sel, { kind: "thread", id: "T2" }, "the thread below the line");
  await ui.key("n");
  assert.deepEqual(view.sel, { kind: "thread", id: "T1" }, "after the last thread comes the first");
  await ui.key("n");
  assert.deepEqual(view.sel, { kind: "thread", id: "T3" });
  await ui.key("n", { shift: true }); await ui.key("n", { shift: true });
  assert.deepEqual(view.sel, { kind: "thread", id: "T2" }, "before the first thread comes the last; a hidden thread is no stop");
  await ui.command("next_file");
  assert.deepEqual(view.sel, { kind: "lines", a: "r0", b: "r0" }, "after the last file comes the first");
  await ui.command("next_file");
  assert.deepEqual(view.sel, { kind: "lines", a: "r10", b: "r10" });
  await ui.command("prev_file"); await ui.command("prev_file");
  assert.deepEqual(view.sel, { kind: "lines", a: "r10", b: "r10" }, "before the first file comes the last");
  assert.ok(view.scroll.scrolled.length > 0);
  view.input.emit("focus", {notify() {}});
  await ui.key("j"); await ui.key("s");
  assert.deepEqual(view.sel, { kind: "lines", a: "r10", b: "r10" }, "a key that is typed in the box does nothing else");
  await ui.key("escape");
  assert.equal(world.focusedView, 1, "Escape leaves the box");
  view.input.emit("blur", {notify() {}});
  await ui.key("j", { platform: true });
  assert.deepEqual(view.sel, { kind: "lines", a: "r10", b: "r10" }, "cmd-j is not ours");
  await ui.key("escape");
  assert.equal(view.sel, null);
  assert.ok((await ui.command("approve")).includes("Approve on o/r#7?"), "a command asks first, as the button does");
  await ui.command("clear");
  assert.equal(view.confirm, null);
  assert.ok((await ui.command("submit")).includes("Add a comment to a line"));
  await ui.key("1"); await ui.command("focus"); await ui.command("no_such_command");
  assert.equal(view.view, "conversation");
}
{ // Reading again: the selection stays while its thing exists; a failure keeps the screen.
  const { ui, view, github } = await open();
  await ui.click("pr-tab-files"); await ui.item("tT1");
  github.answer = answer({ title: "Fix it well" });
  assert.ok((await ui.click("pr-refresh")).includes("#7 Fix it well"));
  assert.deepEqual(view.sel, { kind: "thread", id: "T1" });
  github.answer = answer({ reviewThreads: page([]) });
  await ui.command("refresh");
  assert.equal(view.sel, null, "the thread is gone");
  await ui.item("r4");
  github.diff = DIFF.replace("+TWO", "+2");
  await ui.command("refresh");
  assert.equal(view.sel, null, "the diff changed under a selection of lines");
  github.fail = { "query=query(": { stderr: "gh: timeout" } };
  const text = await ui.command("refresh");
  assert.equal(view.phase, "ready");
  assert.ok(text.includes("Refresh failed: timeout") && text.includes("#7 Fix it"));
}
{ // The timer: a new branch in the terminal, and when it must wait.
  const { ui, view, github } = await open();
  const reads = () => world.calls.filter((call) => call.args.join(" ").includes("query=query(")).length;
  view.loadedAt -= 3600000;
  await ui.tick();
  assert.equal(reads(), 1, "no timer reads GitHub");
  world.panes[0].branch = "other";
  github.view = { stdout: '{"number":8,"url":"https://github.com/o/r/pull/8"}' }; github.answer = answer({ number: 8, title: "Other" });
  ui.type("half a sentence"); view.input.emit("focus", {notify() {}});
  await ui.tick();
  assert.equal(reads(), 1, "not while the person types");
  view.input.emit("blur", {notify() {}});
  world.window = { visible: true, active: false };
  await ui.tick();
  assert.equal(reads(), 1, "not while the window is behind another");
  world.window = { visible: true, active: true };
  assert.ok((await ui.tick()).includes("#8 Other"));
  assert.equal(reads(), 2);
  assert.equal(view.input.value(), "half a sentence", "reading again keeps the text");
  world.panes[0].branch = "none";
  github.fail = { "pr view": { stderr: 'no pull requests found for branch "none"' } };
  assert.ok((await ui.tick()).includes('The branch "none" has no pull request.'), "the old pull request does not stay for a branch that has none");
}
{ // What GitHub can give that is odd.
  const empty = await open({ diff: "", answer: answer({ body: "", changedFiles: 0, comments: page([]), reviews: page([]), reviewThreads: page([]) }) });
  assert.ok(empty.ui.draw().includes("*(empty)*"));
  assert.ok((await empty.ui.click("pr-tab-files")).includes("This pull request changes no files."));
  for (const command of ["down", "up", "extend_down", "next_thread", "prev_file", "send"]) await empty.ui.command(command);
  const refused = await open({ fail: { "pr diff": { stderr: "could not find pull request diff: HTTP 406: Sorry, the diff exceeded the maximum number of lines (20000)" } } });
  assert.ok((await refused.ui.click("pr-tab-files")).includes("GitHub gave no diff: could not find pull request diff: HTTP 406"));
  const ghost = await open({ answer: answer({ author: null, reviewDecision: null, commits: { nodes: [] }, state: "CLOSED", comments: { pageInfo: { hasNextPage: true }, nodes: [{ id: "C1", author: null, body: "", createdAt: "2026-01-01T00:00:00Z" }] } }) });
  const text = ghost.ui.draw();
  assert.ok(text.includes("Closed") && text.includes("@ghost") && text.includes("GitHub has more comments than this shows."));
  const long = await open({ diff: "diff --git a/l b/l\n--- a/l\n+++ b/l\n@@ -0,0 +1 @@\n+" + "x".repeat(5000) + "\n" });
  assert.ok((await long.ui.click("pr-tab-files")).includes("x".repeat(1000) + "…"));
  const many = await open({ answer: answer({ comments: page(Array.from({ length: 150 }, (_, index) => ({ id: "C" + index, author: { login: "bob" }, body: "n" + index, createdAt: "2026-01-01T00:00:" + String(index % 60).padStart(2, "0") + "Z" }))) }) });
  assert.ok(many.ui.draw().includes("Show 55 older of 55"));
  await many.ui.click("pr-older");
  assert.equal(many.ui.has("pr-older"), false);
  assert.ok(many.ui.has("pr-card-cC0"), "every entry is on screen");
}
{ // The pointer rests on a line that does not fit: a popup with all of it.
  const clock = Date.now; let now = 1e6; Date.now = () => now;
  try {
    const long = "\t" + "字".repeat(3000) + "END";
    const { ui, view } = await open({ diff: "diff --git a/l b/l\n--- a/l\n+++ b/l\n@@ -1,2 +1,2 @@\n short\n-" + "o".repeat(1500) + "OLD\n+" + long + "\n" });
    await ui.click("pr-tab-files");
    const rest = (index) => { ui.over(index); now += 2000; return ui.wait(); };
    ui.over(4); now += 1500; ui.over(4); now += 500;
    assert.equal(world.waits.length, 1, "one timer for a whole movement");
    assert.ok(!ui.wait().includes("END"), "the last move was 0.5 s ago");
    assert.equal(world.waits[0].ms, 1500, "the timer waits for what is left");
    now += 1500;
    const shown = ui.wait();
    assert.ok(shown.includes("字".repeat(3000) + "END") && shown.includes("l L2"), "the whole line, and where it is");
    ui.over(4);
    assert.ok(view.peek, "a move on the same line keeps it");
    ui.over(2, { pressed_button: "left" });
    assert.ok(view.peek, "a drag of the scrollbar of the popup that leaves the popup keeps it");
    await ui.click("pr-peek-copy");
    assert.equal(world.clipboard, long, "the copy has the text of the file, not what is drawn");
    assert.equal(view.peek, null);
    assert.ok(rest(3).includes("OLD") && view.peek.label === "l old L2");
    ui.over(2);
    assert.equal(view.peek, null, "another line closes it");
    now += 2000; ui.wait();
    assert.equal(view.peek, null, "a line that fits has no popup");
    rest(0);
    assert.equal(view.peek, null, "a file header has no popup");
    view.peek = { key: "r4", text: "a\tbcd\t" + "y".repeat(2e5), label: "", top: 0, max: 200 };
    const start = performance.now();
    assert.ok(ui.draw().includes("a   bcd y"), "tabs go to the next stop of 4");
    assert.ok(performance.now() - start < 2000, "the time to draw a line grows with its length, not with its square");
    view.peek = null;
    const closes = { leave: () => world.mouse.hover(false, cx), wheel: () => world.mouse.wheel({}, cx), press: () => ui.press(4), drag: () => { ui.press(4); ui.over(4, { pressed_button: "left" }); } };
    for (const [name, close] of Object.entries(closes)) {
      ui.over(4); ui.draw(); close(); ui.release(); now += 2000; ui.wait();
      assert.equal(view.peek, null, name + " stops the wait");
      rest(4); assert.ok(view.peek, name);
      close(); ui.release();
      assert.equal(view.peek, null, name + " closes the popup");
    }
    rest(4); view.sel = { kind: "lines", a: "r2", b: "r2" };
    await ui.key("escape");
    assert.ok(!view.peek && view.sel, "Esc closes the popup first");
    ui.over(4); view.open.clear(); view.relayout(); now += 2000; ui.wait();
    assert.equal(view.peek, null, "the line left the screen during the wait");
    view.open.add("l"); view.relayout();
    const tall = (extra) => { ui.over(4, { bounds: { x: 0, y: 0, width: 800, height: 400 }, ...extra }); now += 2000; ui.wait(); const peek = view.peek; view.unpeek(cx); return peek; };
    assert.deepEqual([tall().top, tall().max], [95, 160], "below the line");
    const up = tall({ bounds: { x: 0, y: 0, width: 800, height: 120 } });
    assert.deepEqual([up.top, up.bottom, up.max], [undefined, 44, 76], "above it near the end of the pane");
    world.zoom = 2;
    assert.deepEqual([tall({ bounds: { x: 0, y: 0, width: 1600, height: 800 } }).top], [95], "zoom");
  } finally { Date.now = clock; }
}
{ // Review additions: the popup keeps its events, follows its line, and no text is cut in half of an emoji.
  const clock = Date.now; let now = 1e6; Date.now = () => now;
  try {
    const none = answer({ reviewThreads: page([]) }), diff = "diff --git a/l b/l\n--- a/l\n+++ b/l\n@@ -1,2 +1,2 @@\n short\n-" + "o".repeat(1500) + "\n+" + "x".repeat(999) + "😀" + "y".repeat(500) + "\n";
    const start = async () => { const o = await open({ diff, answer: none }); await o.ui.click("pr-tab-files"); o.ui.over(4); now += 2000; o.ui.wait(); assert.ok(o.view.peek); return o; };
    let { ui, view, github } = await start();
    for (const name of ["on_mouse_move", "on_scroll_wheel", "on_mouse_down", "on_right"]) { let stopped = 0; world.popup[name]({}, { ...cx, stop_propagation() { stopped++; } }); assert.equal(stopped, 1, name + " stays in the popup"); }
    assert.ok(world.nowrap.includes("short") && world.nowrap.includes("x".repeat(999) + "…"), "a line never wraps in its row");
    ui.find("zzz"); assert.equal(view.peek, null, "the search took the line away");
    ({ ui, view, github } = await start());
    github.answer = answer({ reviewThreads: page([thread("T9", "l", 1)]) }); await view.load(cx, true, true); assert.equal(view.peek, null, "a thread above moved the line");
    ({ ui, view, github } = await start());
    github.fail = { "pr view": { stderr: "no pull requests found" } }; await view.load(cx, true, false); github.fail = {}; await view.load(cx); assert.equal(view.peek, null, "gone with the pull request");
    ({ ui, view, github } = await start());
    github.diff = diff.replace("short", "other"); github.answer = answer({ reviewThreads: page([]), headRefOid: "new" }); await view.load(cx, true, true); assert.equal(view.peek, null, "a new diff closes it");
    ({ ui, view } = await start()); await ui.command("down"); assert.equal(view.peek, null, "a command closes it");
    ({ ui, view } = await start()); view.unpeek(cx); ui.over(4); view.scroll.at = 19; now += 2000; ui.wait(); assert.equal(view.peek, null, "another line is under the pointer now");
    ({ ui, view, github } = await start());
    github.view = { stdout: '{"number":8,"url":"https://github.com/o/r/pull/8"}' }; github.answer = answer({ number: 8, reviewThreads: page([]) }); github.fail = { "pr diff": { stderr: "diff too large" } };
    await view.load(cx, true, false); assert.deepEqual([view.pr.number, view.diff.files.length], [8, 0], "not the diff of the last pull request");
  } finally { Date.now = clock; }
}
{ // gh is called no more than needed: the lookup and the diff are kept while nothing says they changed.
  const { ui, view, github } = await open();
  const count = () => { const names = world.calls.map((call) => (call.args[0] === "api" ? "query" : call.args[1])); world.calls.length = 0; return names.sort().join(" "); };
  assert.equal(count(), "diff query view", "open");
  ui.type("x"); await ui.click("pr-comment"); await ui.click("pr-confirm");
  assert.equal(count(), "query query", "a comment: the write, then the pull request");
  github.answer = answer({ headRefOid: "def" }); github.diff = DIFF.replace("+TWO", "+2");
  ui.type("y"); await ui.click("pr-comment"); await ui.click("pr-confirm");
  assert.equal(count(), "diff query query", "a new commit: the diff too");
  await ui.click("pr-refresh");
  assert.equal(count(), "diff query view", "Refresh reads everything");
  world.focused = { tab: "other", pane: "p9", terminal: null };
  world.panes[0].branch = "other";
  await ui.tick();
  assert.equal(count(), "", "a pane in a tab that is not shown does not ask");
}
{ // A load that is asked for while another one runs is not lost: what GitHub has after it shows.
  const { ui, view, github } = await open();
  let release, released = false;
  const gate = new Promise((resolve) => { release = () => { released = true; resolve(); }; });
  const plain = world.gh;
  // The first query gets what GitHub had when it was asked, and gets it late.
  world.gh = async (args, options) => {
    if (released || !args.join(" ").includes("query=query(")) return plain(args, options);
    const asked = await plain(args, options);
    await gate;
    return asked;
  };
  ui.draw(); world.clicks.get("pr-refresh")({}, cx);          // A load starts and waits for GitHub.
  await new Promise((resolve) => setTimeout(resolve));
  github.answer = answer({ title: "Newest" });                   // GitHub changes, and a load is asked for (as after a write).
  assert.equal(ui.has("pr-refresh"), true);
  for (const waiter of world.waiters.splice(0)) waiter("refresh");
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(view.again, "fresh");
  release();
  await settle();
  assert.ok(ui.draw().includes("#7 Newest"), "the load that was asked for during the first one ran after it");
  assert.equal(view.loading, false);
  assert.equal(view.again, null);
}
{ // Two pr panes in one tab: a command acts in the one that has the focus, and drafts are shared.
  world.storage = new Map();
  reset(beside({ panes: [...beside().panes, { pane: "p3", terminal: null, mod: "pr", tab: "tab" }] }));
  gh();
  const first = mount(PullRequest, cards);
  world.focused = { tab: "tab", pane: "p3", terminal: null };
  const second = mount(PullRequest, cards);
  await settle();
  unfold(first.view); unfold(second.view);
  await second.command("files");
  assert.deepEqual([first.view.view, second.view.view], ["conversation", "files"]);
  world.focused = { tab: "tab", pane: "p1", terminal: "t1" };
  await second.command("conversation");
  assert.deepEqual([first.view.view, second.view.view], ["conversation", "conversation"], "with the focus in the terminal, the pane that was used last still acts");
  await first.click("pr-tab-files");
  await first.command("conversation");
  assert.deepEqual([first.view.view, second.view.view], ["conversation", "conversation"], "a click in a pane makes it the one that acts");
  await first.command("files"); await second.click("pr-tab-files");
  assert.deepEqual([first.view.view, second.view.view], ["files", "files"]);
  await first.item("r4"); first.type("From the first."); await first.click("pr-draft");
  await second.item("r12"); second.type("From the second."); await second.click("pr-draft");
  assert.deepEqual(world.shared["pr.drafts:github.com/o/r#7"].map((draft) => draft.body), ["From the first.", "From the second."]);
  await first.click("pr-refresh");
  assert.equal(first.view.drafts.length, 2, "the other pane's draft shows after a refresh");
  world.panes = world.panes.filter((pane) => pane.pane !== "p3"); // One pane again: commands work with the focus in the terminal.
  await first.command("conversation");
  assert.equal(first.view.view, "conversation");
}
{ // A review that ends after the pane went to another pull request: its drafts go from their own pull request.
  const { ui, view, github } = await open();
  await ui.click("pr-tab-files"); await ui.item("r4"); ui.type("For seven."); await ui.click("pr-draft");
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const plain = world.gh;
  world.gh = async (args, options) => { if (args.join(" ").includes("addPullRequestReviewThread(")) await gate; return plain(args, options); };
  await ui.click("pr-submit");
  ui.draw(); world.clicks.get("pr-confirm")({}, cx);            // The review waits for GitHub at its first draft.
  await new Promise((resolve) => setTimeout(resolve));
  world.panes[0].branch = "other";
  github.view = { stdout: '{"number":8,"url":"https://github.com/o/r/pull/8"}' }; github.answer = answer({ number: 8, title: "Other" });
  ui.draw(); world.clicks.get("pr-refresh")({}, cx);            // Meanwhile the pane goes to pull request 8.
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(view.pr.number, 8);
  release();
  await settle();
  assert.equal(world.shared["pr.drafts:github.com/o/r#7"], null, "the draft that GitHub took is not kept for a second post");
  assert.equal(github.mutations.filter((mutation) => mutation.name === "addPullRequestReviewThread").length, 1);
}
{ // A draft whose code changed: it is shown apart, it blocks the review, and it can be deleted.
  const { ui, view, github } = await open();
  await ui.click("pr-tab-files"); await ui.item("r4"); ui.type("About TWO."); await ui.click("pr-draft");
  github.answer = answer({ headRefOid: "def" }); github.diff = DIFF.replace("+TWO", "+something else entirely");
  let text = await ui.click("pr-refresh");
  assert.ok(text.includes("The code changed under this draft comment.") && text.includes("a.txt L2: About TWO."));
  assert.equal(view.layout.items.some((item) => item.kind === "draft"), false, "the draft is not shown on code it was not written for");
  assert.ok((await ui.click("pr-submit")).includes("1 draft comment does not match the diff now. Delete it first."));
  assert.equal(view.confirm, null);
  text = await ui.click("pr-lost-" + view.drafts[0].id);
  assert.ok(text.includes("Draft on a.txt L2") && text.includes("About TWO."));
  await ui.click("pr-draft-drop");
  assert.equal(view.drafts.length, 0);
  assert.equal(ui.draw().includes("The code changed under"), false);
  assert.equal(github.mutations.length, 0);
}
{ // "Confirm" is for the text that the question showed; a thing that is gone takes its question with it.
  const { ui, view, github } = await open();
  ui.type("Helo");
  assert.ok((await ui.click("pr-comment")).includes("“Helo”"));
  ui.type("Hello, fixed.");
  assert.equal(view.confirm, null);
  assert.ok(ui.draw().includes("The text changed. Press the button again."));
  assert.equal(ui.has("pr-confirm"), false);
  assert.equal(view.input.value(), "Hello, fixed.");
  await ui.click("pr-tab-conversation"); await ui.click("pr-reply-T1"); ui.answer("Because."); await ui.click("pr-post-T1");
  ui.draw();
  const stale = { reply: world.clicks.get("pr-post-T1"), resolve: world.clicks.get("pr-resolve-T4"), confirm: world.clicks.get("pr-confirm") };
  github.answer = answer({ reviewThreads: page([]) });
  await ui.command("refresh");
  assert.deepEqual([view.sel, view.confirm], [null, null]);
  stale.reply({}, cx); stale.resolve({}, cx); stale.confirm({}, cx); // Presses on buttons of a frame from before.
  await ui.click("pr-tab-files"); await ui.item("r4"); ui.draw();
  const draft = world.clicks.get("pr-draft");
  await ui.click("pr-clear");
  draft({}, cx);
  await settle();
  assert.equal(github.mutations.length, 0);
  assert.equal(view.drafts.length, 0);
}
{ // Code with a control character shows as a dot, and a thread with no comment does not break the list.
  const { ui } = await open({ diff: "diff --git a/e b/e\n--- a/e\n+++ b/e\n@@ -0,0 +1 @@\n+a" + String.fromCharCode(27) + "[31mb\n",
    answer: answer({ reviewThreads: page([thread("T1", "e", 1, { comments: page([]) }), thread("T2", "e", 1)]) }) });
  const text = await ui.click("pr-tab-files");
  assert.ok(text.includes("a·[31mb") && text.includes("Why T2?"));
}
{ // The mod loads again while its tab is not shown: the pane does not take the terminal of another tab.
  world.storage = new Map();
  const far = { pane: "p8", terminal: "t8", tab: "far", cwd: "/elsewhere", branch: "main", status: "idle" };
  reset(beside({ panes: [...beside().panes, far], focused: { tab: "far", pane: "p8", terminal: "t8" } }));
  gh();
  const one = mount(PullRequest, cards); await settle();
  assert.deepEqual([one.view.tab, one.view.terminal, world.calls[0].options.cwd], ["tab", "t1", "/repo"], "one tab has a pr pane: that is the tab");
  reset(beside({ panes: [...beside().panes, far, { pane: "p9", terminal: null, mod: "pr", tab: "third" }, { pane: "p10", terminal: "t10", tab: "third", cwd: "/third", branch: "x", status: null }], focused: { tab: "far", pane: "p8", terminal: "t8" } }));
  gh();
  const two = mount(PullRequest, cards); await settle();
  assert.ok(two.draw().includes("No terminal in this tab."), "two tabs have a pr pane: the pane does not guess");
  assert.equal(world.calls.length, 0);
  world.focused = { tab: "third", pane: "p9", terminal: null }; // The person comes to the pane and presses Refresh.
  await two.click("pr-refresh");
  assert.deepEqual([two.view.tab, two.view.terminal, world.calls[0].options.cwd, two.view.phase], ["third", "t10", "/third", "ready"]);
}
// ---- Refresh, new marks, shared drafts, features ------------------------------

const KEY = "github.com/o/r#7";
const bare = { code: 1, stdout: "", stderr: 'no pull requests found for branch "fix"' };
const git = (command, args) => {
  const text = args.join(" "), out = (stdout) => ({ code: 0, stdout, stderr: "" });
  if (text.startsWith("rev-parse")) return out("/repo\nfix\n");
  if (text.startsWith("diff")) return out(DIFF);
  return { code: command === "sh" ? 0 : 1, stdout: "", stderr: "" };
};
const ghCalls = () => world.calls.filter((call) => call.command === "gh").length;
const comment = (id, login, extra = {}) => ({ id, author: { login }, body: "Text " + id, createdAt: "2026-02-01T09:00:00Z", ...extra });
const said = (...more) => page([comment("C1", "bob", { createdAt: "2026-01-02T09:00:00Z" }), ...more]);
const replies = (id, path, line, ...more) => { const one = thread(id, path, line); one.comments.nodes.push(...more); return one; };
async function at(now, work) { const clock = Date.now; Date.now = () => now.ms; try { return await work(); } finally { Date.now = clock; } }
// Puts a feature in the pane for the time of work. It comes first: feature-agent.js has a panel for a proposed draft too.
async function withFeature(feature, work) { features.unshift(feature); try { return await work(); } finally { features.shift(); } }
const finding = (id, extra = {}) => ({ id, path: "a.txt", side: "RIGHT", line: 2, startSide: null, startLine: null, text: "TWO", body: "Secret " + id, from: "agent", state: "proposed", severity: "high", title: "Title " + id, ...extra });

{ // R1: no timer reads GitHub, with a pull request and with a branch that has none. Git is read each 30 s.
  const now = { ms: 1e9 };
  await at(now, async () => {
    for (const local of [false, true]) {
      const { ui, view, github } = await open(local ? { fail: { "pr view": bare }, git } : {});
      assert.equal(Boolean(view.pr.local), local);
      const before = ghCalls(), gits = world.calls.length;
      for (let tick = 0; tick < 100; tick++) { now.ms += 36000; await ui.tick(); }
      assert.equal(ghCalls(), before, "no gh call in an hour, local " + local);
      assert.equal(world.calls.length > gits, local, "only a branch with no pull request reads git");
      github.fail = {};
      await ui.tick();
      assert.equal(ghCalls(), before);
      world.panes[0].cwd = "/other"; // The folder changed: GitHub is asked one time.
      await ui.tick();
      assert.equal(view.pr.number, 7);
      const moved = ghCalls();
      assert.ok(moved > before);
      for (let tick = 0; tick < 10; tick++) { now.ms += 36000; await ui.tick(); }
      assert.deepEqual([ghCalls(), view.pr.number], [moved, 7], "a branch that has a pull request now does not go back to the local view");
    }
  });
}
{ // R1: a branch change that GitHub does not answer shows the new branch, not the pull request of the old one.
  const { ui, view, github } = await open({ git });
  world.panes[0].branch = "other"; github.fail = { "pr view": { stderr: "gh: timeout" } };
  await ui.tick();
  assert.deepEqual([view.pr.local, view.where], [true, null]);
  const before = ghCalls();
  view.loadedAt -= 3600000; await ui.tick();
  assert.equal(ghCalls(), before);
}
{ // R2: the time of the last read that did not fail.
  const now = { ms: 1e9 };
  await at(now, async () => {
    for (const props of [null, { repo: "o/r", number: 7 }]) for (const fail of [{ "query=query(": { stderr: "gh: timeout" } }, { "query=query(": { stderr: "gh: HTTP 401: Bad credentials" } }, { "pr view": { stderr: "gh: timeout" }, "query=query(": { stderr: "gh: timeout" } }, { "pr view": { code: 4, stderr: "gh auth login" }, "query=query(": { code: 4, stderr: "gh auth login" } }]) {
      const { ui, view, github } = await open({ git }, { props });
      assert.ok(ui.draw().includes("Read just now"));
      const before = ghCalls(), drawn = world.notified;
      now.ms += 14 * 60000; world.window = { visible: true, active: false };
      assert.ok((await ui.tick()).includes("Read 14 min ago"));
      assert.ok(world.notified > drawn, "the tick draws the new time");
      const still = world.notified; await ui.tick();
      assert.equal(world.notified, still, "the same time is not drawn again");
      assert.equal(ghCalls(), before);
      github.fail = fail;
      const text = await ui.click("pr-refresh");
      assert.ok(text.includes("Read 14 min ago") && text.includes("#7 Fix it") && text.includes("Refresh failed: "), text);
      github.fail = {};
      assert.ok((await ui.click("pr-refresh")).includes("Read just now"));
      assert.equal(view.note, null);
    }
    const local = await open({ fail: { "pr view": bare }, git });
    assert.equal(/Read (just|\d)/.test(local.ui.draw()), false, "a branch with no pull request has no read from GitHub to show");
  });
}
{ // R3 and R4: nothing is new at the first open. Later, what other people wrote is, until it is selected.
  const { ui, view, github } = await open();
  const ids = () => world.shared["pr.seen:" + KEY].ids;
  let text = ui.draw();
  assert.equal(/\bnew\b|\nNew\n/.test(text), false);
  assert.equal(ui.has("pr-next-new"), false);
  assert.deepEqual([...ids()].sort(), ["C1", "T1c", "T2c", "T3c", "T4c", "V1"]);
  github.answer = answer({ comments: said(comment("C2", "ann"), comment("C3", "me")), reviewThreads: page([replies("T1", "a.txt", 2, comment("R1", "ann"), comment("R2", "me")), thread("T2", "b.txt", 1, { isResolved: true }), replies("T4", "zzz.txt", 1, comment("R4", "ann"))]),
    headRefOid: "def", commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } });
  text = await ui.click("pr-refresh");
  for (const part of ["3 new comments · New commit · Checks fail", "Conversation 8 · 3 new", "Files 2 · 1 new"]) assert.ok(text.includes(part), part + "\n" + text);
  assert.equal(world.texts.filter((one) => one === "New").length, 3, "a card for each");
  assert.equal(ids().includes("T3c"), false, "an id that is not in the last read goes");
  assert.equal(ids().includes("C2"), false, "drawing a card does not mark it");
  text = await ui.click("pr-tab-files");
  assert.equal(world.texts.filter((one) => one === "New").length, 1, "the thread row");
  view.open.clear(); ui.find("b.txt");
  await ui.click("pr-next-new"); // The thread is the first in the conversation; its file is closed and filtered out.
  assert.deepEqual([view.sel, view.view, view.open.has("a.txt"), view.query], [{ kind: "thread", id: "T1" }, "files", true, ""]);
  assert.equal(view.scroll.scrolled.at(-1), view.layout.at.get("tT1"), "in the middle, with the code above it");
  assert.ok(ids().includes("R1") && ui.draw().includes("2 new comments · New commit"));
  await ui.click("pr-next-new"); // A thread on a file that is not in the diff is in the conversation only.
  assert.deepEqual([view.sel, view.view], [{ kind: "entry", id: "tT4" }, "conversation"]);
  assert.equal(view.cardScroll.scrolled.at(-1), 3 + view.story.findIndex((entry) => entry.key === "tT4"));
  await ui.click("pr-card-cC2"); // A click does the same as Next new.
  text = ui.draw();
  assert.deepEqual([view.unseen, ui.has("pr-next-new"), ui.has("pr-read-all")], [[], false, true]);
  assert.ok(text.includes("New commit · Checks fail"));
  text = await ui.click("pr-read-all");
  assert.equal(ui.has("pr-news"), false);
  assert.equal(text.includes("New commit"), false);
  github.answer = answer({ state: "MERGED", headRefOid: "def" });
  assert.ok((await ui.click("pr-refresh")).includes("Checks pass · Now merged"));
}
{ // R3: the marks outlive the pane, and Mark all as read takes them away for good.
  const first = await open();
  first.github.answer = answer({ comments: said(comment("C2", "ann")), reviews: page([{ id: "V9", author: { login: "ann" }, state: "APPROVED", body: "", submittedAt: "2026-02-01T09:00:00Z" }]) });
  const shared = world.shared;
  reset(beside({ shared })); gh({ answer: first.github.answer });
  const again = mount(PullRequest, cards); await settle();
  assert.ok(again.draw().includes("1 new comment · 1 new review"));
  await again.click("pr-read-all");
  await again.click("pr-refresh");
  assert.equal(again.has("pr-read-all"), false);
  assert.deepEqual([...world.shared["pr.seen:" + KEY].ids].sort(), ["C1", "C2", "T1c", "T2c", "T3c", "T4c", "V9"]);
}
{ // R4: a new reply in a thread that is older than the cards on screen still has a card.
  const old = page([thread("T4", "zzz.txt", 1)]), many = page(Array.from({ length: 100 }, (_, index) => comment("N" + index, "bob")));
  const { ui, view, github } = await open({ answer: answer({ comments: many, reviews: page([]), reviewThreads: old }) });
  assert.equal(ui.has("pr-card-tT4"), false);
  github.answer = answer({ comments: many, reviews: page([]), reviewThreads: page([replies("T4", "zzz.txt", 1, comment("R4", "ann"))]) });
  await ui.click("pr-refresh");
  assert.ok(ui.has("pr-card-tT4"));
  await ui.click("pr-next-new");
  assert.ok(ui.has("pr-card-tT4") && view.unseen.length === 0, "the card stays while it is selected");
}
{ // R5: the old drafts of each set of props come into the shared list; a name in other letters is the same pull request.
  const old = (id, line) => JSON.stringify([{ id, path: "a.txt", side: "RIGHT", line, startSide: null, startLine: null, body: "Old " + id }]);
  const { view, ui } = await open();
  world.storage = new Map([["drafts:github.com/o/r#7", old("one", 2)]]);
  await ui.click("pr-refresh");
  assert.deepEqual([view.drafts.map((draft) => draft.id), world.storage.size], [["one"], 0]);
  const shared = world.shared;
  reset(beside({ shared, props: { repo: "O/R", number: 7 } })); gh();
  world.storage = new Map([["drafts:github.com/O/R#7", old("two", 3)]]); // Other props: another localStorage.
  const other = mount(PullRequest, cards); await settle();
  assert.deepEqual([other.view.drafts.map((draft) => draft.id), world.storage.size], [["one", "two"], 0]);
  await ui.click("pr-refresh");
  assert.equal(view.drafts.length, 2);
}
{ // R5: two panes on one pull request, each with an old list on screen: a change in each keeps the drafts of both.
  reset(beside()); gh();
  const first = mount(PullRequest, cards), second = mount(PullRequest, cards);
  await settle();
  first.view.changeDrafts((list) => [...list, finding("f1")], cx);
  second.view.changeDrafts((list) => [...list, finding("f2", { line: 3, text: "three" })], cx);
  first.view.changeDrafts((list) => list.map((draft) => (draft.id === "f1" ? { ...draft, state: "accepted" } : draft)), cx);
  assert.deepEqual(world.shared["pr.drafts:" + KEY].map((draft) => [draft.id, draft.state]), [["f1", "accepted"], ["f2", "proposed"]]);
  assert.equal(first.view.drafts.length, 2);
}
{ // R6: a proposed finding never goes to GitHub, and the question says that it stays.
  for (const [id, event] of [["pr-submit", "COMMENT"], ["pr-approve", "APPROVE"], ["pr-changes", "REQUEST_CHANGES"]]) {
    const { ui, view, github } = await open();
    view.changeDrafts(() => [finding("p1"), finding("p2", { line: 900 })], cx);
    assert.ok(ui.draw().includes("No draft comments · 2 proposed"));
    assert.equal(view.layout.unplaced.length, 1);
    let text = await ui.click(id);
    if (event !== "APPROVE") assert.equal(view.confirm, null, event + " has nothing to send");
    view.changeDrafts((list) => [...list, finding("a1", { state: "accepted", body: "Good" }), finding("mine", { state: undefined, body: "Mine" }), finding("odd", { state: "other" })], cx);
    ui.type("Sum");
    text = await ui.click(id);
    assert.ok(text.includes("on o/r#7 with 2 comments, the summary in the box? 3 proposed findings stay here."), text);
    await ui.click("pr-confirm");
    assert.deepEqual(github.mutations.map((mutation) => mutation.body), [undefined, "Good", "Mine", "Sum"]);
    assert.equal(github.mutations.at(-1).event, event);
    assert.equal(JSON.stringify(world.calls).includes("Secret"), false, "not in any call");
    assert.deepEqual(view.drafts.map((draft) => draft.id), ["p1", "p2", "odd"]);
    github.mutations.length = 0;
    await ui.click("pr-approve"); await ui.click("pr-confirm");
    assert.deepEqual(github.mutations, [{ name: "addPullRequestReview", pr: "PR_1", event: "APPROVE" }]);
    view.changeDrafts((list) => [...list, finding("lost", { state: "accepted", line: 900 })], cx);
    assert.ok((await ui.click(id)).includes("1 draft comment does not match the diff now."), "an accepted one with no place blocks");
  }
}
{ // R6: a draft that another pane changed after the question does not go out.
  const { ui, view, github } = await open();
  view.changeDrafts(() => [finding("a1", { state: "accepted" })], cx);
  await ui.click("pr-submit");
  world.shared["pr.drafts:" + KEY][0].state = "proposed";
  assert.ok((await ui.click("pr-confirm")).includes("The draft comments changed. Press the button again."));
  assert.equal(github.mutations.length, 0);
  assert.ok((await ui.click("pr-submit")).includes("Add a comment to a line"), "the button reads the stored drafts");
}
{ // R7: the members of a feature: a tab, a banner, buttons, a panel, keys, commands, and the hooks.
  const log = [], text = (words) => div().child(words);
  const feature = {
    id: "demo",
    init: (view) => { view.ext.demo = { on: true }; },
    commands: { hello: () => { log.push("hello"); }, next: () => { log.push("next"); } },
    keys: { a: "hello", "shift-n": "next", j: "next" }, when: (view, key) => key !== "j" || view.ext.demo.on,
    tabs: [{ id: "demo-tab", label: () => "Demo 3", shown: (view) => view.ext.demo.on, render: (view, t) => view.composer(t, "Say it") }],
    banner: () => text("The banner"), headerActions: (view, t) => [view.button(t, "demo-go", "Go", () => log.push("go"))],
    draftPanel: (view, t, draft) => (draft.state === "proposed" ? text("My panel of " + draft.id) : null),
    shown: (view) => { log.push("shown " + view.pr.number); }, submitted: (view, event) => { log.push("submitted " + event); }, tick: () => { log.push("tick"); },
    summary: (view) => (view.ext.demo.on ? "a.txt:90 Off the diff" : ""),
  };
  await withFeature(feature, async () => {
    const { ui, view, github } = await open();
    assert.deepEqual(log.splice(0), ["shown 7"]);
    const drawn = ui.draw();
    for (const part of ["Demo 3", "The banner", "Go"]) assert.ok(drawn.includes(part), part);
    await ui.click("demo-go"); await ui.key("a"); await ui.key("n", { shift: true }); await ui.key("j"); await ui.command("hello");
    assert.deepEqual([log.splice(0), view.sel], [["go", "hello", "next", "next", "hello"], null]);
    view.ext.demo.on = false; await ui.key("j");
    assert.deepEqual([log.splice(0), view.sel?.kind], [[], "lines"], "when() says no: the key of the pane");
    view.ext.demo.on = true; await ui.command("clear");
    const tab = await ui.click("pr-tab-demo-tab");
    assert.ok(view.view === "demo-tab" && tab.includes("Say it") && ui.has("pr-submit"));
    assert.equal(ui.has("pr-comment"), false, "the panel is not under a tab of a feature");
    view.ext.demo.on = false;
    assert.ok(ui.draw().includes("The **why**."), "a tab that goes away leaves the conversation");
    view.ext.demo.on = true; view.view = "files";
    view.changeDrafts(() => [finding("p1"), finding("a1", { state: "accepted" })], cx);
    assert.ok(ui.draw().includes("Proposed (high): Title p1"));
    assert.ok((await ui.item("dp1")).includes("My panel of p1"));
    assert.ok((await ui.item("da1")).includes("Draft on a.txt L2"));
    await ui.command("clear");
    assert.ok((await ui.click("pr-submit")).includes("with 1 comment, this text in the summary: “a.txt:90 Off the diff”? 1 proposed finding stays here."));
    view.tick(cx);
    assert.deepEqual(log.splice(0), ["tick"], "also when a question is open");
    await ui.click("pr-confirm");
    assert.deepEqual([log, github.mutations.at(-1).body], [["submitted COMMENT", "shown 7"], "a.txt:90 Off the diff"]);
  });
}
{ // R7: a feature that throws in every member leaves the pane usable, and its message shows.
  const boom = (where) => () => { throw new Error("boom " + where); };
  const bad = { id: "bad", init: boom("init"), commands: { explode: boom("command") }, keys: { j: "explode", x: "explode" }, when: boom("when"), tabs: [{ id: "bad-1", label: boom("label"), render: boom("x") }, { id: "bad-2", label: () => "Bad", shown: boom("shown"), render: boom("x") }, { id: "bad-3", label: () => "Bad", render: boom("render") }],
    banner: boom("banner"), headerActions: boom("header"), draftPanel: boom("panel"), shown: boom("loaded"), submitted: boom("submitted"), tick: boom("tick"), summary: boom("summary") };
  await withFeature(bad, async () => {
    const { ui, view, github } = await open();
    const text = ui.draw();
    for (const part of ["#7 Fix it", "bad: boom label", "bad: boom shown", "bad: boom banner", "bad: boom header", "bad: boom loaded"]) assert.ok(text.includes(part), part);
    assert.ok((await ui.click("pr-tab-bad-3")).includes("bad: boom render"));
    await ui.key("j");
    assert.equal(view.sel.kind, "lines", "a when() that throws leaves the key to the pane");
    assert.ok((await ui.command("explode")).includes("bad: boom command"));
    assert.ok((await ui.tick()).includes("bad: boom tick"));
    await ui.item("r4"); ui.type("Mine."); await ui.click("pr-draft");
    assert.ok(ui.draw().includes("bad: boom panel"));
    await ui.command("clear");
    assert.ok((await ui.click("pr-submit")).includes("with 1 comment? Not in the summary: bad: boom summary"));
    await ui.click("pr-confirm");
    assert.deepEqual([github.mutations.length, view.drafts.length, view.phase], [3, 0, "ready"]);
  });
  await withFeature({ id: "late", shown: async () => { throw new Error("later"); } }, async () => { assert.ok((await open()).ui.draw().includes("late: later")); });
}
{ // R7: the view API.
  const { ui, view, github } = await open();
  assert.deepEqual([view.where, view.machine, view.tab, view.diffText], [{ host: "github.com", owner: "o", name: "r", number: 7 }, null, "tab", DIFF]);
  view.goToItem("r12", cx);
  assert.deepEqual([view.view, view.sel, view.scroll.scrolled.at(-1)], ["files", null, view.layout.at.get("r12")]);
  ui.press(view.layout.at.get("r3")); ui.drag(view.layout.at.get("r5")); ui.release(); view.dragEnd = 0;
  assert.deepEqual(view.rows(), [{ kind: "del", path: "a.txt", old: 2, new: undefined, text: "two" }, { kind: "add", path: "a.txt", old: undefined, new: 2, text: "TWO" }, { kind: "ctx", path: "a.txt", old: 3, new: 3, text: "three" }]);
  view.select(null, cx);
  assert.deepEqual(view.rows(), []);
  assert.equal((await view.graphql("query($a:String!){x}", { a: "b" })).ok, true);
  let before = ghCalls();
  view.runs("Make it", async () => ({ ok: true }), cx); assert.equal(view.busy, "Make it"); await settle();
  assert.deepEqual([view.busy, view.note.text, ghCalls()], [null, "Done: Make it", before], "a local action reads nothing");
  view.ask("Remove it?", "Remove", async () => ({ ok: false, message: "It has changes." }), cx, { local: true });
  assert.ok((await ui.click("pr-confirm")).includes("It has changes."));
  assert.equal(ghCalls(), before);
  assert.equal(view.paste("a" + String.fromCharCode(27) + "[31mb", cx), true);
  assert.deepEqual([world.clipboard, world.runs[0]], ["a[31mb", ["pane.focus", { terminal: "t1" }]]);
  assert.equal(view.paste("x", cx, "t99"), false);
  assert.ok(view.note.text.includes("its pane is not shown"));
  const local = await open({ fail: { "pr view": bare }, git });
  before = ghCalls();
  assert.deepEqual([local.view.where, (await local.view.graphql("query{x}")).ok, local.view.blocked("COMMENT"), ghCalls()], [null, false, "This branch has no pull request.", before]);
}
{ // R8: a pane that was opened on a pull request: the agent of its worktree gets the text, and the menu gets its folder.
  const far = { pane: "p5", terminal: "t5", tab: "tab", cwd: "/worktree", branch: "fix", status: "idle" }, props = { repo: "O/r", number: 7 };
  const start = async (extra) => { const opened = await open({}, { panes: [...beside().panes, far], ...extra }); await opened.ui.click("pr-tab-files"); await opened.ui.itemRight("r0"); await opened.ui.item("r4"); await opened.ui.click("pr-send"); return [world.runs[0]?.[1].terminal, world.overlays[0].props.cwd]; };
  const shared = { ["pr.worktree:" + KEY]: { dir: "/worktree", terminal: "t5" } };
  assert.deepEqual(await start({ props, shared, terminals: [{ address: "t5", state: "live" }] }), ["t5", "/worktree"]);
  assert.deepEqual(await start({ props, shared, terminals: [{ address: "t5", state: "finished" }] }), ["t1", "/worktree"], "a terminal that ended");
  assert.deepEqual(await start({ props }), ["t1", null], "the folder of the tab can be another repository");
  assert.deepEqual(await start({ shared, terminals: [{ address: "t5", state: "live" }] }), ["t1", "/worktree"], "a pane that follows its terminal");
  assert.deepEqual(await start({}), ["t1", "/repo"]);
}
{ // R9: the shared storage of the stand-in gives and keeps copies, as Herdr does.
  reset();
  const value = { ids: ["a"], none: undefined };
  setShared("k", value); value.ids.push("b");
  shared("k").ids.push("c");
  assert.deepEqual([shared("k"), shared("missing")], [{ ids: ["a"] }, null]);
  setShared("k", undefined);
  assert.equal(shared("k"), null);
}
{ // R7: what a feature that fails in init or submitted says is still on screen after the read and the write.
  await withFeature({ id: "bad", init: () => { throw new Error("boom init"); } }, async () => {
    const { ui, view } = await open();
    assert.ok(ui.draw().includes("bad: boom init"), "the first read keeps the message of init");
    await ui.click("pr-refresh");
    assert.equal(view.note, null);
  });
  const submit = async (submitted) => await withFeature({ id: "bad", submitted }, async () => {
    const { ui, github } = await open();
    await ui.click("pr-approve");
    const text = await ui.click("pr-confirm");
    assert.equal(github.mutations.length, 1);
    return text;
  });
  assert.ok((await submit(() => { throw new Error("boom submitted"); })).includes("bad: boom submitted"), "Done does not hide the message of submitted");
  assert.ok((await submit((view) => { view.note = { text: "Told the agent." }; })).includes("Told the agent."));
  assert.ok((await submit(() => {})).includes("Done: Approve"));
}
{ // R1: the pane follows a terminal that was replaced or that opened later, and asks GitHub only when the place changed.
  const { ui, view, github } = await open({ git });
  const [pane, own] = world.panes, before = ghCalls();
  world.panes = [own];
  for (let tick = 0; tick < 10; tick++) await ui.tick();
  assert.deepEqual([ghCalls(), view.pr.number], [before, 7], "no terminal: the pull request stays and GitHub is not read");
  world.panes = [{ ...pane, terminal: "t8", cwd: null }, own];
  await ui.tick();
  assert.deepEqual([ghCalls(), view.phase], [before, "ready"], "the folder of the new terminal is not known yet");
  world.panes = [{ ...pane, terminal: "t8" }, own];
  await ui.tick();
  assert.equal(ghCalls(), before, "another terminal in the same place");
  world.panes = [{ ...pane, terminal: "t9", cwd: "/repo2", branch: "zz" }, own];
  github.view = { stdout: '{"number":8,"url":"https://github.com/o/r/pull/8"}' }; github.answer = answer({ number: 8, title: "Other" });
  assert.ok((await ui.tick()).includes("#8 Other"));
  assert.equal(view.terminal, "t9");
  const moved = ghCalls();
  for (let tick = 0; tick < 10; tick++) await ui.tick();
  assert.equal(ghCalls(), moved);
  const last = world.panes;
  world.panes = [own];
  assert.ok((await ui.click("pr-refresh")).includes("No terminal in this tab."));
  for (let tick = 0; tick < 10; tick++) await ui.tick();
  assert.equal(ghCalls(), moved);
  world.panes = last; // The same folder and branch as before, but the screen has nothing of it.
  assert.ok((await ui.tick()).includes("#8 Other"), "a terminal that opens fills the empty screen");
}
{ // R3: what one pane marks as read is read in the other pane too.
  const { ui, view, github } = await open();
  const other = mount(PullRequest, cards); await settle();
  github.answer = answer({ comments: said(comment("C2", "ann"), comment("C3", "ann")) });
  await ui.click("pr-refresh"); await other.click("pr-refresh");
  assert.ok(ui.draw().includes("2 new comments") && other.draw().includes("2 new comments"));
  await other.click("pr-card-cC2");
  assert.ok(ui.draw().includes("1 new comment"), "one item");
  await other.click("pr-read-all");
  assert.deepEqual([ui.has("pr-news"), ui.has("pr-next-new"), view.unseen], [false, false, []]);
}
{ // R7: a feature command draws the pane again when it came from a key.
  await withFeature({ id: "demo", commands: { show: (view) => { view.view = "files"; } }, keys: { x: "show" } }, async () => {
    const { ui, view } = await open();
    const before = world.notified;
    await ui.key("x");
    assert.equal(view.view, "files");
    assert.ok(world.notified > before, "the key draws the pane");
  });
}
{ // R4: one click marks a new reply in the thread that is selected, and the next click clears the selection.
  const { ui, view, github } = await open();
  await ui.click("pr-card-tT1");
  github.answer = answer({ reviewThreads: page([replies("T1", "a.txt", 2, comment("R1", "ann"))]) });
  await ui.click("pr-refresh");
  assert.equal(view.unseen.length, 1);
  await ui.click("pr-card-tT1");
  assert.deepEqual([view.unseen, view.sel], [[], { kind: "entry", id: "tT1" }]);
  assert.equal(view.shows(view.thread("T1")), true, "a click on a new reply shows it");
  await ui.click("pr-card-tT1");
  assert.equal(view.shows(view.thread("T1")), false, "the next click hides the thread");
}
{ // R5: the text of a finding with control characters shows with dots, in the list of lost drafts and in the panel.
  const odd = String.fromCharCode(27) + "[31m";
  const { ui, view } = await open();
  await ui.click("pr-tab-files");
  view.changeDrafts(() => [finding("p1", { path: "x" + odd + ".txt", body: "One" + odd + "\nTwo" }), finding("p2", { body: "Three" + odd + "\nFour" })], cx);
  assert.equal(view.layout.unplaced.length, 1);
  const shows = (part) => { const text = ui.draw(); assert.equal(text.includes(String.fromCharCode(27)), false, part); assert.ok(text.includes(part), part + "\n" + text); };
  shows("x·[31m.txt L2: One·[31m");
  await ui.click("pr-lost-p1");
  shows("Proposed finding on x·[31m.txt L2");
  shows("One·[31m\nTwo");
  await ui.item("dp2");
  shows("Three·[31m\nFour");
}
{ // A question is for the commit, the base and the state that the person saw: a read that changes them takes it away and says why.
  for (const [extra, why] of [[{ state: "MERGED" }, "The pull request is now merged. Press the button again."], [{ headRefOid: "def" }, "The pull request has a new commit or base. Press the button again."], [{ baseRefName: "release" }, "The pull request has a new commit or base. Press the button again."]]) {
    const { ui, view, github } = await open();
    await ui.click("pr-approve");
    await ui.click("pr-refresh");
    assert.ok(view.confirm, "nothing changed: the question stays");
    github.answer = answer(extra);
    assert.ok((await ui.click("pr-refresh")).includes(why), why);
    assert.equal(view.confirm, null);
    await ui.command("confirm");
    assert.equal(github.mutations.length, 0);
  }
}
{ // A second question, asked while the first review is on its way, does not send the typed summary again.
  const { ui, view, github } = await open();
  ui.type("LGTM");
  await ui.click("pr-submit");
  const send = world.gh;
  world.gh = (...call) => {
    if (!github.mutations.length && call[0].join(" ").includes("query=mutation(")) view.act("approve", cx);
    return send(...call);
  };
  await ui.click("pr-confirm");
  assert.deepEqual([github.mutations.length, view.input.value(), Boolean(view.confirm)], [1, "", true]);
  assert.ok((await ui.click("pr-confirm")).includes("The summary changed. Press the button again."));
  assert.equal(github.mutations.length, 1);
}
{ // R1: a git read that fails does not stop the reads of git each 30 s, and its message goes with the next good read.
  const now = { ms: 1e9 };
  await at(now, async () => {
    let bad = false;
    const flaky = (command, args) => (bad && args[0] === "diff" ? { code: 128, stdout: "", stderr: "fatal: index file corrupt" } : git(command, args));
    const { ui, view } = await open({ fail: { "pr view": bare }, git: flaky });
    const before = ghCalls(), tick = async () => { now.ms += 36000; return await ui.tick(); };
    bad = true;
    const text = await tick();
    assert.ok(view.pr?.local && text.includes("Git did not give the changes: fatal: index file corrupt") && text.includes("a.txt"), "the last changes stay:\n" + text);
    bad = false;
    assert.equal((await tick()).includes("Git did not give"), false);
    assert.deepEqual([view.note, view.phase], [null, "ready"]);
    bad = true; await tick(); bad = false;
    view.note = { text: "Put in the input of t1." };
    await tick();
    assert.equal(view.note.text, "Put in the input of t1.", "a message of something else stays");
    bad = true; await tick(); bad = false;
    assert.equal((await ui.click("pr-refresh")).includes("Git did not give"), false);
    const start = ghCalls();
    assert.equal(start, before + 1, "only Refresh asked GitHub");
    // The first read of a branch fails: there are no changes to keep, but git is read again.
    bad = true; world.panes[0].branch = "other"; await tick();
    assert.deepEqual([view.phase, view.pr], ["empty", null]);
    const moved = ghCalls(), gits = world.calls.length;
    now.ms += 5000; await ui.tick();
    assert.equal(world.calls.length, gits, "not before 30 s");
    await tick();
    assert.equal(view.phase, "empty");
    bad = false; await tick();
    assert.deepEqual([view.phase, view.pr?.local, ghCalls()], ["ready", true, moved]);
  });
}
{ // R2: "Refresh failed" goes with the next good read, also when the person did not ask for it.
  const { ui, view, github } = await open();
  github.fail = { "query=query(": { stderr: "gh: timeout" } };
  assert.ok((await ui.click("pr-refresh")).includes("Refresh failed: timeout"));
  github.fail = {}; world.panes[0].branch = "other";
  await ui.tick();
  assert.deepEqual([view.phase, view.note], ["ready", null]);
}
{ // R5: half of an emoji in the text of a finding does not stop the drawing.
  const half = String.fromCharCode(0xd83d);
  const { ui, view } = await open();
  await ui.click("pr-tab-files");
  view.changeDrafts(() => [finding("p1", { path: "x" + half, body: "One" + half }), finding("p2", { title: "Two" + half, body: "Three" + half + " 😀" })], cx);
  assert.ok(ui.draw().includes("x· L2: One"));
  assert.ok((await ui.item("dp2")).includes("Three· 😀"));
}
{ // R7: the command that confirms also works for a question of a feature in a local view.
  const { ui, view } = await open({ fail: { "pr view": bare }, git });
  let done = 0;
  await ui.command("confirm");
  view.ask("Remove it?", "Remove", async () => { done++; }, cx, { local: true });
  await ui.command("confirm");
  assert.deepEqual([done, view.confirm], [1, null]);
}
{ // R3: a draw reads each new item a few times, not one time for each card: the engine of Herdr stops a slow draw.
  const { ui, view, github } = await open();
  const ids = (name, count, make) => Array.from({ length: count }, (_, index) => make(name + index));
  github.answer = answer({ comments: page(ids("N", 100, (id) => comment(id, "ann"))), reviewThreads: page(ids("H", 50, (id) => replies(id, "a.txt", 2, ...ids(id + "r", 20, (reply) => comment(reply, "ann"))))) });
  await ui.click("pr-refresh");
  assert.equal(view.unseen.length, 1150);
  let reads = 0;
  for (const item of view.unseen) { const key = item.key; Object.defineProperty(item, "key", { get() { reads++; return key; } }); }
  for (const tab of ["pr-tab-conversation", "pr-tab-files"]) { view.open.add("a.txt"); view.relayout(); await ui.click(tab); reads = 0; ui.draw(); assert.ok(reads <= 4 * 1150, tab + ": " + reads); }
}
{ // R4: the conversation draws a limited number of cards, also when everything is new. Next new reaches each one.
  const { ui, view, github } = await open();
  github.answer = answer({ comments: page(Array.from({ length: 300 }, (_, index) => comment("N" + index, "ann"))) });
  await ui.click("pr-refresh");
  const cards = () => { ui.draw(); return [...world.clicks.keys()].filter((id) => id.startsWith("pr-card-cN")).length; };
  assert.ok(view.unseen.length === 300 && cards() <= 120, String(cards()));
  for (let left = 300; left > 0; left--) { const key = view.unseen[0].key; await ui.click("pr-next-new"); assert.ok(world.clicks.has("pr-card-" + key) && view.unseen.length === left - 1, key); }
}
{ // The review by an agent in the pane with each feature: Refresh brings the findings, its keys work on them, and the submit sends only the accepted ones.
  const head = "a".repeat(40), dir = "/app/reviews/one/", found = (line, title) => ({ path: "a.txt", side: "RIGHT", line, startLine: null, severity: "high", title, body: "Body " + title });
  const { ui, view, github } = await open({ answer: answer({ headRefOid: head }) });
  assert.ok(ui.has("pr-agent"));
  world.shared["pr.worktree:" + KEY] = { dir: "/repo-pr-7", clone: "/repo", headOid: head, terminal: "t50", reviewDir: dir, type: "code-review", startedAt: 1 };
  world.terminals = [{ address: "t50", state: "live", status: "idle", turn: 1 }];
  world.files[dir + "findings.json"] = JSON.stringify({ version: 1, pr: { repo: "o/r", number: 7, headOid: head }, findings: [found(2, "One"), found(11, "Two"), found(12, "Three"), found(90, "Far")] });
  await ui.click("pr-refresh");
  const states = () => view.drafts.map((draft) => draft.title + " " + draft.state);
  assert.deepEqual(states(), ["One proposed", "Two proposed", "Three proposed"]);
  await ui.click("pr-finding-next"); await ui.key("a"); await ui.key("x");
  assert.deepEqual(states(), ["One accepted", "Three proposed"]);
  await ui.command("clear");
  assert.ok((await ui.click("pr-submit")).includes("with 1 comment? 1 proposed finding stays here."));
  await ui.click("pr-confirm");
  assert.ok(github.mutations.length && !JSON.stringify(github.mutations).includes("Far"));
  assert.deepEqual([states(), shared("pr.outside:" + KEY).length], [["Three proposed"], 1]);
}
{ // The pull request that the person gave the agent comes before the one of the folder.
  const LINK = "/app/pr-links/t1.json", link = (number) => JSON.stringify({ host: "github.com", owner: "o", name: "r", number, session: "s" });
  const lookups = () => world.calls.filter((call) => call.args[0] === "pr" && call.args[1] === "view").length;
  const numbered = (number) => { const made = answer(); made.data.repository.pullRequest.number = number; return made; };
  const { ui, github, view } = await open({ answer: numbered(8) }, { files: { [LINK]: link(8) } });
  assert.deepEqual([view.where.number, lookups(), ui.has("pr-unlink")], [8, 0, true]);
  assert.ok(world.calls.some((call) => call.args.join(" ").startsWith("pr diff 8 -R o/r")));
  // Another message with a URL: the open pane goes there. The same URL again reads nothing.
  github.answer = numbered(9); world.files[LINK] = link(9);
  assert.ok((await ui.tick()).includes("#9 Fix it"));
  const calls = world.calls.length;
  await ui.tick();
  assert.equal(world.calls.length, calls);
  // A branch that changes does not take the link away.
  world.panes[0].branch = "other"; await ui.tick();
  assert.deepEqual([view.where.number, world.calls.length], [9, calls]);
  // Not while the person writes.
  view.typing = true; world.files[LINK] = link(10); await ui.tick();
  assert.equal(view.where.number, 9);
  view.typing = false; world.files[LINK] = link(9);
  // The menu of a file does not give a path in a folder of another version.
  view.fileMenu("a.txt", cx);
  assert.equal(world.overlays.at(-1).props.cwd, null);
  // Back to the folder: the file goes, and gh looks for the branch.
  github.answer = answer();
  const before = world.gh;
  world.gh = async (args, options, command) => { if (command === "rm") { delete world.files[args.at(-1)]; return { code: 0, stdout: "", stderr: "" }; } return before(args, options, command); };
  assert.ok((await ui.click("pr-unlink")).includes("#7 Fix it"));
  assert.deepEqual([view.linked, lookups(), ui.has("pr-unlink")], [null, 1, false]);
}
{ // A thread is a card below its line. The mark of the line, Hide, the bar and the key c show and hide it.
  const reviewThreads = page([thread("T1", "a.txt", 2), thread("T2", "a.txt", 11, { isResolved: true, resolvedBy: { login: "ann" } }), thread("T3", "a.txt", null, { isOutdated: true, originalLine: 9 })]);
  const { ui, view, github } = await open({ answer: answer({ reviewThreads }) }), shown = () => view.layout.threadAt.map((at) => view.layout.items[at].thread.id).join(" ");
  const text = await ui.click("pr-tab-files"), keys = view.layout.items.map((item) => item.kind);
  assert.equal(shown(), "T1", "a resolved thread starts hidden");
  assert.equal(view.layout.items[view.layout.at.get("tT1") - 1].new, 2, "the card is below its line");
  assert.deepEqual(keys.slice(0, 2), ["file", "bar"]);
  for (const part of ["1 open · 1 resolved", "3 comments · 1 open", "Why T1?", "Reply", "Resolve", "Send to agent"]) assert.ok(text.includes(part), part);
  await ui.tap("r8", { x: 5, y: 5 });
  assert.deepEqual([shown(), view.sel], ["T1 T2", null], "a click on the mark shows the thread and selects no line");
  assert.ok(ui.draw().includes("by @ann"));
  await ui.tap("r8", { x: 60, y: 5 });
  assert.deepEqual([shown(), view.sel], ["T1 T2", { kind: "lines", a: "r8", b: "r8" }], "a click on the code selects the line");
  await ui.press_button("tT1", "hide");
  assert.equal(shown(), "T2");
  await ui.click("pr-refresh");
  assert.equal(shown(), "T2", "Refresh keeps what the person chose");
  await ui.press_button("b0", "show");
  assert.equal(shown(), "T1 T2");
  await ui.press_button("b0", "hide");
  assert.equal(shown(), "");
  assert.ok((await ui.key("n")).includes("The comments are hidden."));
  await ui.command("clear"); await ui.item("r4"); await ui.key("c");
  assert.equal(shown(), "T1", "c: the threads of the selected line");
  await ui.key("c"); await ui.item("r0"); view.open.add("a.txt"); view.relayout(); await ui.command("clear"); await ui.key("c");
  assert.equal(shown(), "T1 T2", "c with no selection: all");
  // A thread whose code changed is in the conversation, with the code that it was written on.
  await ui.press_button("b0", "outdated");
  assert.deepEqual([view.view, view.sel], ["conversation", { kind: "entry", id: "tT3" }]);
  assert.ok(ui.draw().includes("Line 9 of an older version"));
  await ui.click("pr-goto-T1");
  assert.deepEqual([view.view, view.sel], ["files", { kind: "thread", id: "T1" }]);
  // A thread that is resolved now hides. The folds go with the pull request.
  await ui.press_button("aT1", "resolve");
  assert.deepEqual(github.mutations, [{ name: "resolveReviewThread", thread: "T1" }]);
  assert.equal(view.folds.has("T1"), false);
  // With the list scrolled to the side, the mark is not under the left edge of the pane.
  view.side.at = 100; ui.press(view.layout.at.get("r8"), { at: { x: 105, y: 5 } });
  assert.equal(view.hit.x, 105);
}
{ // The reply box: each thread keeps its text, Cancel closes it, the summary box is another one.
  const { ui, view, github } = await open({ answer: answer({ reviewThreads: page([thread("T1", "a.txt", 2), thread("T5", "a.txt", 3)]) }) });
  await ui.click("pr-tab-files");
  ui.type("My summary.");
  await ui.press_button("aT1", "reply"); ui.answer("One");
  await ui.press_button("aT5", "reply");
  assert.deepEqual([view.replying, view.replyInput.value(), view.layout.at.has("wT1")], ["T5", "", false]);
  ui.answer("Two"); await ui.press_button("wT5", "cancel");
  assert.deepEqual([view.replying, view.layout.at.has("aT5")], [null, true]);
  await ui.press_button("aT1", "reply");
  assert.equal(view.replyInput.value(), "One", "the text of the first thread is still there");
  await ui.click("pr-refresh");
  assert.deepEqual([view.replying, view.replyInput.value()], ["T1", "One"], "Refresh keeps the box and its text");
  assert.equal(view.typed(), "My summary.", "a reply is not the summary");
  await ui.press_button("wT1", "post"); ui.answer("One more");
  assert.equal(view.confirm, null, "another text takes the question away");
  await ui.press_button("wT1", "post"); await ui.click("pr-confirm");
  assert.deepEqual(github.mutations, [{ name: "addPullRequestReviewThreadReply", thread: "T1", body: "One more" }]);
  assert.equal(view.input.value(), "My summary.");
  // The same box in the conversation, with real buttons.
  await ui.click("pr-tab-conversation"); await ui.click("pr-reply-T5");
  assert.equal(view.replyInput.value(), "Two");
  await ui.click("pr-post-T5"); await ui.click("pr-confirm");
  assert.equal(github.mutations[1].body, "Two");
  await ui.click("pr-reply-T1"); github.answer = answer({ reviewThreads: page([]) }); await ui.click("pr-refresh");
  assert.equal(view.replying, null, "the thread is gone");
  await ui.command("post_reply");
  assert.equal(github.mutations.length, 2);
}
{ // The heights: a text that is measured changes the list, at any zoom, and the pane goes to the thread again.
  const diff = "diff --git a/l.go b/l.go\nnew file mode 100644\n--- /dev/null\n+++ b/l.go\n@@ -0,0 +1,60 @@\n" + "+x\n".repeat(60);
  const { ui, view } = await open({ diff, answer: answer({ reviewThreads: page([thread("T1", "l.go", 5), thread("T2", "l.go", 50)]) }) });
  await ui.click("pr-tab-files"); await ui.key("n"); await ui.key("n");
  assert.deepEqual([view.sel.id, view.aim], ["T2", "tT2"]);
  const count = view.scroll.scrolled.length;
  for (const zoom of [1, 2]) {
    world.zoom = zoom; view.heights.clear();
    await ui.measured(400);
    const index = view.layout.at.get("sT1c");
    assert.equal(view.tops[index + 1] - view.tops[index], 24 + 400 + 8);
  }
  world.zoom = 1;
  assert.ok(view.scroll.scrolled.length > count && view.scroll.scrolled.at(-1) === view.layout.at.get("tT2"));
  assert.equal(view.aim, null);
  // The pointer finds the rows below a high card.
  const below = view.layout.at.get("r40");
  view.scroll.at = view.tops[below];
  ui.press(below); assert.equal(view.drag.key, "r40"); ui.drag(below + 1); ui.release();
  assert.deepEqual(view.sel, { kind: "lines", a: "r40", b: "r41" });
  // A narrow pane gives the text less room: it is measured again.
  world.sizes.get("pr-root")({ width: 380, height: 700 }, cx); ui.draw();
  assert.ok([...world.sizes.keys()].some((id) => id?.startsWith("pr-measure-")));
}
// A thread with a main comment and this many replies, the last one by "ann".
const talk = (count, body = (index) => "reply " + index) => thread("T1", "a.txt", 2, { comments: page(Array.from({ length: count + 1 }, (_, index) => ({ id: "R" + index, author: { login: index === count ? "ann" : "bob" }, body: index ? body(index) : "The main comment", createdAt: "2026-01-03T10:00:00Z" }))) });
const rowsOfCard = (view) => view.layout.items.filter((item) => item.thread && item.kind !== "thread").map((item) => item.kind + (item.under ? (item.first ? "*" : "+") : "")).join(" ");
for (const [count, rows, closedText] of [[0, "comment actions", null], [1, "comment replies comment* actions", "▸ 1 reply · last reply by ann"], [3, "comment replies comment* comment+ comment+ actions", "▸ 3 replies · last reply by ann"]]) {
  // 0, 1 and 3 replies, in the code: collapse, then expand. * is the first row of the block, + the others.
  const { ui, view, github } = await open({ answer: answer({ reviewThreads: page([talk(count)]) }) });
  let text = await ui.click("pr-tab-files");
  assert.equal(rowsOfCard(view), rows);
  assert.equal(text.includes("▾ Collapse replies"), count > 0);
  await ui.press_button("aT1", "reply"); ui.answer("Not sent yet");
  assert.equal(rowsOfCard(view), rows.replace("actions", count ? "reply+" : "reply*"), "the box is the last row of the block");
  if (count) {
    text = await ui.item("pT1");
    assert.ok(text.includes(closedText) && text.includes("The main comment") && !text.includes("reply 1"), closedText);
    assert.equal(rowsOfCard(view), "comment replies actions", "the replies and the box are hidden, the actions stay");
    await ui.click("pr-refresh");
    assert.equal(rowsOfCard(view), "comment replies actions", "Refresh keeps them closed");
    text = await ui.item("pT1");
    assert.ok(text.includes("▾ Collapse replies") && text.includes("reply 1"));
    assert.deepEqual([rowsOfCard(view), view.replyInput.value()], [rows.replace("actions", "reply+"), "Not sent yet"], "the box comes back with its text");
    // Reply on a thread that is collapsed opens it.
    await ui.item("pT1"); await ui.press_button("aT1", "reply");
    assert.deepEqual([rowsOfCard(view), view.replyInput.value()], [rows.replace("actions", "reply+"), "Not sent yet"]);
  }
  // The same thread in the conversation, with the same state.
  text = await ui.click("pr-tab-conversation");
  assert.deepEqual([ui.has("pr-replies-T1"), ui.has("pr-post-T1"), text.includes("▾ Collapse replies")], [count > 0, true, count > 0]);
  if (count) {
    text = await ui.click("pr-replies-T1");
    assert.ok(text.includes(closedText) && !text.includes("reply 1") && text.includes("The main comment"));
    assert.deepEqual([ui.has("pr-post-T1"), ui.has("pr-reply-T1")], [false, true]);
    text = await ui.click("pr-replies-T1");
    assert.ok(text.includes("reply 1") && ui.has("pr-post-T1"));
  }
  assert.deepEqual(github.mutations, [], "nothing of this goes to GitHub");
}
{ // A long reply wraps to the right of the line: its text is measured with the width of that place.
  const { ui, view } = await open({ answer: answer({ reviewThreads: page([talk(2, (index) => (index === 1 ? "long words ".repeat(80) : "short"))]) }) });
  await ui.click("pr-tab-files");
  const high = (key) => { const index = view.layout.at.get(key); return view.tops[index + 1] - view.tops[index]; };
  assert.ok(high("sR1") > 4 * high("sR2"), "the guess before it is measured is for more than one line");
  for (const width of [900, 380, 230]) {
    world.sizes.get("pr-root")({ width, height: 700 }, cx);
    const box = cards.cardBox(view, 13);
    assert.equal(box.body - box.under, 24 + 2 + 12 - 10, "24 px, the line, 12 px, in place of the 10 px of the main comment");
    assert.ok(box.left + box.width <= width && box.under > 100, "the card fits the pane");
    ui.draw();
    const ids = [...world.sizes.keys()].filter((id) => id?.startsWith("pr-measure-"));
    assert.deepEqual(ids.map((id) => Number(id.split("-").at(-1))), [box.body, box.under, box.under]);
    await ui.measured(90);
    assert.deepEqual([high("sR0"), high("sR1")], [24 + 90 + 8, 6 + 24 + (width === 230 ? 18 : 0) + 90 + 8], "a narrow pane has the date below the name");
    // No button leaves the card, and the box has the height for all of them.
    await ui.press_button("aT1", "reply");
    const index = view.layout.at.get("wT1"), buttons = cards.buttonsOf(view, view.layout.items[index], box);
    for (const button of buttons) assert.ok(button.x >= box.left + 39 && button.x + button.w <= box.left + box.width - 10 && button.y + button.h < high("wT1") - 8, button.id + " at " + width);
    assert.equal(new Set(buttons.map((button) => button.y)).size, width === 230 ? 2 : 1, "a narrow pane has two lines of buttons");
    await ui.press_button("wT1", "cancel");
    assert.equal(view.replying, null);
  }
}
{ // All replies have the same indent: GitHub gives a flat list, and a name with half an emoji does not break the row.
  const { ui } = await open({ answer: answer({ reviewThreads: page([thread("T1", "a.txt", 2, { comments: page([{ id: "A", author: { login: "bob" }, body: "x", createdAt: "2026-01-03T10:00:00Z" }, { id: "B", author: null, body: "", createdAt: "2026-01-03T10:00:00Z" }]) })]) }) });
  await ui.click("pr-tab-files");
  assert.ok((await ui.item("pT1")).includes("▸ 1 reply · last reply by "));
}
{ // A long thread hides its middle until a click.
  const many = thread("T1", "a.txt", 2, { comments: page(Array.from({ length: 8 }, (_, index) => ({ id: "R" + index, author: { login: "bob" }, body: "say " + index, createdAt: "2026-01-03T10:00:00Z" }))) });
  const { ui } = await open({ answer: answer({ reviewThreads: page([many]) }) });
  let text = await ui.click("pr-tab-files");
  assert.ok(text.includes("Show 5 more replies") && text.includes("say 0") && text.includes("say 7") && !text.includes("say 3"));
  text = await ui.item("eT1");
  assert.ok(text.includes("say 3"));
}
{ // The conversation: the state of the review, commits and events, filters, hidden comments, a quote.
  const bot = { __typename: "Bot", login: "ci" };
  const { ui, view } = await open({ answer: answer({
    mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewRequests: { nodes: [{ requestedReviewer: { login: "zoe" } }] }, latestOpinionatedReviews: { nodes: [{ author: { login: "bob" }, state: "CHANGES_REQUESTED" }] },
    comments: page([{ id: "C1", author: { login: "bob" }, body: "Looks\nfine.", createdAt: "2026-01-02T09:00:00Z" }, { id: "C2", author: bot, body: "Deployed. <!-- secret -->", createdAt: "2026-01-02T10:00:00Z" }, { id: "C3", author: bot, body: "Old news", createdAt: "2026-01-02T11:00:00Z", isMinimized: true, minimizedReason: "OUTDATED" }]),
    timelineItems: page([...Array.from({ length: 5 }, (_, index) => ({ __typename: "PullRequestCommit", id: "E" + index, commit: { abbreviatedOid: "sha" + index, messageHeadline: "Step " + index, committedDate: "2026-01-01T0" + index + ":00:00Z", author: { name: "Ann" } } })), { __typename: "LabeledEvent", id: "L1", createdAt: "2026-01-05T00:00:00Z", actor: { login: "ann" }, label: { name: "urgent" } }]),
  }) });
  let text = ui.draw();
  for (const part of ["@bob wants changes", "@zoe did not answer yet", "3 of 4 open · 2 on older code", "It cannot be merged yet", "sha4", "Show 2 earlier commits", "@ann added the label urgent", "Hidden: outdated"]) assert.ok(text.includes(part), part);
  for (const part of ["sha0", "Old news", "secret"]) assert.equal(text.includes(part), false, part);
  assert.ok((await ui.click("pr-commits-gE0")).includes("sha0"));
  assert.ok((await ui.click("pr-fold-C3")).includes("Old news"));
  text = await ui.click("pr-filter-people");
  assert.deepEqual([text.includes("Deployed."), text.includes("sha4"), text.includes("Looks")], [false, false, true]);
  text = await ui.click("pr-filter-open");
  assert.deepEqual([text.includes("Looks"), ui.has("pr-card-tT1"), ui.has("pr-card-tT2")], [false, true, false]);
  await ui.click("pr-next-open"); const first = view.sel.id; await ui.click("pr-next-open");
  assert.notEqual(view.sel.id, first);
  await ui.click("pr-filter-all"); ui.type("Hi."); await ui.click("pr-quote-C1");
  assert.equal(view.input.value(), "Hi.\n\n> @bob wrote:\n> Looks\n> fine.\n\n");
  // A click on the header of a thread hides and shows it, here and in the code.
  await ui.click("pr-card-tT1");
  assert.deepEqual([ui.has("pr-reply-T1"), view.layout.at.has("tT1")], [false, false]);
  await ui.click("pr-card-tT1");
  assert.ok(ui.has("pr-reply-T1") && view.layout.at.has("tT1"));
}
{ // A link that GitHub does not know says so, with a way back. A broken file and another machine have no link.
  const { ui } = await open({ answer: { data: { viewer: null, repository: { pullRequest: null } } } }, { files: { "/app/pr-links/t1.json": '{"host":"github.com","owner":"o","name":"r","number":99}' } });
  assert.ok(ui.draw().includes("GitHub has no pull request o/r#99."));
  assert.ok(ui.has("pr-unlink"));
  for (const text of ["{", "{}", "null", '{"host":"github.com","owner":"o","name":"r","number":"9"}']) {
    const { view } = await open({}, { files: { "/app/pr-links/t1.json": text } });
    assert.deepEqual([view.linked, view.where.number], [null, 7]);
  }
}
console.log("main: ok");
