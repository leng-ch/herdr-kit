// Run: node ~/.config/herdr-app/mods/pr/seen.test.mjs
import assert from "node:assert/strict";
import { itemsOf, idsOf, keepIds, unseenOf, addIds, countNews, age } from "./seen.js";

const pr = { viewer: "me", comments: [{ id: "C1", author: "bob", at: "2" }, { id: "C2", author: "me", at: "4" }],
  reviews: [{ id: "V1", author: "bob", state: "APPROVED", body: "", at: "3" }, { id: "V2", author: "bob", state: "COMMENTED", body: "", at: "5" }],
  threads: [{ id: "T1", comments: [{ id: "R1", author: "bob", at: "1" }, { id: "R2", author: "me", at: "6" }, { id: "R3", author: "ann", at: "7" }] }] };
const items = itemsOf(pr), ids = (list) => list.map((item) => item.id);

{ // The items are in the order of the conversation; a review that says nothing has no card, so it is no item.
  assert.deepEqual(ids(items), ["R1", "R2", "R3", "C1", "V1", "C2"]);
  assert.deepEqual(items[0], { id: "R1", kind: "comment", key: "tT1", thread: "T1", mine: false });
  assert.deepEqual(items.filter((item) => item.mine).map((item) => item.id), ["R2", "C2"]);
  assert.equal(itemsOf({ ...pr, viewer: null }).some((item) => item.mine), false);
}
{ // The first open marks everything; later, what is not stored is new, but for the person's own items.
  assert.deepEqual(idsOf(null), null);
  assert.deepEqual(idsOf({ ids: "x" }), null);
  assert.deepEqual(idsOf({ ids: ["a", 1, null] }), ["a"]);
  assert.deepEqual(unseenOf(keepIds(null, items), items), []);
  const kept = keepIds(["R1", "gone", "C1"], items);
  assert.deepEqual(kept, ["R1", "R2", "C1", "C2"], "an id that the read does not have goes");
  assert.deepEqual(ids(unseenOf(kept, items)), ["R3", "V1"]);
  assert.deepEqual(ids(unseenOf([], items)), ["R1", "R3", "C1", "V1"]);
  assert.deepEqual(keepIds([], items), ["R2", "C2"], "an empty list is not the first open");
  assert.deepEqual(addIds(["a"], ["b", "a"]), ["a", "b"]);
}
{ // The texts.
  assert.deepEqual(countNews(unseenOf([], items)), ["3 new comments", "1 new review"]);
  assert.deepEqual(countNews([]), []);
  const minute = 60000;
  assert.deepEqual([0, 59999, minute, 59 * minute, 60 * minute, 1439 * minute, 1440 * minute, -5].map((past) => age(1e9 - past, 1e9)),
    ["Read just now", "Read just now", "Read 1 min ago", "Read 59 min ago", "Read 1 h ago", "Read 23 h ago", "Read 1 d ago", "Read just now"]);
}
console.log("seen: ok");
