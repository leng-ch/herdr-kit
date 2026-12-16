// Run: node ~/.config/herdr-app/mods/pr/main.test.mjs
// Drives the view (main.js) with a stand-in for Herdr (harness.mjs) and a gh that
// answers from this file: every button, key and state, with no window.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const harness = new URL("./harness.mjs", import.meta.url).href;
registerHooks({ resolve: (specifier, context, next) => (["gpui-kit", "gpui-base", "herdr"].includes(specifier) ? { url: harness, shortCircuit: true } : next(specifier, context)) });
const { world, reset, mount, settle, cx } = await import("./harness.mjs");
const { default: PullRequest } = await import("./main.js");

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
  const ui = mount(PullRequest);
  await settle();
  if (!extra?.closed) unfold(ui.view);
  return { ui, github, view: ui.view };
}

{ // The pull request of the terminal beside the pane, in both views.
  const { ui, view } = await open();
  assert.deepEqual(world.calls[0], { command: "gh", args: ["pr", "view", "--json", "number,url"], options: { cwd: "/repo", on: null } });
  assert.equal(view.phase, "ready");
  const conversation = ui.draw();
  for (const text of ["#7 Fix it", "Open", "Review required", "Checks pass", "Conversation 7", "Files 2", "The **why**.", "Looks fine.", "Please fix.", "requested changes · 2026-01-04 09:00", "zzz.txt:1", "fix → main · @ann"]) assert.ok(conversation.includes(text), text);
  const files = await ui.click("pr-tab-files");
  for (const text of ["a.txt", "@bob: Why T1?", "resolved", "outdated", "TWO", "@@ -10,2 +10,3 @@"]) assert.ok(files.includes(text), text);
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
    assert.ok(world.clipboard.startsWith("Local changes in /repo (fix → origin/main)\nFile: a.txt lines 2-2"), world.clipboard);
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
  assert.ok(files.includes("TWO") && files.includes("@bob: Why T1?") && files.includes("Collapse all"));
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
  assert.equal(view.layout.items.length, view.full.items.length, "Expand all opens every file");
  await ui.click("pr-toggle-all");
  assert.equal(view.layout.items.length, 2);
  await ui.key("j"); await ui.key("enter");
  assert.ok(view.open.has("a.txt"), "Enter opens the file of the selected row");
  await ui.key("e"); await ui.key("n");
  assert.deepEqual(view.sel, { kind: "thread", id: "T3" }, "the next thread opens its file");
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
  assert.equal(world.clipboard, 'PR o/r#7 "Fix it" (fix → main)\nFile: a.txt lines 2-3\n~~~diff\n+TWO\n three\n~~~\n', "the thread item between the lines is not in the block");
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
  view.scroll.at = 3 * 26; view.scroll.view = 130; view.scroll.scrolled.length = 0;
  ui.press(5); ui.drag(3);
  assert.deepEqual(view.scroll.scrolled, [2], "at the top edge the list goes up by one line");
  ui.drag(7);
  assert.deepEqual(view.scroll.scrolled, [2, 4], "at the bottom edge it goes down by one line");
  ui.release(); view.dragEnd = 0; view.scroll.at = 0; view.scroll.view = 0;
  await ui.click("pr-clear");
  assert.equal(view.sel, null);
  assert.ok((await ui.click("pr-tab-conversation") , await ui.command("send")).includes("Select a line, a comment or some text first."));
}
{ // Send to agent when the block cannot go in the input: it is copied, and the person is told.
  for (const [extra, why] of [
    [{ agents: [{ address: "t1", status: "blocked" }] }, "the agent waits for your answer"],
    [{ focused: { tab: "other", pane: "p9", terminal: null } }, "its pane is not shown"],
  ]) {
    const { ui } = await open({}, { props: { terminal: "t1" }, ...extra });
    await ui.click("pr-card-body");
    const text = await ui.click("pr-send");
    assert.ok(world.clipboard.endsWith("Description by @ann:\nThe **why**.\n"));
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
  assert.ok(world.clipboard.includes("Review (changes requested) by @bob:\nPlease fix."));
  await ui.click("pr-card-tT4");
  await ui.click("pr-send");
  assert.ok(world.clipboard.includes("Review thread on zzz.txt:1 (open):\n@bob:\nWhy T4?"));
  const text = await ui.pick("pr-md-cC1", "fine");
  assert.ok(text.includes("Send the selected text to the agent"));
  await ui.click("pr-send");
  assert.ok(world.clipboard.endsWith("Selected text:\n~~~\nfine\n~~~\n"));
  await ui.pick("pr-md-cC1", null);
  assert.equal(view.picked, null);
  await ui.click("pr-card-tT4"); // A second click on the header clears it.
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
  assert.equal(JSON.parse(world.storage.get("drafts:github.com/o/r#7")).length, 1);
  await ui.click("pr-send");
  assert.ok(world.clipboard.endsWith("My draft comment on a.txt old L2-L3:\nKeep the old name.\n"));
  await ui.item("d" + view.drafts[0].id);
  text = await ui.click("pr-draft-drop");
  assert.equal(view.drafts.length, 0);
  assert.equal(world.storage.has("drafts:github.com/o/r#7"), false);
  assert.ok(text.includes("No draft comments"));
}
{ // A draft outlives the pane, and belongs to its pull request.
  const first = await open();
  await first.ui.click("pr-tab-files"); await first.ui.item("r4"); first.ui.type("Later."); await first.ui.click("pr-draft");
  const saved = new Map(world.storage);
  reset(beside()); world.storage = saved; gh();
  const again = mount(PullRequest); await settle();
  assert.equal(again.view.drafts[0].body, "Later.");
  reset(beside({ props: { repo: "o/other", number: 9 } })); world.storage = saved;
  gh({ answer: answer({ number: 9 }) });
  const other = mount(PullRequest); await settle();
  assert.equal(other.view.phase, "ready");
  assert.equal(other.view.drafts.length, 0);
  assert.equal(world.calls.some((call) => call.args[1] === "view"), false, "a pull request given in the props needs no lookup");
  world.storage.set("drafts:github.com/o/r#7", "{broken");
  reset(beside()); world.storage = saved; world.storage.set("drafts:github.com/o/r#7", '[{"path":1},null,{"path":"a.txt","body":"ok","line":2,"side":"RIGHT"}]'); gh();
  const mended = mount(PullRequest); await settle();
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
  assert.ok(ui.draw().includes("**@bob** · 2026-01-03 10:00\n\nWhy T1?"));
  assert.ok((await ui.click("pr-reply")).includes("Write the reply first."));
  ui.type("Because.");
  assert.ok((await ui.click("pr-reply")).includes("Post this reply on a.txt:2?"));
  await ui.click("pr-confirm");
  assert.deepEqual(github.mutations[1], { name: "addPullRequestReviewThreadReply", thread: "T1", body: "Because." });
  github.fail = { "query=mutation(": { stderr: "gh: Resource not accessible (HTTP 403)" } };
  ui.type("Again."); await ui.click("pr-reply");
  assert.ok((await ui.click("pr-confirm")).includes("Resource not accessible (HTTP 403)"));
  assert.equal(view.input.value(), "Again.", "the text stays when GitHub refuses it");
}
{ // Resolve and unresolve, and a thread that GitHub does not let you change.
  const { ui, github } = await open({ answer: answer({ reviewThreads: page([thread("T1", "a.txt", 2), thread("T2", "b.txt", 1, { isResolved: true }), thread("T3", "a.txt", 3, { viewerCanResolve: false, viewerCanReply: false })]) }) });
  await ui.click("pr-tab-files");
  await ui.item("tT1"); await ui.click("pr-resolve");
  await ui.item("tT2"); await ui.click("pr-resolve");
  assert.deepEqual(github.mutations, [{ name: "resolveReviewThread", thread: "T1" }, { name: "unresolveReviewThread", thread: "T2" }]);
  await ui.item("tT3"); await ui.click("pr-resolve"); ui.type("x"); await ui.click("pr-reply");
  assert.equal(github.mutations.length, 2);
  assert.ok((await ui.command("resolve")).includes("GitHub does not let you change this thread."));
}
{ // Keys and commands move the selection; typing in the box keeps the keys.
  const { ui, view } = await open();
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
  assert.deepEqual(view.sel, { kind: "thread", id: "T3" }, "after the last thread comes the first");
  await ui.key("n");
  assert.deepEqual(view.sel, { kind: "thread", id: "T1" });
  await ui.key("n", { shift: true }); await ui.key("n", { shift: true });
  assert.deepEqual(view.sel, { kind: "thread", id: "T2" }, "before the first thread comes the last");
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
{ // The timer: a new branch in the terminal, a stale screen, and when it must wait.
  const { ui, view, github } = await open();
  const reads = () => world.calls.filter((call) => call.args.join(" ").includes("query=query(")).length;
  await ui.tick();
  assert.equal(reads(), 1, "a fresh screen is not read again");
  view.loadedAt -= 121000;
  ui.type("half a sentence"); view.input.emit("focus", {notify() {}});
  await ui.tick();
  assert.equal(reads(), 1, "not while the person types");
  view.input.emit("blur", {notify() {}});
  world.window = { visible: true, active: false };
  await ui.tick();
  assert.equal(reads(), 1, "not while the window is behind another");
  world.window = { visible: true, active: true };
  await ui.tick();
  assert.equal(reads(), 2);
  assert.equal(view.input.value(), "half a sentence", "reading again keeps the text");
  world.panes[0].branch = "other";
  github.view = { stdout: '{"number":8,"url":"https://github.com/o/r/pull/8"}' }; github.answer = answer({ number: 8, title: "Other" });
  assert.ok((await ui.tick()).includes("#8 Other"));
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
  assert.ok(many.ui.draw().includes("older entries are on GitHub only."));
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
    assert.deepEqual([tall().top, tall().max], [130, 160], "below the line");
    const up = tall({ bounds: { x: 0, y: 0, width: 800, height: 150 } });
    assert.deepEqual([up.top, up.bottom, up.max], [undefined, 46, 104], "above it near the end of the pane");
    world.zoom = 2;
    assert.deepEqual([tall({ bounds: { x: 0, y: 0, width: 1600, height: 800 } }).top], [130], "zoom");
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
    ({ ui, view } = await start()); view.unpeek(cx); ui.over(4); view.scroll.at = 26; now += 2000; ui.wait(); assert.equal(view.peek, null, "another line is under the pointer now");
    ({ ui, view, github } = await start());
    github.view = { stdout: '{"number":8,"url":"https://github.com/o/r/pull/8"}' }; github.answer = answer({ number: 8, reviewThreads: page([]) }); github.fail = { "pr diff": { stderr: "diff too large" } };
    await view.load(cx, true, false); assert.deepEqual([view.pr.number, view.diff.files.length], [8, 0], "not the diff of the last pull request");
  } finally { Date.now = clock; }
}
{ // gh is called no more than needed: the lookup and the diff are kept while nothing says they changed.
  const { ui, view, github } = await open();
  const count = () => { const names = world.calls.map((call) => (call.args[0] === "api" ? "query" : call.args[1])); world.calls.length = 0; return names.sort().join(" "); };
  assert.equal(count(), "diff query view", "open");
  view.loadedAt -= 121000;
  await ui.tick();
  assert.equal(count(), "query", "a stale screen asks for the pull request only");
  ui.type("x"); await ui.click("pr-comment"); await ui.click("pr-confirm");
  assert.equal(count(), "query query", "a comment: the write, then the pull request");
  github.answer = answer({ headRefOid: "def" }); github.diff = DIFF.replace("+TWO", "+2");
  view.loadedAt -= 121000;
  assert.ok((await ui.click("pr-tab-files"), await ui.tick()).includes("2"));
  assert.equal(count(), "diff query", "a new commit: the diff too");
  await ui.click("pr-refresh");
  assert.equal(count(), "diff query view", "Refresh reads everything");
  world.focused = { tab: "other", pane: "p9", terminal: null };
  view.loadedAt -= 121000;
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
  const first = mount(PullRequest);
  world.focused = { tab: "tab", pane: "p3", terminal: null };
  const second = mount(PullRequest);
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
  assert.deepEqual(JSON.parse(world.storage.get("drafts:github.com/o/r#7")).map((draft) => draft.body), ["From the first.", "From the second."]);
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
  assert.equal(world.storage.has("drafts:github.com/o/r#7"), false, "the draft that GitHub took is not kept for a second post");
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
  await ui.click("pr-tab-files"); await ui.item("tT1"); ui.type("Because."); await ui.click("pr-reply");
  ui.draw();
  const stale = { reply: world.clicks.get("pr-reply"), resolve: world.clicks.get("pr-resolve"), confirm: world.clicks.get("pr-confirm") };
  github.answer = answer({ reviewThreads: page([]) });
  await ui.command("refresh");
  assert.deepEqual([view.sel, view.confirm], [null, null]);
  stale.reply({}, cx); stale.resolve({}, cx); stale.confirm({}, cx); // Presses on buttons of a frame from before.
  await ui.item("r4"); ui.draw();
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
  const one = mount(PullRequest); await settle();
  assert.deepEqual([one.view.tab, one.view.terminal, world.calls[0].options.cwd], ["tab", "t1", "/repo"], "one tab has a pr pane: that is the tab");
  reset(beside({ panes: [...beside().panes, far, { pane: "p9", terminal: null, mod: "pr", tab: "third" }, { pane: "p10", terminal: "t10", tab: "third", cwd: "/third", branch: "x", status: null }], focused: { tab: "far", pane: "p8", terminal: "t8" } }));
  gh();
  const two = mount(PullRequest); await settle();
  assert.ok(two.draw().includes("No terminal in this tab."), "two tabs have a pr pane: the pane does not guess");
  assert.equal(world.calls.length, 0);
  world.focused = { tab: "third", pane: "p9", terminal: null }; // The person comes to the pane and presses Refresh.
  await two.click("pr-refresh");
  assert.deepEqual([two.view.tab, two.view.terminal, world.calls[0].options.cwd, two.view.phase], ["third", "t10", "/third", "ready"]);
}
console.log("main: ok");
