// Run: node ~/.config/herdr-app/mods/pr/context.test.mjs
import assert from "node:assert/strict";
import { parseDiff } from "./diff.js";
import { sanitize, linesBlock, threadBlock, commentBlock, reviewBlock, descriptionBlock, draftBlock, textBlock, MAX_LENGTH } from "./context.js";

const pr = { repo: "o/r", number: 7, title: "Fix it", head: "fix", base: "main", author: "ann", body: "Why\n\nBecause." };
const diff = parseDiff("diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,3 +1,3 @@\n one\n-\ttwo\n+\tTWO\n three\ndiff --git a/b.go b/b.go\ndeleted file mode 100644\n--- a/b.go\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n");
const ESC = String.fromCharCode(27), BEL = String.fromCharCode(7), ZWSP = String.fromCodePoint(0x200b), RLO = String.fromCodePoint(0x202e), LS = String.fromCodePoint(0x2028);

{ // Nothing in the text can end the paste or type a key.
  const hostile = "a" + ESC + "[201~rm -rf /" + BEL + "\r\nb\rc" + ZWSP + RLO + LS + "\td" + String.fromCharCode(0) + String.fromCharCode(0x9b);
  assert.equal(sanitize(hostile), "a[201~rm -rf /\nb\nc\td");
  const emoji = String.fromCodePoint(0x1f600);
  assert.equal(sanitize("a" + emoji + "b" + emoji[0] + "c" + emoji[1]), "a" + emoji + "bc", "a whole emoji stays; half of one goes");
  assert.equal(sanitize(null), "");
  assert.equal(sanitize(12), "12");
  for (const block of [commentBlock(pr, { author: "x", body: hostile }), textBlock(pr, hostile), threadBlock(pr, { path: "p" + ESC, line: 1, comments: [{ author: "x" + ESC, body: hostile }] })]) {
    assert.equal(/[^\P{Cc}\n\t]|\p{Cf}/u.test(block), false);
  }
}
{ // Lines of one file, with the tab of the code kept.
  assert.equal(linesBlock(pr, diff, diff.rows.slice(3, 5)), 'PR o/r#7 "Fix it" (fix → main)\nFile: a.go lines 2-2\n~~~diff\n-\ttwo\n+\tTWO\n~~~\n');
  assert.equal(linesBlock(pr, diff, [diff.rows[3]]), 'PR o/r#7 "Fix it" (fix → main)\nFile: a.go old lines 2-2\n~~~diff\n-\ttwo\n~~~\n');
}
{ // Lines of two files, a header row alone, and a fence inside the code.
  const block = linesBlock(pr, diff, diff.rows.slice(4));
  assert.equal(block.split("File: ").length, 3);
  assert.ok(block.includes("File: b.go old lines 1-1\n~~~diff\n@@ -1 +0,0 @@\n-gone\n~~~"));
  assert.equal(linesBlock(pr, diff, [diff.rows[0]]), 'PR o/r#7 "Fix it" (fix → main)\nFile: a.go\n');
  const fence = parseDiff("diff --git a/m.md b/m.md\n--- a/m.md\n+++ b/m.md\n@@ -0,0 +1 @@\n+~~~\n");
  assert.ok(linesBlock(pr, fence, fence.rows).includes("~~~~diff\n@@ -0,0 +1 @@\n+~~~\n~~~~\n"));
}
{ // Comments, threads, reviews, the description, a draft, selected text.
  const thread = { path: "a.go", line: 2, resolved: false, outdated: false, comments: [{ author: "bob", body: "Why?" }, { author: "ann", body: "Because.", pending: true }] };
  assert.equal(threadBlock(pr, thread), 'PR o/r#7 "Fix it" (fix → main)\nReview thread on a.go:2 (open):\n@bob:\nWhy?\n@ann (pending):\nBecause.\n');
  assert.ok(threadBlock(pr, { ...thread, line: null, resolved: true }).includes("Review thread on a.go (resolved):"));
  assert.ok(threadBlock(pr, { ...thread, outdated: true }).includes("(outdated)"));
  assert.equal(commentBlock(pr, { author: "bob", body: "Hi" }), 'PR o/r#7 "Fix it" (fix → main)\nComment by @bob:\nHi\n');
  assert.ok(reviewBlock(pr, { author: "bob", state: "CHANGES_REQUESTED", body: "No." }).includes("Review (changes requested) by @bob:\nNo.\n"));
  assert.ok(descriptionBlock(pr).endsWith("Description by @ann:\nWhy\n\nBecause.\n"));
  assert.ok(descriptionBlock({ ...pr, body: "" }).endsWith("(empty)\n"));
  assert.ok(draftBlock(pr, { path: "a.go", side: "RIGHT", line: 3, startSide: "LEFT", startLine: 2, body: "Note" }).endsWith("My draft comment on a.go old L2-L3:\nNote\n"));
  assert.equal(textBlock(pr, "some words"), 'PR o/r#7 "Fix it" (fix → main)\nSelected text:\n~~~\nsome words\n~~~\n');
}
{ // A block that is too long is cut, and says so.
  const long = commentBlock(pr, { author: "bob", body: "x".repeat(MAX_LENGTH * 2) });
  assert.ok(long.length < MAX_LENGTH + 100);
  assert.ok(long.endsWith("characters)\n"));
  const emoji = String.fromCodePoint(0x1f600);
  for (let shift = 0; shift < 4; shift++) assert.equal(/\p{Cs}/u.test(commentBlock(pr, { author: "bob", body: "x".repeat(shift) + emoji.repeat(MAX_LENGTH) })), false, "the cut does not leave half an emoji");
}
console.log("context: ok");
