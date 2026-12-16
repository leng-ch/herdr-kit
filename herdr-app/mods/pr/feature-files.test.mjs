// Run: node feature-files.test.mjs
// Key o and "Open file", with a fake view (see I4 of the plan) and the stubs of harness.mjs.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const harness = new URL("./harness.mjs", import.meta.url).href;
registerHooks({ resolve: (specifier, context, next) => (specifier === "herdr" ? { url: harness, shortCircuit: true } : next(specifier, context)) });
const { world, reset, settle, cx } = await import("./harness.mjs");
const { default: feature, openFile, newLine, target } = await import("./feature-files.js");
const { parseDiff } = await import("./diff.js");
const { layoutItems, itemKey } = await import("./review.js");

const DIFF = "diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,5 +1,4 @@\n one\n-two\n-three\n+TWO\n four\n five\n@@ -20,2 +19,0 @@\n-x\n-y\n"
  + "diff --git a/gone.go b/gone.go\ndeleted file mode 100644\n--- a/gone.go\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n"
  + "diff --git a/new name.ts b/new name.ts\nnew file mode 100644\n--- /dev/null\n+++ b/new name.ts\n@@ -0,0 +1 @@\n+b\n";
// rows: 0 file, 1 hunk, 2 one, 3 -two, 4 -three, 5 +TWO, 6 four, 7 five, 8 hunk, 9 -x, 10 -y, 11 file gone, 12 hunk, 13 -bye, 14 file new, 15 hunk, 16 +b

function fake(at, extra = {}) {
  const diff = parseDiff(DIFF), layout = layoutItems(diff, [], []);
  return { pr: { headOid: "f".repeat(40) }, diff, layout, sel: at === null ? null : { kind: "lines", a: itemKey(layout.items[at]), b: itemKey(layout.items[at]) }, ext: {}, note: null, tab: "tab", view: "files", machine: null,
    where: { host: "github.com", owner: "Acme", name: "Pay", number: 7 }, button: (_t, id, label, action) => ({ id, label, action }), ...extra };
}
const PANES = [{ pane: "p0", terminal: "t9", tab: "far", cwd: "/far" }, { pane: "p1", terminal: "t1", tab: "tab", cwd: "/repo" }, { pane: "p2", terminal: "vps/t7", tab: "tab", cwd: "/remote" }, { pane: "p3", terminal: null, mod: "pr", tab: "tab" }];
// /repo is the clone, as git says it.
const git = async (_command, args) => { const at = args[1], text = args.slice(2).join(" "); return at !== "/repo" ? { code: 128, stdout: "", stderr: "fatal" } : { code: 0, stdout: text.startsWith("rev-parse") ? "/repo\n" : "origin\tgit@github.com:acme/pay.git (fetch)\n", stderr: "" }; };
const start = (extra = {}) => reset({ panes: PANES, run: git, shared: {}, ...extra });
const PROPS = { target: "github.com/acme/pay#7", host: "github.com", repo: "Acme/Pay", number: 7, oid: "f".repeat(40), clone: "/repo", path: "a.go", line: 2, changed: ["a.go", "new name.ts"] };

{ // The line is of the new version.
  const { rows } = parseDiff(DIFF);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 16].map((at) => newLine(rows, rows[at])), [1, 1, 1, 1, 2, 2, 3, 4, 19, 19, 19, 1]);
}
{ // "No newline at end of file" belongs to its hunk. A note before the first hunk belongs to the file.
  const { rows } = parseDiff("diff --git a/a.go b/a.go\nold mode 100644\nnew mode 100755\n--- a/a.go\n+++ b/a.go\n@@ -100,3 +100,2 @@\n one\n two\n-three\n\\ No newline at end of file\ndiff --git a/b.png b/b.png\nBinary files a/b.png and b/b.png differ\n");
  const notes = rows.filter((row) => row.kind === "note");
  assert.deepEqual(notes.map((row) => [rows[row.n - 1].kind === "file", newLine(rows, row)]).sort(), [[false, 101], ...notes.slice(1).map(() => [true, 1])]);
  assert.ok(notes.length >= 2);
}
{ // Key o opens the viewer beside the pull request pane, at the line of the selection.
  start();
  const view = fake(4);
  assert.equal(feature.keys.o, "open_file");
  assert.equal(feature.when(view, "o"), true);
  feature.commands[feature.keys.o](view, cx);
  await settle();
  assert.deepEqual(world.runs, [["pane.split", { direction: "right", pane: "p3", mod: "viewer", props: PROPS }]]);
  assert.deepEqual(world.shared["pr.clones"], { "github.com/acme/pay": "/repo" });
  assert.equal(world.calls.some((call) => call.args.includes("/remote")), false, "the folder of another machine is not asked for");
  assert.equal(world.calls[0].args[1], "/repo", "the folder of this tab first");
}
{ // The folder of a terminal on another machine is not a folder of this computer, also when it is the first one and looks like a clone.
  start({ panes: [PANES[2], PANES[1], PANES[3]], run: (command, args) => git(command, args.map((arg) => (arg === "/remote" ? "/repo" : arg))) });
  openFile(fake(null), { path: "a.go", line: 2 }, cx);
  await settle();
  assert.deepEqual([world.runs[0][1].props.clone, world.calls.some((call) => call.args.includes("/remote"))], ["/repo", false]);
}
{ // An open viewer of this tab gets the same values, and no second pane opens.
  start({ panes: [...PANES, { pane: "v0", mod: "viewer", terminal: null, tab: "far" }, { pane: "v1", mod: "viewer", terminal: null, tab: "tab" }] });
  openFile(fake(null), { path: "a.go", line: 2 }, cx);
  await settle();
  const { n, ...rest } = world.shared["viewer.goto"];
  assert.deepEqual(rest, PROPS);
  assert.ok(Number.isInteger(n));
  assert.deepEqual(world.runs, [["viewer.show", undefined], ["pane.focus", { pane: "v1" }]]);
}
{ // The button is there only with a line or a file that is selected.
  start();
  const [button] = feature.headerActions(fake(0), {}, cx);
  assert.equal(button.label, "Open file");
  button.action(cx);
  await settle();
  assert.deepEqual([world.runs[0][1].props.path, world.runs[0][1].props.line], ["a.go", 1]);
  assert.deepEqual(feature.headerActions(fake(null), {}, cx), []);
  assert.equal(target(fake(null)), null);
  const view = fake(null);
  feature.commands.open_file(view, cx);
  assert.ok(view.note.error);
}
{ // A deleted file, and a terminal on another machine: a message and nothing opens.
  start();
  const deleted = fake(13), remote = fake(5, { machine: "vps" });
  for (const view of [deleted, remote]) feature.commands.open_file(view, cx);
  await settle();
  assert.match(deleted.note.text, /gone\.go does not exist in this version/);
  assert.match(remote.note.text, /this computer only/);
  assert.deepEqual([world.runs, world.calls], [[], []]);
}
{ // A local view opens the file of the folder, with no search for a clone.
  start();
  openFile(fake(null, { where: null, pr: { local: true, cwd: "/work" } }), { path: "new name.ts", line: 1 }, cx);
  assert.deepEqual(world.runs[0][1].props, { target: "local:/work", clone: "/work", oid: null, path: "new name.ts", line: 1, changed: ["a.go", "new name.ts"] });
  assert.equal(world.calls.length, 0);
}
{ // No clone: the viewer opens without one. Two fast presses open the last file only.
  start({ panes: PANES.slice(3) });
  const view = fake(null);
  openFile(view, { path: "a.go", line: 2 }, cx);
  openFile(view, { path: "new name.ts", line: 1 }, cx);
  await settle();
  assert.equal(world.runs.length, 1);
  assert.deepEqual([world.runs[0][1].props.clone, world.runs[0][1].props.path], [null, "new name.ts"]);
  assert.equal(world.shared["pr.clones"], undefined);
}
console.log("feature-files ok");
