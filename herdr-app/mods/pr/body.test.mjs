// Run: node ~/.config/herdr-app/mods/pr/body.test.mjs
import assert from "node:assert/strict";
import { tidy, estimate } from "./body.js";

const fence = "```";
assert.equal(tidy("plain **text**"), "plain **text**");
assert.equal(tidy("a <!-- x\n" + fence + "\ny --> b"), "a \n b", "a comment of HTML can cover lines");
assert.equal(tidy("a <!-- no end\nb"), "a");
assert.equal(tidy("<img src='https://x/y.png' alt=\"A [b]\"> ![c](https://x/z.png \"t\") <img>"), "[image: A b](https://x/y.png) [image: c](https://x/z.png) [image]");
assert.equal(tidy("<details><summary>More <b>x</b></summary>\n\n\n\nin</details>"), "**More x**\n\nin");
assert.equal(tidy('<a href="https://x">link</a> <sub>s</sub>'), "[link](https://x) s");
assert.equal(tidy("Vec<String> a < b, `<b>` and `<!--`").startsWith("Vec<String> a < b, `<b>`"), true, "code and other text stay");
assert.equal(tidy(fence + "html\n<b>x</b>\n\n\n<!-- y -->\n" + fence), fence + "html\n<b>x</b>\n\n\n<!-- y -->\n" + fence, "a fence stays as it is");
assert.equal(tidy(fence + "suggestion\nx := 1\n" + fence), "**Suggested change**\n\n" + fence + "\nx := 1\n" + fence);
assert.equal(tidy("~~~~\n" + fence + "\n<b>\n~~~~\n<b>x</b>"), "~~~~\n" + fence + "\n<b>\n~~~~\nx", "only the same mark ends a fence");
const cut = tidy(fence + "\n" + "x".repeat(50), 20);
assert.ok(cut.split(fence).length === 3 && cut.includes("The text is longer"), "a cut in a fence closes it");
assert.equal(/\p{Cs}/u.test(tidy("x".repeat(9) + "😀", 10)), false, "no half of an emoji");
assert.equal(tidy(""), "");
assert.ok(estimate("x".repeat(400), 40) > estimate("x", 40));
console.log("body: ok");
