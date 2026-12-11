// Run: node ~/.config/herdr-app/mods/pr/diff.test.mjs
import assert from "node:assert/strict";
import { parseDiff, unquote, isLine } from "./diff.js";

const kinds = (diff) => diff.rows.map((row) => row.kind).join(" ");

{ // A changed file: numbers on both sides, counts for each file.
  const diff = parseDiff("diff --git a/src/a.js b/src/a.js\nindex 1..2 100644\n--- a/src/a.js\n+++ b/src/a.js\n@@ -3,4 +3,5 @@ function f() {\n keep\n-old\n+new\n+more\n keep\n keep\n");
  assert.equal(diff.files.length, 1);
  assert.deepEqual({ ...diff.files[0] }, { index: 0, path: "src/a.js", oldPath: null, status: "M", add: 2, del: 1, binary: false, row: 0 });
  assert.equal(kinds(diff), "file hunk ctx del add add ctx ctx");
  assert.deepEqual(diff.rows.filter(isLine).map((row) => [row.old, row.new]), [[3, 3], [4, undefined], [undefined, 4], [undefined, 5], [5, 6], [6, 7]]);
  assert.deepEqual(diff.rows.map((row) => row.n), [0, 1, 2, 3, 4, 5, 6, 7], "n is the index of the row");
}
{ // A new file and a deleted file.
  const diff = parseDiff("diff --git a/new.txt b/new.txt\nnew file mode 100644\nindex 0..1\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+one\n+two\ndiff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\nindex 1..0\n--- a/gone.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n");
  assert.deepEqual(diff.files.map((file) => [file.path, file.status, file.add, file.del]), [["new.txt", "A", 2, 0], ["gone.txt", "D", 0, 1]]);
  assert.equal(diff.files[1].row, 4);
  assert.equal(diff.rows[6].old, 1, "a hunk header with no count has one line");
}
{ // A rename with no change, a rename with a change, a binary file.
  const diff = parseDiff("diff --git a/old name.txt b/new name.txt\nsimilarity index 100%\nrename from old name.txt\nrename to new name.txt\ndiff --git a/x.go b/y.go\nsimilarity index 90%\nrename from x.go\nrename to y.go\n--- a/x.go\n+++ b/y.go\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/img.png b/img.png\nindex 1..2 100644\nBinary files a/img.png and b/img.png differ\n");
  assert.deepEqual(diff.files.map((file) => [file.path, file.oldPath, file.status, file.binary]), [["new name.txt", "old name.txt", "R", false], ["y.go", "x.go", "R", false], ["img.png", null, "M", true]]);
  assert.equal(diff.rows[1].text, "Renamed from old name.txt");
}
{ // A path that git quotes, and a path with a space that git does not quote.
  const diff = parseDiff('diff --git "a/caf\\303\\251 \\"x\\".txt" "b/caf\\303\\251 \\"x\\".txt"\nnew file mode 100644\n--- /dev/null\n+++ "b/caf\\303\\251 \\"x\\".txt"\n@@ -0,0 +1 @@\n+hi\ndiff --git a/a b/c d.txt b/a b/c d.txt\ndeleted file mode 100644\n');
  assert.equal(diff.files[0].path, 'café "x".txt');
  assert.equal(diff.files[1].path, "a b/c d.txt", "the header alone gives the path of a file with no +++ line");
  assert.equal(unquote('"tab\\there"'), "tab\there");
  assert.equal(unquote("plain"), "plain");
  assert.equal(unquote('"bad\\377"'), "bad\\377", "bytes that are not UTF-8 stay as written");
}
{ // Content that looks like a header stays content; "No newline" is a note.
  const diff = parseDiff("diff --git a/t b/t\n--- a/t\n+++ b/t\n@@ -1,2 +1,2 @@\n--- a/not-a-header\n+++ b/not-a-header\n-diff --git a/x b/x\n+@@ -1 +1 @@\n\\ No newline at end of file\n");
  assert.equal(diff.files.length, 1);
  assert.equal(diff.files[0].path, "t");
  assert.equal(kinds(diff), "file hunk del add del add note");
  assert.equal(diff.rows[2].text, "-- a/not-a-header");
}
{ // CRLF line ends, a context line whose space was removed, a hunk shorter than its header.
  const diff = parseDiff("diff --git a/w b/w\r\n--- a/w\r\n+++ b/w\r\n@@ -1,3 +1,3 @@\r\n a\r\n\r\n-b\r\n+c\r\n");
  assert.equal(kinds(diff), "file hunk ctx ctx del add");
  assert.equal(diff.rows[2].text, "a");
  const short = parseDiff("diff --git a/s b/s\n--- a/s\n+++ b/s\n@@ -1,9 +1,9 @@\n a\ndiff --git a/z b/z\nnew file mode 100644\n");
  assert.deepEqual(short.files.map((file) => file.path), ["s", "z"]);
}
{ // Nothing, text that is not a diff, and the row limit.
  assert.deepEqual(parseDiff(""), { files: [], rows: [], truncated: false });
  assert.deepEqual(parseDiff(undefined), { files: [], rows: [], truncated: false });
  assert.deepEqual(parseDiff("not a diff\n@@ -1 +1 @@\n+x\n"), { files: [], rows: [], truncated: false });
  const big = parseDiff("diff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -0,0 +1,50 @@\n" + "+x\n".repeat(50), 10);
  assert.equal(big.rows.length, 10);
  assert.equal(big.truncated, true);
}
console.log("diff: ok");
