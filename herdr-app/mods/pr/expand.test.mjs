// Run: node ~/.config/herdr-app/mods/pr/expand.test.mjs
import assert from "node:assert/strict";
import { parseDiff } from "./diff.js";
import { gapsOf, textLines, fits, leftOf, grow, shrink, rowsWith } from "./expand.js";
import { layoutItems, commentTarget } from "./review.js";

// The new file has 100 lines. Line 31 is new, so the old number is one less after it.
const lines = Array.from({ length: 100 }, (_, index) => "line " + (index + 1));
const ctx = (from, to) => lines.slice(from - 1, to).map((line) => " " + line + "\n").join("");
const DIFF = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -28,6 +28,7 @@ top\n" + ctx(28, 30) + "+line 31\n" + ctx(32, 34) + "@@ -43,7 +44,7 @@\n" + ctx(44, 46) + "-old\n+line 47\n" + ctx(48, 50);
const diff = parseDiff(DIFF), gaps = gapsOf(diff);
const start = { gaps, sizes: new Map(), lines: new Map([["a.txt", lines]]) };
// rows: 0 file, 1 hunk, 9 hunk
const SECOND = "r" + diff.rows.findIndex((row, n) => n > 1 && row.kind === "hunk");
const numbers = (grown) => rowsWith(diff, grown).map((row) => (row.kind === "hunk" ? "@" : row.kind === "more" ? "…" : row.kind === "file" ? "f" : row.new ?? "-"));

{ // Where the gaps are. The end of the file is not known before it is read.
  assert.deepEqual([...gaps], [["r1", { file: 0, from: 1, to: 27, delta: 0 }], [SECOND, { file: 0, from: 35, to: 43, delta: 1 }], ["m0", { file: 0, from: 51, to: null, delta: 1 }]]);
  assert.deepEqual(["r1", SECOND, "m0", "r2"].map((key) => leftOf(start, diff, key)), [27, 9, 50, 0]);
  assert.equal(leftOf({ ...start, lines: new Map() }, diff, "m0"), null);
  assert.deepEqual(rowsWith(diff, null), diff.rows);
}
{ // 20 lines at each end, then the rest. The hunk row goes when nothing is hidden above it.
  let grown = grow(start, diff, "r1", "up");
  assert.deepEqual(numbers(grown).slice(0, 4), ["f", "@", 8, 9]);
  grown = grow(grown, diff, "r1", "up");
  assert.deepEqual(numbers(grown).slice(0, 3), ["f", 1, 2]);
  grown = grow(grow(grown, diff, "m0", "down"), diff, SECOND, "all");
  assert.deepEqual(numbers(grown).filter((one) => one !== "-"), ["f", ...Array.from({ length: 70 }, (_, index) => index + 1), "…"]);
  grown = grow(grown, diff, "m0", "all");
  assert.deepEqual(numbers(grown).filter((one) => one !== "-"), ["f", ...Array.from({ length: 100 }, (_, index) => index + 1)]);
  const rows = rowsWith(diff, grown);
  for (const row of rows) if (row.extra) { assert.equal(row.text, "line " + row.new); assert.equal(row.old, row.new > 31 ? row.new - 1 : row.new); }
  assert.equal(new Set(rows.map((row) => row.n)).size, rows.length, "each row has its own number");
  assert.equal(shrink(grown, diff, "a.txt").sizes.size, 0);
  assert.equal(shrink(grown, diff, "b.txt"), grown);
  assert.equal(start.sizes.size, 0, "nothing is changed in place");
}
{ // No gap: a new file, a deleted file, and a hunk that ends with the file.
  const of = (text) => [...gapsOf(parseDiff(text)).keys()];
  assert.deepEqual(of("diff --git a/b b/b\nnew file mode 100644\n--- /dev/null\n+++ b/b\n@@ -0,0 +1 @@\n+b\n"), []);
  assert.deepEqual(of("diff --git a/b b/b\ndeleted file mode 100644\n--- a/b\n+++ /dev/null\n@@ -1 +0,0 @@\n-b\n"), []);
  assert.deepEqual(of("diff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1,3 +1,4 @@\n+x\n a\n b\n c\n\\ No newline at end of file\n"), []);
  assert.deepEqual(of("diff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1,2 +1,3 @@\n+x\n a\n b\n"), []);
}
{ // Another version of the file is not put between the rows.
  assert.equal(fits(diff, diff.files[0], lines), true);
  assert.equal(fits(diff, diff.files[0], ["one more", ...lines]), false);
  assert.deepEqual(textLines("a\r\nb\n\n"), ["a", "b", ""]);
}
{ // A thread on a hidden line goes below it when it shows. GitHub takes no new comment there.
  const thread = { id: 1, path: "a.txt", line: 40, side: "RIGHT", comments: [] };
  const draft = { id: 2, path: "a.txt", line: 40, side: "RIGHT", body: "x" };
  const place = (grown) => { const layout = layoutItems(diff, [thread], [draft], grown), at = layout.at.get("t1"); return [layout.items[at].place, layout.items[at - 1].new, layout.unplaced.length]; };
  const all = grow(start, diff, SECOND, "all");
  assert.deepEqual([place(start), place(all)], [["away", undefined, 1], ["line", 40, 1]]);
  const { items, at } = layoutItems(diff, [], [], all);
  assert.match(commentTarget(diff, items, at.get("rx0:40"), at.get("rx0:40")).error, /only on the lines of the diff/);
  assert.ok(commentTarget(diff, items, at.get("r8"), at.get("rx0:36")).error, "also when a part of the range is in the diff");
}
console.log("expand: ok");
