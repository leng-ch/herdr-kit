// Run: node ~/.config/herdr-app/mods/pr/story.test.mjs
import assert from "node:assert/strict";
import { story, passes, mergeText, placeText } from "./story.js";

const said = (id, bot = false) => ({ id, bot, at: "2026-01-03" });
const pr = {
  comments: [{ ...said("C1"), at: "2026-01-01" }, { ...said("C2", true), at: "2026-01-06" }],
  reviews: [{ id: "V1", state: "COMMENTED", body: "", at: "2026-01-04" }, { id: "V2", state: "COMMENTED", body: "", at: "2026-01-05" }, { id: "V3", state: "APPROVED", body: "", at: "2026-01-07" }],
  threads: [{ id: "T1", review: "V1", resolved: false, comments: [said("a")] }, { id: "T2", review: "V1", resolved: true, comments: [said("b", true)] }, { id: "T3", review: "gone", resolved: false, comments: [{ ...said("c"), at: "2026-01-02" }] }, { id: "T4", review: "V3", resolved: false, comments: [said("d", true), said("e")] }],
  events: [{ id: "E1", at: "2026-01-01T1", commit: "a1" }, { id: "E2", at: "2026-01-01T2", commit: "a2" }, { id: "E3", at: "2026-01-04T1", commit: null }, { id: "E4", at: "2026-01-08", commit: "a3" }],
};
const list = story(pr), keys = (filter) => list.filter((entry) => passes(entry, filter)).map((entry) => entry.key);
assert.deepEqual(keys("all"), ["cC1", "gE1", "tT3", "vV1", "tT1", "tT2", "gE3", "cC2", "vV3", "tT4", "gE4"], "threads follow their review; a review that is only a reply is left out");
assert.equal(list[1].commits.length, 2, "commits with nothing between them are one entry");
assert.deepEqual([list[3].kind, list[3].count], ["reviewed", 2]);
assert.deepEqual(keys("open"), ["tT3", "tT1", "tT4"]);
assert.deepEqual(keys("people"), ["cC1", "tT3", "vV1", "tT1", "vV3", "tT4"], "no bot and no event");
assert.deepEqual(story({ comments: [], reviews: [], threads: [] }), []);

assert.equal(mergeText({ state: "MERGED" }), null);
assert.equal(mergeText({ state: "OPEN", mergeable: "CONFLICTING", mergeState: "BLOCKED" })[1], "ansi1");
assert.ok(mergeText({ state: "OPEN", mergeable: "UNKNOWN", mergeState: "UNKNOWN" })[0].includes("did not say"));

assert.equal(placeText({ side: "RIGHT", line: 9, startLine: 7 }), "Lines 7–9");
assert.equal(placeText({ side: "LEFT", line: 9, startLine: null }), "Old line 9");
assert.equal(placeText({ side: "RIGHT", line: null, wasLine: 5, wasStart: null }), "Line 5 of an older version");
assert.equal(placeText({ line: null, onFile: true }), "The whole file");
assert.equal(placeText({ side: "RIGHT", line: null, wasLine: null }), "An older version of the file");
console.log("story: ok");
