// Run: node ~/.config/herdr-app/mods/pr/findings.test.mjs
import assert from "node:assert/strict";
import { parseDiff } from "./diff.js";
import { layoutItems } from "./review.js";
import { parseFindings, mergeFindings, warnings, MAX_BODY, MAX_BYTES, MAX_FINDINGS, MAX_TITLE } from "./findings.js";

const diff = parseDiff("diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n@@ -10,2 +10,3 @@\n ten\n+new\n eleven\n");
const OID = "a".repeat(40);
const pr = { repo: "o/r", number: 7, headOid: OID };
const one = (more = {}) => ({ path: "a.txt", side: "RIGHT", line: 2, startLine: null, severity: "high", title: "Wrong case", body: "This is wrong.", ...more });
const fileOf = (findings, more = {}) => ({ version: 1, pr: { ...pr }, findings, ...more });
const parse = (value, where = pr, on = diff) => parseFindings(typeof value === "string" ? value : JSON.stringify(value), where, on);
const reasonFor = (more) => {
  const result = parse(fileOf([one(more)]));
  assert.deepEqual([result.ok, result.drafts, result.outside, result.rejected.length], [true, [], [], 1], JSON.stringify(more).slice(0, 80));
  return result.rejected[0].reason;
};
const CHAR = (code) => String.fromCodePoint(code);

{ // A finding on a line of the diff is a proposed draft with the text of the row.
  const { ok, drafts, outside, rejected, cut } = parse(fileOf([one()]));
  const { id, ...draft } = drafts[0];
  assert.deepEqual(draft, { path: "a.txt", side: "RIGHT", line: 2, startSide: null, startLine: null, text: "TWO", body: "This is wrong.", from: "agent", state: "proposed", severity: "high", title: "Wrong case", warn: [] });
  assert.deepEqual([ok, outside, rejected, cut], [true, [], [], 0]);
  const left = parse(fileOf([one({ side: "LEFT" }), one({ line: 3, startLine: 1 })])).drafts;
  assert.equal(left[0].text, "two");
  assert.deepEqual([left[1].startSide, left[1].startLine, left[1].text], ["RIGHT", 1, "three"]);
  assert.equal(layoutItems(diff, [], [...drafts, ...left]).unplaced.length, 0, "each draft has a place in the diff");
}
{ // The id depends on the content only.
  const idOf = (more) => parse(fileOf([one({ title: "First", line: 1 }), one(more)])).drafts[1].id;
  assert.equal(idOf({}), parse(fileOf([one()])).drafts[0].id);
  const ids = [{}, { line: 3 }, { side: "LEFT" }, { line: 3, startLine: 1 }, { severity: "low" }, { title: "Other" }, { body: "Other" }].map(idOf);
  assert.equal(new Set(ids).size, ids.length);
}
{ // What is not a line of the diff goes outside: no test that the file exists.
  const cases = [{ path: "worker.go", line: 41 }, { line: 999 }, { line: 10, startLine: 3 }, { line: 3, startLine: 1, side: "LEFT", path: "b.txt" }, { line: 11, side: "LEFT", startLine: 2 }, { line: 2, startLine: null, path: "constructor" }];
  const { drafts, outside, rejected } = parse(fileOf(cases.map(one)));
  assert.deepEqual([drafts, rejected], [[], []], "a range over two hunks is not a draft");
  assert.deepEqual(outside.map((finding) => finding.path), cases.map((item) => item.path ?? "a.txt"));
  const { id, ...finding } = outside[0];
  assert.deepEqual(finding, { path: "worker.go", side: "RIGHT", line: 41, startLine: null, severity: "high", title: "Wrong case", body: "This is wrong.", warn: [], state: "proposed" });
  assert.equal(parse(fileOf([one()]), pr, null).outside.length, 1, "with no diff, all findings are outside");
}
{ // A file that is not finished.
  const full = JSON.stringify(fileOf([one()]));
  for (const end of [0, 1, 20, full.length - 1]) assert.equal(parse(full.slice(0, end)).code, "partial");
  assert.equal(parseFindings(null, pr, diff).code, "partial");
  assert.equal(parse(full + ",").code, "partial");
  assert.equal(parse("NaN").code, "partial");
}
{ // A file that is wrong as a whole.
  const bads = [
    "null", "[]", "1", '"x"', fileOf([], { version: 2 }), fileOf([], { version: "1" }), fileOf({}), fileOf(null), fileOf([], { extra: 1 }), fileOf([one({ id: "mine" })]),
    { version: 1, findings: [] }, { version: 1, pr }, fileOf([], { pr: null }), fileOf([], { pr: { ...pr, host: "x" } }), fileOf([], { pr: { repo: "o/r", number: 7 } }),
    fileOf([], { pr: { ...pr, repo: "o/other" } }), fileOf([], { pr: { ...pr, number: 8 } }), fileOf([], { pr: { ...pr, number: "7" } }), fileOf([], { pr: { ...pr, headOid: "main" } }), fileOf([], { pr: { ...pr, headOid: 1 } }),
  ];
  for (const value of bads) {
    const result = parse(value);
    assert.deepEqual([result.ok, result.code], [false, "bad"], JSON.stringify(value));
    assert.ok(result.reason);
  }
  const stale = parse(fileOf([one()], { pr: { ...pr, headOid: "b".repeat(40) } }));
  assert.deepEqual([stale.ok, stale.code], [false, "stale"]);
  assert.ok(stale.reason.includes("bbbbbbb") && stale.reason.includes("aaaaaaa"));
}
{ // GitHub does not look at the case of a repository name.
  assert.equal(parse(fileOf([one()]), { ...pr, repo: "O/R" }).ok, true);
  assert.equal(parse(fileOf([one()], { pr: { ...pr, repo: "O/r" } })).ok, true);
  for (const repo of [null, 7, ["o/r"], {}]) assert.equal(parse(fileOf([], { pr: { ...pr, repo } })).code, "bad", JSON.stringify(repo));
}
{ // __proto__ is an unknown key at each level, and it changes no object.
  const finding = JSON.stringify(one()), head = JSON.stringify(pr);
  for (const text of [
    '{"__proto__":{"ok":true},"version":1,"pr":' + head + ',"findings":[]}',
    '{"version":1,"pr":{"__proto__":{"x":1},' + head.slice(1) + ',"findings":[]}',
    '{"version":1,"pr":' + head + ',"findings":[{"__proto__":{"state":"accepted"},' + finding.slice(1) + ']}',
    '{"version":1,"pr":' + head + ',"findings":[{"constructor":1,' + finding.slice(1) + ']}',
  ]) assert.equal(parse(text).code, "bad", text.slice(0, 60));
  assert.equal({}.state, undefined);
  assert.equal(parse('{"__proto__":{"version":1,"findings":[]},"pr":' + head + "}").code, "bad", "a value from a prototype does not count");
}
{ // Two equal keys: the last value counts, and it is checked like any other.
  const text = JSON.stringify(fileOf([one()]));
  assert.equal(parse(text.replace('"line":2', '"line":2,"line":3')).drafts[0].line, 3);
  assert.equal(parse(text.replace('"line":2', '"line":2,"line":"3"')).rejected.length, 1);
  assert.equal(parse(text.replace('"version":1', '"version":1,"version":2')).code, "bad");
}
{ // Numbers: no text, no part of a line, no list.
  for (const line of ["2", 2.5, 0, -1, 1e300, 10000001, null, true, [2], {}]) assert.match(reasonFor({ line }), /line/);
  for (const startLine of ["1", 1.5, 0, 2, 3, false, [1]]) assert.match(reasonFor({ startLine }), /startLine/);
  assert.equal(parse(JSON.stringify(fileOf([one()])).replace('"line":2', '"line":2.0')).drafts.length, 1, "2.0 is the whole number 2");
  assert.equal(parse(JSON.stringify(fileOf([one()])).replace('"line":2', '"line":1e999')).rejected.length, 1);
}
{ // Paths that leave the repository, or that the screen would show in a wrong way.
  for (const path of ["../a.txt", "x/../a.txt", "x/..", "./a.txt", "x/./a.txt", "/etc/passwd", "-rf", "x\\..\\a.txt", "", 1, null, ["a.txt"], "a" + CHAR(0) + ".txt", "a\nb", "a\tb", "a" + CHAR(27) + "[2Jb", "a" + CHAR(0x202e) + "txt.b", "a" + CHAR(0x200b), "é".repeat(2049)]) assert.match(reasonFor({ path }), /path/i);
  assert.equal(parse(fileOf([one({ path: "..a/b..txt" })])).outside.length, 1, "two dots in a name are fine");
}
{ // The other fields.
  for (const side of ["right", "", null, 1]) assert.match(reasonFor({ side }), /side/);
  for (const severity of ["High", "critical", null, 1]) assert.match(reasonFor({ severity }), /severity/);
  for (const title of ["", "  ", "a\nb", "a\rb", "x".repeat(MAX_TITLE + 1), CHAR(0x200b), null, 1]) assert.match(reasonFor({ title }), /title/);
  for (const body of ["", " \n ", "x".repeat(MAX_BODY + 1), CHAR(7), null, {}]) assert.match(reasonFor({ body }), /body/);
  assert.equal(parse(fileOf([one({ title: CHAR(0x1f600).repeat(MAX_TITLE), body: "x".repeat(MAX_BODY) })])).drafts.length, 1, "the limits count characters");
  const { startLine, ...short } = one();
  assert.match(parse(fileOf([short])).rejected[0].reason, /startLine/);
  assert.deepEqual(parse(fileOf([null, 1, "x", [], one()])).rejected.map((entry) => entry.index), [0, 1, 2, 3], "one wrong finding does not remove the others");
}
{ // Control and bidi characters do not reach a draft, or a reason on the screen.
  const dirty = "a" + CHAR(27) + "[31m" + CHAR(0x202e) + "b" + CHAR(0x2066) + CHAR(0x200b) + CHAR(0) + CHAR(0x9b);
  const [draft] = parse(fileOf([one({ title: dirty, body: dirty + "\r\n\tc" })])).drafts;
  assert.deepEqual([draft.title, draft.body], ["a[31mb", "a[31mb\n\tc"]);
  const rejected = parse(fileOf([one({ title: dirty, line: 0 })])).rejected[0];
  assert.equal(rejected.title, "a[31mb");
  assert.equal(/[^\P{Cc}]|\p{Cf}/u.test(parse(fileOf([], { [dirty]: 1 })).reason), false);
}
{ // Copies, and many findings on one line.
  const copies = parse(fileOf([one(), one({ body: "Other words." }), one({ side: "LEFT" })]));
  assert.deepEqual([copies.drafts.length, copies.rejected.map((entry) => entry.index)], [2, [1]]);
  const many = parse(fileOf(Array.from({ length: 8 }, (_, index) => one({ title: "T" + index }))));
  assert.deepEqual([many.drafts.map((draft) => draft.title), many.rejected.length], [["T0", "T1", "T2", "T3", "T4"], 3]);
}
{ // 10,000 findings: the first 200 count, or the file is too large.
  const many = parse(fileOf(Array.from({ length: 10000 }, () => ({}))));
  assert.deepEqual([many.ok, many.rejected.length, many.cut], [true, MAX_FINDINGS, 10000 - MAX_FINDINGS]);
  assert.match(parse(fileOf(Array.from({ length: 10000 }, (_, index) => one({ line: index + 1 })))).reason, /256 KiB/);
  const lines = parse(fileOf(Array.from({ length: MAX_FINDINGS + 1 }, (_, index) => one({ line: index + 1 }))));
  assert.deepEqual([lines.drafts.length + lines.outside.length, lines.cut], [MAX_FINDINGS, 1]);
  const wide = JSON.stringify(fileOf([one({ body: "é".repeat(MAX_BYTES / 2) })]));
  assert.ok(wide.length < MAX_BYTES);
  assert.match(parse(wide).reason, /256 KiB/, "the limit counts bytes");
}
{ // What a person must see before a body goes to GitHub.
  const about = (body) => warnings(body).map((text) => /@name|suggestion|image|link|HTML/.exec(text)[0]);
  assert.deepEqual(about("Plain text, a < b, x[0], a@b.c and `code`.\n\nFix: use ctx.\n```go\nx := 1\n```"), []);
  assert.deepEqual(about("@mira look"), ["@name"]);
  assert.deepEqual(about("(@org/team)"), ["@name"]);
  assert.deepEqual(about("```suggestion\nx\n```"), ["suggestion"]);
  assert.deepEqual(about("~~~~ suggestion\nx\n~~~~"), ["suggestion"]);
  assert.deepEqual(about("[x](y)"), ["link"]);
  assert.deepEqual(about("see https://x.y"), ["link"]);
  assert.deepEqual(about("HTTPS://X.Y, <IMG src=y> and @Mira"), ["@name", "image", "link", "HTML"]);
  assert.deepEqual(about("[x][1]\n\n[1]: y"), ["link"]);
  assert.deepEqual(about("![x](y)"), ["image", "link"]);
  for (const body of ["_@mira_ see", "__@mira__", "cc **@mira**"]) assert.deepEqual(about(body), ["@name"], body);
  for (const body of ["[a [b] c](//evil.example)", "[a\nb](//evil.example)"]) assert.deepEqual(about(body), ["link"], body);
  for (const body of ["&#64;octocat", "&#x40;octocat", "&commat;octocat", "```&#115;uggestion\nx\n```", "&COMMAT;octocat"]) assert.equal(warnings(body).some((text) => text.includes("character code")), true, body);
  assert.deepEqual(warnings("a && b, &x, f(&y); R&D, 1 &# 2"), warnings("plain"), "a usual & is no character code");
  assert.deepEqual(about("Ask @mira about the retry"), ["@name"], "a title has the same warnings");
  assert.deepEqual(about("<details>"), ["HTML"]);
  assert.deepEqual(about("<!-- x -->"), ["HTML"]);
  const { drafts, outside } = parse(fileOf([one({ body: "@mira" }), one({ path: "b", body: "@mira" })]));
  assert.deepEqual([drafts[0].warn.length, outside[0].warn.length], [1, 1]);
}
{ // Hostile text takes linear time. The Herdr engine stops a run of about 500 ms.
  for (const unit of ["[", "]", "`", "~", "@", "<", "!", " ", "``` ", "] ", "@_", "``` suggestio", "&", "&a", "&#"]) {
    const start = Date.now();
    warnings(unit.repeat(Math.ceil(100000 / unit.length)));
    assert.ok(Date.now() - start < 500, "a run of " + JSON.stringify(unit) + " took " + (Date.now() - start) + " ms");
  }
}
{ // A finding is imported one time only.
  const { drafts: found } = parse(fileOf([one(), one({ line: 3 }), one({ line: 1 })]));
  const mine = { id: "m1", path: "a.txt", side: "RIGHT", line: 1, body: "Mine" };
  const first = mergeFindings([mine], found, []);
  assert.deepEqual(first, [mine, ...found]);
  const edited = { ...found[0], body: "My words", state: "accepted" };
  const ids = found.map((finding) => finding.id);
  assert.deepEqual(mergeFindings([mine, edited], found, ids), [mine, edited], "edited, dropped and submitted findings do not come back");
  assert.deepEqual(mergeFindings([edited], found, null), [edited, found[1], found[2]], "a finding that is in the drafts is not added again");
  assert.deepEqual(mergeFindings([], [found[0], found[0]], []), [found[0]]);
  assert.deepEqual(mergeFindings(null, found, null), found, "a shared list that does not exist yet is null");
  const before = [mine];
  mergeFindings(before, found, []);
  assert.deepEqual(before, [mine]);
}
console.log("findings: ok");
