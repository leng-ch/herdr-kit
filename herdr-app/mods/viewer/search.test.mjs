// Run: node search.test.mjs
// Names, the answer of git grep, and the groups. The patterns run in source.test.mjs.
import assert from "node:assert/strict";
import { nameAt, nameIn, languageOf, isTest, byteToIndex, placeOf, parseGrep, groupHits, MAX_HITS, PER_FILE } from "./search.js";
import { printable, snippet } from "./text.js";
import { goToLine, lineOf } from "./editor-line.js";

const code = "a😀 := Send(x)\n\tb.Café(_y9, $z)\n";
const at = (text, by = 0) => code.indexOf(text) + by;
for (const [start, end, name] of [[at("Send"), at("Send"), "Send"], [at("Send", 2), at("Send", 2), "Send"], [at("Send", 4), at("Send", 4), "Send"], [at("Café", 1), at("Café", 1), "Café"], [at("_y9"), at("_y9", 3), "_y9"], [at("$z"), at("$z"), "$z"], [at(":="), at(":="), null], [at(" := Send"), at("Send", 4), "Send"], [code.length, code.length, null]]) assert.equal(nameAt(code, start, end), name, code.slice(start, end) + " " + start);
assert.equal(nameIn("func (s *Sender) Send(Sender)", "Send"), 17);

assert.deepEqual(["a/b.go", "x.ts", "x.tsx", "x.js", "go"].map(languageOf), ["go", "ts", "ts", null, null]);
assert.deepEqual(["a_test.go", "x.test.ts", "x.spec.tsx", "a/__tests__/x.ts", "latest.go", "test/x.go"].map(isTest), [true, true, true, true, false, false]);

assert.deepEqual([0, 1, 3, 7, 8, 99].map((byte) => byteToIndex("aé😀b", byte)), [0, 1, 2, 4, 5, 5]);

// A path with a newline, a match after an emoji, and a last record that the limit cut.
const record = (path, line, column, text) => ["ref:" + path, line, column, text].join("\0");
const output = record("a\nb.go", 3, 8, "é😀 x\n") + record("c.go", 1, 1, "x\n") + record("d.go", 5, 1, "xx");
assert.deepEqual(parseGrep(output, "ref:"), { cut: true, hits: [{ path: "a\nb.go", line: 3, byte: 7, text: "é😀 x" }, { path: "c.go", line: 1, byte: 0, text: "x" }] });
assert.deepEqual(parseGrep("", "ref:"), { hits: [], cut: false });
assert.equal(parseGrep("ref:a.go\0", "ref:").cut, true);
// The limits that keep Herdr from a stop of the script.
const tiny = parseGrep("ref:a\x001\x001\0x\n".repeat(250000), "ref:");
assert.deepEqual([tiny.hits.length, tiny.cut], [10000, true]);
assert.equal(placeOf({ text: "é😀 x x", byte: 7 }, "x"), 4);
assert.equal(placeOf({ text: "é".repeat(5000) + "name", byte: 10000 }, "name"), 5000, "far in a long line: the first place of the text");
assert.equal(placeOf({ text: "é".repeat(5000), byte: 9000 }, "name"), 0);
const generated = "x=1;".repeat(250000) + "name" + ";y=2".repeat(1000);
assert.equal(nameAt(generated, 1000002, 1000002), "name");

const hits = (path, count) => Array.from({ length: count }, (_x, line) => ({ path, line, byte: 0, text: "x" }));
const near = groupHits({ hits: [...hits("a/x.go", 2), ...hits("b/y.go", 1)], cut: false }, "b/me.go");
assert.deepEqual([near.groups.map((group) => group.path), near.count, near.more], [["b/y.go", "a/x.go"], 3, false], "the folder of the file comes first");
const long = groupHits({ hits: Array.from({ length: 10 }, (_x, n) => hits("f" + n, 40)).flat(), cut: false });
assert.deepEqual([long.groups.reduce((sum, group) => sum + group.hits.length, 0), long.count, long.more], [MAX_HITS, MAX_HITS, true]);
assert.equal(groupHits({ hits: hits("a", PER_FILE), cut: false }).more, true, "git stopped in this file");
assert.equal(groupHits({ hits: hits("a", 1), cut: true }).more, true);

assert.equal(printable("a\tb" + String.fromCodePoint(0x202e) + "c\x1b[31m\nd" + String.fromCharCode(0xd83d)), "a  bc·[31m·d");
assert.deepEqual(snippet("\t\tif x {", 5, 1), { before: "if ", match: "x", after: " {" });
const far = snippet("z".repeat(5000) + "HIT" + "y".repeat(5000), 5000, 3);
assert.equal(far.match, "HIT");
assert.ok(far.before.startsWith("…") && far.after.endsWith("…") && far.before.length + far.after.length < 250);

// The place in the Editor: the start of the line, in the units of the string.
let range = { start: 0, end: 0 }, focused = 0;
const state = { value: () => "a😀\r\nb\n", selected_range: () => range, set_selected_range: (next) => { if (next.end > 7) throw new Error("outside"); range = next; }, focus: () => { focused++; } };
for (const [line, start] of [[1, 0], [2, 5], [3, 7], [99, 7], [0, 0]]) { assert.equal(goToLine(state, line), true); assert.equal(range.start, start, "line " + line); }
goToLine(state, 2);
assert.equal(lineOf(state), 2);
assert.equal(focused, 6);
assert.equal(goToLine({ ...state, set_selected_range: () => { throw new Error("grapheme"); } }, 2), false);
console.log("search ok");
