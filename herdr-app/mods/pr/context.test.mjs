// Run: node ~/.config/herdr-app/mods/pr/context.test.mjs
import assert from "node:assert/strict";
import { parseDiff } from "./diff.js";
import { sanitize, linesBlock, threadBlock, commentBlock, reviewBlock, descriptionBlock, draftBlock, textBlock, withMessage, MAX_LENGTH } from "./context.js";

const pr = { author: "ann", body: "Why\n\nBecause." };
const diff = parseDiff("diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,3 +1,3 @@\n one\n-\ttwo\n+\tTWO\n three\ndiff --git a/b.go b/b.go\ndeleted file mode 100644\n--- a/b.go\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n");
const ESC = String.fromCharCode(27), BEL = String.fromCharCode(7), ZWSP = String.fromCodePoint(0x200b), RLO = String.fromCodePoint(0x202e), LS = String.fromCodePoint(0x2028);

{ // Nothing in the text can end the paste or type a key.
  const hostile = "a" + ESC + "[201~rm -rf /" + BEL + "\r\nb\rc" + ZWSP + RLO + LS + "\td" + String.fromCharCode(0) + String.fromCharCode(0x9b);
  assert.equal(sanitize(hostile), "a[201~rm -rf /\nb\nc\td");
  const emoji = String.fromCodePoint(0x1f600);
  assert.equal(sanitize("a" + emoji + "b" + emoji[0] + "c" + emoji[1]), "a" + emoji + "bc", "a whole emoji stays; half of one goes");
  assert.equal(sanitize(null), "");
  assert.equal(sanitize(12), "12");
  for (const block of [commentBlock({ author: "x", body: hostile }), textBlock(hostile), threadBlock({ path: "p" + ESC, line: 1, comments: [{ author: "x" + ESC, body: hostile }] })]) {
    assert.equal(/[^\P{Cc}\n\t]|\p{Cf}/u.test(block), false);
  }
}
{ // Lines: only the place, with the numbers of the new version if there are any.
  assert.equal(linesBlock(diff, diff.rows.slice(3, 5)), "> a.go:2\n");
  assert.equal(linesBlock(diff, diff.rows.slice(2, 6)), "> a.go:1-3\n");
  assert.equal(linesBlock(diff, [diff.rows[3]]), "> a.go:2 (old version)\n");
  assert.equal(linesBlock(diff, [diff.rows[0]]), "> a.go\n", "a header row has no line");
  assert.equal(linesBlock(diff, diff.rows.slice(4)), "> a.go:2-3\n> b.go:1 (old version)\n", "one line for each file");
}
{ // Comments, threads, reviews, the description, a draft, selected text.
  const thread = { path: "a.go", startLine: null, line: 2, side: "RIGHT", resolved: false, outdated: false, comments: [{ author: "bob", body: "Why?\n\nTell me." }, { author: "ann", body: "Because.", pending: true }] };
  assert.equal(threadBlock(thread), "> a.go:2\n> @bob: Why?\n>\n> Tell me.\n> @ann (pending): Because.\n");
  assert.ok(threadBlock({ ...thread, startLine: 1 }).startsWith("> a.go:1-2\n"));
  assert.ok(threadBlock({ ...thread, side: "LEFT" }).startsWith("> a.go:2 (old version)\n"));
  assert.ok(threadBlock({ ...thread, line: null, outdated: true }).startsWith("> a.go (outdated)\n"));
  assert.equal(commentBlock({ author: "bob", body: "Hi" }), "> @bob: Hi\n");
  assert.equal(reviewBlock({ author: "bob", state: "CHANGES_REQUESTED", body: "No." }), "> @bob (changes requested): No.\n");
  assert.equal(descriptionBlock(pr), "> Description by @ann:\n> Why\n>\n> Because.\n");
  assert.ok(descriptionBlock({ ...pr, body: "" }).endsWith("(empty)\n"));
  assert.equal(draftBlock({ path: "a.go", side: "RIGHT", line: 3, startSide: "RIGHT", startLine: 2, body: "Note" }), "> a.go:2-3\nNote\n");
  assert.equal(draftBlock({ path: "a.go", side: "RIGHT", line: 3, startSide: "LEFT", startLine: 2, body: "Note" }), "> a.go:3\nNote\n", "numbers of two versions are not one range");
  assert.equal(textBlock("some words"), "> some words\n");
}
{ // What the person typed is after the block, also when the block is cut.
  const block = commentBlock({ author: "bob", body: "x".repeat(MAX_LENGTH * 2) });
  assert.equal(withMessage(block, "  Why?" + ESC + "\r\nTell me. "), block + "Why?\nTell me.\n");
  assert.equal(withMessage("a\n", " \n"), "a\n");
}
{ // A block that is too long is cut, and says so.
  const long = commentBlock({ author: "bob", body: "x".repeat(MAX_LENGTH * 2) });
  assert.ok(long.length < MAX_LENGTH + 100);
  assert.ok(long.endsWith("characters)\n"));
  const emoji = String.fromCodePoint(0x1f600);
  for (let shift = 0; shift < 4; shift++) assert.equal(/\p{Cs}/u.test(commentBlock({ author: "bob", body: "x".repeat(shift) + emoji.repeat(MAX_LENGTH) })), false, "the cut does not leave half an emoji");
}
console.log("context: ok");
