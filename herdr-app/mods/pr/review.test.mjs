// Run: node ~/.config/herdr-app/mods/pr/review.test.mjs
import assert from "node:assert/strict";
import { parseDiff } from "./diff.js";
import { layoutItems, visibleLayout, cardRows, itemKey, commentTarget, targetLabel, timeline, topsOf, rowAt } from "./review.js";

const diff = parseDiff("diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n@@ -10,2 +10,3 @@\n ten\n+new\n eleven\ndiff --git a/b.txt b/b.txt\nnew file mode 100644\n--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1 @@\n+b\n");
// rows: 0 file, 1 hunk, 2 ctx(1,1), 3 del(2), 4 add(2), 5 ctx(3,3), 6 hunk, 7 ctx(10,10), 8 add(11), 9 ctx(11,12), 10 file, 11 hunk, 12 add(1)
const thread = (id, path, line, side = "RIGHT") => ({ id, path, line, side, comments: [{ at: "2026-01-0" + id }] });
const draft = (id, path, line, side = "RIGHT", text) => ({ id, path, line, side, startLine: null, startSide: null, body: "x", ...(text === undefined ? {} : { text }) });

{ // Threads and drafts go after their line; the maps point at them.
  const threads = [thread(1, "a.txt", 2), thread(2, "a.txt", 2, "LEFT"), thread(3, "b.txt", 1), thread(4, "a.txt", null), thread(5, "a.txt", 999), thread(6, "gone.txt", 1)];
  const layout = layoutItems(diff, threads, [draft(7, "a.txt", 2)]);
  const keys = layout.items.map(itemKey);
  assert.deepEqual(keys, ["r0", "t5", "r1", "r2", "r3", "t2", "r4", "t1", "d7", "r5", "r6", "r7", "r8", "r9", "r10", "r11", "r12", "t3"]);
  assert.equal(keys.includes("t6"), false, "a thread on a file outside the diff has no item");
  assert.equal(keys.includes("t4"), false, "a thread whose code changed has no right line, so it has no item");
  assert.deepEqual(layout.items.filter((item) => item.place).map((item) => [item.thread.id, item.place]), [[5, "away"], [2, "line"], [1, "line"], [3, "line"]]);
  assert.deepEqual([...layout.counts], [[0, { open: 3, resolved: 0, outdated: 1, drafts: 1 }], [1, { open: 1, resolved: 0, outdated: 0, drafts: 0 }]]);
  assert.deepEqual([...layout.beside].map(([row, threads]) => [row, threads.map((thread) => thread.id)]), [[4, [1]], [3, [2]], [12, [3]]]);
  for (const [key, index] of layout.at) assert.equal(itemKey(layout.items[index]), key);
  assert.deepEqual(layout.unplaced, []);
  assert.equal(layout.items[3], diff.rows[2], "a row of the diff is not copied");
}
{ // A thread on the old side of a context line.
  const layout = layoutItems(diff, [thread(1, "a.txt", 3, "LEFT")], []);
  assert.equal(itemKey(layout.items[6]), "t1");
}
{ // No threads: the items are the rows.
  const layout = layoutItems(diff, [], []);
  assert.equal(layout.items.length, diff.rows.length);
  assert.deepEqual(layoutItems(parseDiff(""), [thread(1, "a.txt", 1)], []), { items: [], at: new Map(), beside: new Map(), counts: new Map(), unplaced: [] });
}
{ // A draft stays with its code: a line that left the diff, or changed, leaves the draft unplaced.
  const drafts = [draft(1, "a.txt", 2, "RIGHT", "TWO"), draft(2, "a.txt", 2, "RIGHT", "other code"), draft(3, "a.txt", 999), draft(4, "gone.txt", 1), draft(5, "a.txt", 2, "LEFT", "two"), draft(6, "a.txt", 11)];
  const layout = layoutItems(diff, [], drafts);
  assert.deepEqual(layout.items.filter((item) => item.kind === "draft").map((item) => item.draft.id), [5, 1, 6], "a draft with no stored text goes by its line");
  assert.deepEqual(layout.unplaced.map((entry) => entry.id), [2, 3, 4]);
}
{ // Each thread with a line is directly below the row that has that line on that side, in every place of the diff.
  const threads = [];
  for (const row of diff.rows) {
    const path = diff.files[row.file].path;
    if (row.kind === "add" || row.kind === "ctx") threads.push(thread("R" + row.n, path, row.new));
    if (row.kind === "del" || row.kind === "ctx") threads.push(thread("L" + row.n, path, row.old, "LEFT"));
  }
  const { items } = visibleLayout(layoutItems(diff, threads, []), diff, () => true, () => true, (thread) => cardRows(thread));
  let checked = 0;
  for (const [index, item] of items.entries()) {
    if (item.kind !== "thread") continue;
    let at = index;
    while (items[at].n === undefined) at--;
    assert.equal(item.thread.side === "LEFT" ? items[at].old : items[at].new, item.thread.line, item.thread.id);
    assert.equal(diff.files[items[at].file].path, item.thread.path);
    checked++;
  }
  assert.equal(checked, threads.length);
}
{ // A comment on the whole file is below the file header, also when GitHub gives it a line.
  const layout = layoutItems(diff, [{ ...thread(1, "a.txt", null), onFile: true }, { ...thread(2, "a.txt", 1), onFile: true }], []);
  assert.deepEqual(layout.items.slice(0, 3).map(itemKey), ["r0", "t1", "t2"]);
  assert.equal(layout.items[1].place, "file");
}
{ // A thread whose code changed goes below the one line that still has its code, else it has no item.
  const code = parseDiff("diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,4 +1,6 @@\n func start() {\n-\tlimit := oldLimit()\n+\tlimit := newLimit()\n+\tsame := twice()\n+\tsame := twice()\n \treturn nil\n }\n");
  // rows: 0 file, 1 hunk, 2 ctx, 3 del, 4 add, 5 add, 6 add, 7 ctx, 8 ctx
  const old = (id, last, side = "RIGHT") => ({ ...thread(id, "a.go", null, side), hunk: "@@ -1,2 +1,3 @@\n x\n" + last });
  const placeOf = (entry) => { const layout = layoutItems(code, [entry], []); const at = layout.at.get("t" + entry.id); return at === undefined ? null : [layout.items[at - 1].n, layout.items[at].place]; };
  assert.deepEqual(placeOf(old(1, "+\tlimit := newLimit()")), [4, "moved"]);
  assert.deepEqual(placeOf(old(1, "-\tlimit := oldLimit()", "LEFT")), [3, "moved"]);
  assert.deepEqual(placeOf(old(1, "+\tlimit := newLimit()\r\n\\ No newline at end of file")), [4, "moved"]);
  assert.equal(placeOf(old(1, "+\tlimit := oldLimit()")), null, "the new side does not have the removed line");
  assert.equal(placeOf(old(1, "+\tsame := twice()")), null, "two lines have this text");
  assert.equal(placeOf(old(1, " \treturn nil")), null, "a short line proves nothing");
  assert.equal(placeOf(old(1, "+\tgone := forever()")), null);
  const layout = layoutItems(code, [old(1, "+\tlimit := newLimit()"), old(2, "+\tgone := forever()")], []);
  assert.deepEqual([layout.counts.get(0), layout.beside.get(4).length], [{ open: 1, resolved: 0, outdated: 1, drafts: 0 }, 1]);
}
{ // What is on screen: a closed file is one row, a hidden thread leaves only its count in the bar.
  const full = layoutItems(diff, [thread(1, "a.txt", 2), { ...thread(2, "a.txt", 11), resolved: true }, thread(3, "a.txt", null)], []);
  const layout = visibleLayout(full, diff, () => true, (file) => file.path === "a.txt", (thread) => (thread.resolved ? null : cardRows({ ...thread, comments: [{ id: "x" }] })));
  assert.deepEqual(layout.items.map(itemKey), ["r0", "b0", "r1", "r2", "r3", "r4", "t1", "sx", "a1", "r5", "r6", "r7", "r8", "r9", "r10"]);
  assert.deepEqual({ ...layout.items[1], counts: null }, { kind: "bar", file: 0, counts: null, shown: 1, hidden: 1 });
  assert.deepEqual([layout.fileAt, layout.threadAt], [[0, 14], [6]]);
  assert.deepEqual(visibleLayout(full, diff, (file) => file.path === "b.txt", () => true).items.map(itemKey), ["r10", "r11", "r12"], "a file with no thread has no bar");
}
{ // The rows of a card: a long thread hides its middle, and the reply box takes the place of the buttons.
  const long = { id: 1, comments: Array.from({ length: 9 }, (_, index) => ({ id: "c" + index })) };
  assert.deepEqual(cardRows(long).map(itemKey), ["sc0", "p1", "e1", "sc7", "sc8", "a1"]);
  assert.equal(cardRows(long)[2].count, 6);
  assert.equal(cardRows(long, { all: true }).length, 11);
  assert.equal(cardRows({ id: 1, comments: long.comments.slice(0, 5) }, { replying: true }).map((row) => row.kind).join(" "), "comment replies comment comment comment comment reply");
}
{ // Rows of different heights: which one is at a height.
  const tops = topsOf([10, 100, 10]);
  assert.deepEqual(tops, [0, 10, 110, 120]);
  assert.deepEqual([-5, 0, 9, 10, 109, 110, 500].map((y) => rowAt(tops, y)), [0, 0, 0, 1, 1, 2, 2]);
  assert.equal(rowAt(topsOf([5]), 3), 0);
}
{ // What a selection becomes.
  const { items } = layoutItems(diff, [thread(1, "a.txt", 2)], []);
  const at = (n) => items.indexOf(diff.rows[n]);
  assert.deepEqual(commentTarget(diff, items, at(4), at(4)), { path: "a.txt", side: "RIGHT", line: 2, startSide: null, startLine: null, text: "TWO" });
  assert.deepEqual(commentTarget(diff, items, at(3), at(3)), { path: "a.txt", side: "LEFT", line: 2, startSide: null, startLine: null, text: "two" });
  assert.deepEqual(commentTarget(diff, items, at(3), at(5)), { path: "a.txt", side: "RIGHT", line: 3, startSide: "LEFT", startLine: 2, text: "three" }, "a thread item inside the range is ignored");
  assert.deepEqual(commentTarget(diff, items, at(1), at(2)), { path: "a.txt", side: "RIGHT", line: 1, startSide: null, startLine: null, text: "one" }, "a hunk header before the first line is fine");
  assert.equal(layoutItems(diff, [], [{ id: 9, body: "x", ...commentTarget(diff, items, at(3), at(5)) }]).unplaced.length, 0, "a new draft has a place");
  assert.equal(commentTarget(diff, items, at(5), at(7)).error, "A comment cannot cross two hunks.");
  assert.equal(commentTarget(diff, items, at(9), at(12)).error, "A comment cannot cross two files.");
  assert.equal(commentTarget(diff, items, at(0), at(1)).error, "Select a line of the diff.");
  assert.equal(targetLabel({ side: "RIGHT", line: 2, startSide: null, startLine: null }), "L2");
  assert.equal(targetLabel({ side: "RIGHT", line: 3, startSide: "LEFT", startLine: 2 }), "old L2-L3");
}
{ // The conversation: oldest first, reviews with nothing to say left out.
  const pr = {
    comments: [{ id: "c2", at: "2026-01-03" }, { id: "c1", at: "2026-01-01" }],
    reviews: [{ id: "v1", state: "COMMENTED", body: "", at: "2026-01-02" }, { id: "v2", state: "APPROVED", body: "", at: "2026-01-04" }, { id: "v3", state: "COMMENTED", body: "note", at: "2026-01-02" }],
    threads: [{ id: "t1", comments: [{ at: "2026-01-02T10" }] }, { id: "t0", comments: [] }],
  };
  assert.deepEqual(timeline(pr).map((entry) => entry.key), ["cc1", "vv3", "tt1", "cc2", "vv2"]);
  assert.deepEqual(timeline({ comments: [], reviews: [], threads: [] }), []);
}
console.log("review: ok");
