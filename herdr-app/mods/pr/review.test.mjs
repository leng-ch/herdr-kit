// Run: node ~/.config/herdr-app/mods/pr/review.test.mjs
import assert from "node:assert/strict";
import { parseDiff } from "./diff.js";
import { layoutItems, itemKey, commentTarget, targetLabel, timeline } from "./review.js";

const diff = parseDiff("diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n@@ -10,2 +10,3 @@\n ten\n+new\n eleven\ndiff --git a/b.txt b/b.txt\nnew file mode 100644\n--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1 @@\n+b\n");
// rows: 0 file, 1 hunk, 2 ctx(1,1), 3 del(2), 4 add(2), 5 ctx(3,3), 6 hunk, 7 ctx(10,10), 8 add(11), 9 ctx(11,12), 10 file, 11 hunk, 12 add(1)
const thread = (id, path, line, side = "RIGHT") => ({ id, path, line, side, comments: [{ at: "2026-01-0" + id }] });
const draft = (id, path, line, side = "RIGHT", text) => ({ id, path, line, side, startLine: null, startSide: null, body: "x", ...(text === undefined ? {} : { text }) });

{ // Threads and drafts go after their line; the maps point at them.
  const threads = [thread(1, "a.txt", 2), thread(2, "a.txt", 2, "LEFT"), thread(3, "b.txt", 1), thread(4, "a.txt", null), thread(5, "a.txt", 999), thread(6, "gone.txt", 1)];
  const layout = layoutItems(diff, threads, [draft(7, "a.txt", 2)]);
  const keys = layout.items.map(itemKey);
  assert.deepEqual(keys, ["r0", "t4", "t5", "r1", "r2", "r3", "t2", "r4", "t1", "d7", "r5", "r6", "r7", "r8", "r9", "r10", "r11", "r12", "t3"]);
  assert.equal(keys.includes("t6"), false, "a thread on a file outside the diff has no item");
  for (const [key, index] of layout.at) assert.equal(itemKey(layout.items[index]), key);
  assert.deepEqual(layout.fileAt, [0, 15]);
  assert.deepEqual(layout.threadAt, [1, 2, 6, 8, 18]);
  assert.deepEqual(layout.unplaced, []);
  assert.equal(layout.items[4], diff.rows[2], "a row of the diff is not copied");
}
{ // A thread on the old side of a context line.
  const layout = layoutItems(diff, [thread(1, "a.txt", 3, "LEFT")], []);
  assert.equal(itemKey(layout.items[6]), "t1");
}
{ // No threads: the items are the rows.
  const layout = layoutItems(diff, [], []);
  assert.equal(layout.items.length, diff.rows.length);
  assert.deepEqual(layoutItems(parseDiff(""), [thread(1, "a.txt", 1)], []), { items: [], at: new Map(), fileAt: [], threadAt: [], unplaced: [] });
}
{ // A draft stays with its code: a line that left the diff, or changed, leaves the draft unplaced.
  const drafts = [draft(1, "a.txt", 2, "RIGHT", "TWO"), draft(2, "a.txt", 2, "RIGHT", "other code"), draft(3, "a.txt", 999), draft(4, "gone.txt", 1), draft(5, "a.txt", 2, "LEFT", "two"), draft(6, "a.txt", 11)];
  const layout = layoutItems(diff, [], drafts);
  assert.deepEqual(layout.items.filter((item) => item.kind === "draft").map((item) => item.draft.id), [5, 1, 6], "a draft with no stored text goes by its line");
  assert.deepEqual(layout.unplaced.map((entry) => entry.id), [2, 3, 4]);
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
