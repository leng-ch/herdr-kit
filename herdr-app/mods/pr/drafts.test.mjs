// Run: node ~/.config/herdr-app/mods/pr/drafts.test.mjs
import assert from "node:assert/strict";
import { cleanDrafts, createDrafts, isReady, storageKey } from "./drafts.js";

const draft = (extra = {}) => ({ id: "a", path: "a.txt", side: "RIGHT", line: 5, startSide: null, startLine: null, text: "x", body: "Why?", ...extra });
function stores(local = {}, common = {}) {
  const storage = new Map(Object.entries(local)), copy = (value) => JSON.parse(JSON.stringify(value ?? null));
  return { storage, common, drafts: createDrafts({
    shared: (key) => copy(common[key]), setShared: (key, value) => { common[key] = copy(value); },
    storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); }, removeItem: (key) => { storage.delete(key); } },
  }) };
}

{ // Only an accepted finding and a comment of the person are ready. A state that is not known is not.
  assert.deepEqual([undefined, null, "accepted", "proposed", "Accepted", "", false].map((state) => isReady({ state })), [true, true, true, false, false, false, false]);
}
{ // What is not whole is dropped.
  for (const wrong of [null, 1, { path: 1 }, { path: "" }, { body: null }, { line: 0 }, { line: -1 }, { line: 1.5 }, { line: "5" }, { side: undefined }, { side: "right" },
    { startLine: 2 }, { startSide: "RIGHT" }, { startSide: "RIGHT", startLine: 5 }, { startSide: "RIGHT", startLine: 6 }, { startSide: "UP", startLine: 2 }, { startSide: "RIGHT", startLine: "2" }]) {
    assert.deepEqual(cleanDrafts([wrong && typeof wrong === "object" ? draft(wrong) : wrong]), [], JSON.stringify(wrong));
  }
  for (const value of [null, undefined, "x", {}, 3]) assert.deepEqual(cleanDrafts(value), []);
  const whole = [draft(), draft({ id: "b", startSide: "RIGHT", startLine: 4 }), draft({ id: "c", startSide: "LEFT", startLine: 9 }), draft({ id: "d", from: "agent", state: "proposed", severity: "high", title: "T", warn: ["w"] })];
  assert.deepEqual(cleanDrafts(whole), whole, "a whole draft keeps every field");
}
{ // Each kept draft has its own id, and the same list gives the same ids each time.
  const list = [draft({ id: undefined }), draft({ id: undefined, body: "Other" }), draft({ id: 7, line: 6 }), draft({ id: "" , line: 7 }), draft(), draft({ body: "The same id, other text" }), draft()];
  const clean = cleanDrafts(list), ids = clean.map((one) => one.id);
  assert.equal(clean.length, 6, "the same id with the same content is one draft");
  assert.equal(new Set(ids).size, 6);
  assert.ok(ids.every((id) => typeof id === "string" && id));
  assert.deepEqual(cleanDrafts(list).map((one) => one.id), ids);
}
{ // change reads first, cleans, and an empty list removes the key.
  const { drafts, common } = stores();
  drafts.change("pr.drafts:k", (list) => [...list, draft()]);
  common["pr.drafts:k"].push(draft({ id: "other pane" }));
  assert.deepEqual(drafts.change("pr.drafts:k", (list) => [...list, draft({ id: "b" }), { path: "bad" }]).map((one) => one.id), ["a", "other pane", "b"]);
  assert.throws(() => drafts.change("pr.drafts:k", () => undefined), /no list/);
  assert.equal(drafts.read("pr.drafts:k").length, 3, "a change that fails writes nothing");
  assert.deepEqual(drafts.change("pr.drafts:k", () => []), []);
  assert.equal(common["pr.drafts:k"], null);
}
{ // A local view stays in the localStorage.
  const { drafts, common, storage } = stores(), key = storageKey({ host: "local", repo: "/repo", number: 0 });
  drafts.change(key, () => [draft()]);
  assert.deepEqual([key, JSON.parse(storage.get(key)).length, Object.keys(common).length], ["drafts:local//repo#0", 1, 0]);
  drafts.change(key, () => []);
  assert.equal(storage.has(key), false);
}
{ // The old drafts of each pane go to the shared list by their id, then the old key goes.
  const old = "drafts:github.com/O/r#7", key = "pr.drafts:github.com/o/r#7", common = { [key]: [draft({ body: "Edited" })] };
  const one = stores({ [old]: JSON.stringify([draft(), draft({ id: undefined, line: 8 }), { path: 1 }]) }, common);
  one.drafts.move(old, key);
  assert.deepEqual(common[key].map((each) => [each.line, each.body]), [[5, "Edited"], [8, "Why?"]], "the shared draft wins");
  assert.equal(one.storage.has(old), false);
  const two = stores({ [old]: JSON.stringify([draft({ id: "two", line: 9 })]) }, common); // Other props: another localStorage.
  two.drafts.move(old, key); two.drafts.move(old, key);
  assert.deepEqual(common[key].map((each) => each.line), [5, 8, 9]);
  const broken = stores({ [old]: "{broken" }, {});
  broken.drafts.move(old, key);
  assert.deepEqual([broken.storage.size, broken.common], [0, {}]);
}
{ // The shared list is written before the old key goes.
  const old = "drafts:github.com/o/r#7", kept = new Map([[old, JSON.stringify([draft()])]]);
  const drafts = createDrafts({ shared: () => null, setShared: () => { throw new Error("full"); }, storage: { getItem: (key) => kept.get(key) ?? null, removeItem: (key) => kept.delete(key) } });
  assert.throws(() => drafts.move(old, "pr.drafts:k"), /full/);
  assert.equal(kept.size, 1);
}
console.log("drafts: ok");
