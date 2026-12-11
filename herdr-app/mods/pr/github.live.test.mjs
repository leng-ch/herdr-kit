// The same calls against GitHub itself. It WRITES to the pull request, so use a
// scratch repository:
//   PR_LIVE_DIR=/path/to/checkout node ~/.config/herdr-app/mods/pr/github.live.test.mjs
// The checkout must be on a branch with an open pull request that you opened.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createGithub } from "./github.js";
import { parseDiff, isLine } from "./diff.js";
import { layoutItems, commentTarget } from "./review.js";

const dir = process.env.PR_LIVE_DIR;
if (!dir) { console.log("github.live: skipped (set PR_LIVE_DIR)"); process.exit(0); }

const run = (args, options) => new Promise((resolve, reject) => {
  execFile("gh", args, { cwd: options.cwd, maxBuffer: 16 << 20 }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error); else resolve({ code: error ? error.code : 0, stdout, stderr });
  });
});
const github = createGithub(run);
const stamp = new Date().toISOString();
const load = async (where) => { const loaded = await github.load(where); assert.equal(loaded.ok, true, loaded.message); return loaded; };

const found = await github.resolve(dir);
assert.equal(found.ok, true, found.message);
let { pr, diff } = await load(found.where);
assert.equal(pr.mine, true, "the test needs a pull request that you opened");
assert.equal(typeof diff, "string");
const parsed = parseDiff(diff);
assert.equal(parsed.files.length, pr.changedFiles);
assert.equal(parsed.files.reduce((sum, file) => sum + file.add, 0), pr.additions);
assert.equal(parsed.files.reduce((sum, file) => sum + file.del, 0), pr.deletions);

// A comment on the pull request.
assert.equal((await github.comment(pr, "live test comment " + stamp)).ok, true);

// A review with two drafts, one on a line and one on a range, from a selection of the diff.
const { items } = layoutItems(parsed, [], []);
const lines = items.filter(isLine);
const single = commentTarget(parsed, items, items.indexOf(lines[0]), items.indexOf(lines[0]));
const range = commentTarget(parsed, items, items.indexOf(lines[0]), items.indexOf(lines[1]));
assert.equal(single.error, undefined);
assert.equal(range.error, undefined);
const sent = [];
const review = await github.submitReview(pr, "COMMENT", "live test review " + stamp, [{ id: 1, ...single, body: "single " + stamp }, { id: 2, ...range, body: "range " + stamp }], (draft) => sent.push(draft.id));
assert.equal(review.ok, true, review.message);
assert.deepEqual(sent, [1, 2]);

({ pr } = await load(found.where));
assert.ok(pr.comments.some((comment) => comment.body === "live test comment " + stamp));
assert.ok(pr.reviews.some((entry) => entry.body === "live test review " + stamp && entry.state === "COMMENTED"));
const one = pr.threads.find((thread) => thread.comments[0].body === "single " + stamp);
const two = pr.threads.find((thread) => thread.comments[0].body === "range " + stamp);
assert.deepEqual([one.path, one.line, one.side], [single.path, single.line, single.side]);
assert.deepEqual([two.path, two.line], [range.path, range.line]);
assert.equal(pr.pendingReviewId, null);
assert.equal(layoutItems(parsed, pr.threads, []).threadAt.length >= 2, true, "the new threads have a place in the diff");

// A reply, then resolve and unresolve.
assert.equal((await github.reply(pr, one, "reply " + stamp)).ok, true);
assert.equal((await github.setResolved(pr, one, true)).ok, true);
({ pr } = await load(found.where));
const again = pr.threads.find((thread) => thread.id === one.id);
assert.equal(again.resolved, true);
assert.equal(again.comments.at(-1).body, "reply " + stamp);
assert.equal(again.comments.at(-1).pending, false, "the reply is public at once");
assert.equal((await github.setResolved(pr, again, false)).ok, true);

// GitHub already has a pending review (made here with a failed draft): the next submit uses it.
const half = await github.submitReview(pr, "COMMENT", "", [{ id: 3, path: "no/such/file", side: "RIGHT", line: 1, startSide: null, startLine: null, body: "never" }]);
assert.equal(half.ok, false);
assert.equal(typeof half.review, "string", "the pending review stays for the next try");
({ pr } = await load(found.where));
assert.equal(pr.pendingReviewId, half.review);
const second = await github.submitReview(pr, "COMMENT", "second review " + stamp, [{ id: 4, ...single, body: "after pending " + stamp }]);
assert.equal(second.ok, true, second.message);
({ pr } = await load(found.where));
assert.equal(pr.pendingReviewId, null);
assert.ok(pr.threads.some((thread) => thread.comments[0].body === "after pending " + stamp && !thread.comments[0].pending));

// What GitHub refuses comes back as a message.
const approve = await github.submitReview(pr, "APPROVE", "", []);
assert.equal(approve.ok, false);
assert.match(approve.message, /approve your own pull request/i);
assert.equal((await github.load({ ...found.where, number: 999999 })).ok, false);
assert.equal((await github.resolve("/")).reason, "no-git");
console.log("github.live: ok");
