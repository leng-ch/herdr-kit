// Run: node ~/.config/herdr-app/mods/pr/github.test.mjs
import assert from "node:assert/strict";
import { createGithub, normalize, parseUrl, failure, diffKey, prKey } from "./github.js";

// A gh that answers from a list and keeps what it was asked.
function fake(answers) {
  const calls = [];
  const run = async (args, options) => {
    calls.push({ args, options });
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return { code: 0, stdout: "", stderr: "", ...answer };
  };
  return { github: createGithub(run), calls };
}
const field = (call, key) => call.args[call.args.findIndex((arg) => arg.startsWith(key + "=") )]?.slice(key.length + 1);
const data = (value) => ({ stdout: JSON.stringify({ data: value }) });
const where = { host: "github.com", owner: "o", name: "r", number: 7 };
const page = (nodes) => ({ pageInfo: { hasNextPage: false }, nodes });
const raw = (extra = {}) => ({
  viewer: { login: "me" },
  repository: { pullRequest: {
    id: "PR_1", number: 7, title: "T", body: null, url: "https://github.com/o/r/pull/7", state: "OPEN", isDraft: true, author: null, headRefName: "f", baseRefName: "main", headRefOid: "abc",
    reviewDecision: null, additions: 1, deletions: 2, changedFiles: 1, viewerDidAuthor: true, commits: { nodes: [] }, pending: { nodes: [] },
    comments: page([{ id: "C1", author: { login: "bob" }, body: "hi", createdAt: "2026-01-01" }]),
    reviews: page([{ id: "V1", author: { login: "bob" }, state: "PENDING", body: "", submittedAt: null }, { id: "V2", author: null, state: "APPROVED", body: null, submittedAt: "2026-01-02" }]),
    reviewThreads: page([{ id: "T1", isResolved: false, isOutdated: true, path: "a", line: null, diffSide: "LEFT", viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true,
      comments: page([{ id: "RC1", author: { login: "bob" }, body: "x", createdAt: "2026-01-03", state: "PENDING" }]) },
      { id: "T0", isResolved: false, isOutdated: false, path: "a", line: 1, diffSide: "RIGHT", viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true, comments: page([]) }]),
    ...extra,
  } },
});

{ // The shape the view uses.
  const pr = normalize(raw(), where);
  assert.equal(pr.repo, "o/r");
  assert.equal(pr.state, "DRAFT");
  assert.equal(pr.author, "ghost", "a deleted account");
  assert.equal(pr.body, "");
  assert.equal(pr.checks, null);
  assert.equal(pr.pendingReviewId, null);
  assert.deepEqual(pr.reviews, [{ id: "V2", author: "ghost", bot: false, state: "APPROVED", body: "", at: "2026-01-02" }], "a pending review is not in the conversation");
  assert.equal(pr.threads.length, 1, "a thread with no comment is left out");
  assert.deepEqual(pr.threads[0], { id: "T1", path: "a", line: null, startLine: null, wasLine: null, wasStart: null, side: "LEFT", onFile: false, resolvedBy: null, review: null, hunk: "", resolved: false, outdated: true, canResolve: true, canUnresolve: false, canReply: true,
    comments: [{ id: "RC1", author: "bob", bot: false, body: "x", at: "2026-01-03", edited: false, hidden: null, pending: true }] });
  assert.equal(pr.more, false);
  assert.equal(normalize(raw({ comments: { pageInfo: { hasNextPage: true }, nodes: [] } }), where).more, true);
  assert.equal(normalize(raw({ state: "MERGED", isDraft: false, pending: { nodes: [{ id: "V9" }] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } }), where).checks, "FAILURE");
  assert.equal(normalize({ repository: { pullRequest: null } }, where), null);
  assert.equal(normalize(null, where), null);
}
{ // What GitHub says about the thread, its comments, the reviewers and the events.
  const pr = normalize(raw({
    mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED",
    reviewRequests: { nodes: [{ requestedReviewer: { login: "ann" } }, { requestedReviewer: { name: "core" } }, { requestedReviewer: null }] },
    latestOpinionatedReviews: { nodes: [{ author: { login: "ann" }, state: "APPROVED" }, { author: { login: "bob" }, state: "CHANGES_REQUESTED" }] },
    reviewThreads: page([{ id: "T1", path: "a", line: 9, startLine: 7, originalLine: 5, originalStartLine: 3, subjectType: "FILE", isResolved: true, resolvedBy: { login: "ann" },
      comments: page([{ id: "R1", author: { __typename: "Bot", login: "ci" }, body: "x", createdAt: "t", lastEditedAt: "t2", isMinimized: true, minimizedReason: "OFF_TOPIC", diffHunk: "@@\n+x", pullRequestReview: { id: "V2" } }]) }]),
    timelineItems: page([{ __typename: "PullRequestCommit", id: "E1", commit: { abbreviatedOid: "abc", messageHeadline: "Fix", committedDate: "t", author: { name: "Ann", user: null } } },
      { __typename: "HeadRefForcePushedEvent", id: "E2", createdAt: "t", actor: null, beforeCommit: null, afterCommit: { abbreviatedOid: "def" } }, { __typename: "ReviewRequestedEvent", id: "E3", createdAt: "t", actor: { login: "bob" }, requestedReviewer: null }, { __typename: "NewThing", id: "E4" }]),
  }), where);
  assert.deepEqual([pr.mergeable, pr.mergeState], ["MERGEABLE", "BLOCKED"]);
  assert.deepEqual(pr.reviewers, [{ name: "bob", state: "CHANGES_REQUESTED" }, { name: "ann", state: null }, { name: "core", state: null }, { name: "someone", state: null }], "a person who is asked again did not answer yet");
  const [thread] = pr.threads;
  assert.deepEqual([thread.line, thread.startLine, thread.wasLine, thread.wasStart, thread.onFile, thread.resolvedBy, thread.review, thread.hunk], [9, 7, 5, 3, true, "ann", "V2", "@@\n+x"]);
  assert.deepEqual([thread.comments[0].bot, thread.comments[0].edited, thread.comments[0].hidden], [true, true, "off topic"]);
  assert.deepEqual(pr.events.map(({ author, commit, text }) => [author, commit, text]), [["Ann", "abc", "Fix"], ["ghost", null, "force-pushed the branch"], ["bob", null, "asked someone for a review"]], "a type that is not known is left out");
}
{ // Every page is read. A page that fails keeps what came before it, and says that more exists.
  const part = (nodes, endCursor = null) => ({ pageInfo: { hasNextPage: Boolean(endCursor), endCursor }, nodes });
  const say = (id) => ({ id, author: null, body: id, createdAt: "2026-01-01" });
  const first = () => raw({ comments: part([say("C1")], "c1"), reviewThreads: part([{ id: "T1", path: "a", line: 1, comments: part([say("R1")], "r1") }], "t1") });
  const answerTo = (broken) => async (args) => {
    const query = args.find((arg) => arg.startsWith("query=")) ?? "", after = args.find((arg) => arg.startsWith("after="))?.slice(6), give = (value) => ({ code: 0, stderr: "", stdout: JSON.stringify({ data: value }) });
    if (!query) return { code: 0, stdout: "", stderr: "" };
    if (!after) return give(first());
    if (after === broken) return { code: 1, stdout: "", stderr: "gh: boom" };
    if (query.includes("node(id:$thread)")) return give({ node: { comments: part([say(after + "+")]) } });
    const name = query.includes(" comments(first:100,after") ? "comments" : "reviewThreads";
    const pages = { c1: part([say("C2")], "c2"), c2: part([say("C3")]), t1: part([{ id: "T2", path: "a", line: 1, comments: part([say("R9")]) }]) };
    return give({ repository: { pullRequest: { [name]: pages[after] } } });
  };
  const all = (await createGithub(answerTo(null)).load(where)).pr;
  assert.deepEqual([all.comments.map((one) => one.id), all.threads.map((one) => one.comments.length), all.more], [["C1", "C2", "C3"], [2, 1], false]);
  const some = (await createGithub(answerTo("c2")).load(where)).pr;
  assert.deepEqual([some.comments.length, some.threads.length, some.more], [2, 2, true]);
  const endless = async (args) => (args[0] === "pr" ? { code: 0, stdout: "", stderr: "" } : { code: 0, stderr: "", stdout: JSON.stringify({ data: raw({ comments: part([say("C")], "again") }) }) });
  assert.equal((await createGithub(endless).load(where)).pr.comments.length, 11, "the reads end");
}
{ // The person that gh is signed in as, the key of a pull request, and a query of a feature.
  assert.equal(normalize(raw(), where).viewer, "me");
  assert.equal(normalize({ ...raw(), viewer: null }, where).viewer, null);
  assert.equal(prKey({ host: "GitHub.com", owner: "Acme", name: "Ledger", number: 9 }), "github.com/acme/ledger#9");
  assert.equal(prKey(normalize(raw(), where)), "github.com/o/r#7");
  const { github, calls } = fake([data({ a: 1 }), data(raw()), {}]);
  assert.deepEqual(await github.graphql(where, "query{a}", { owner: "@o" }, { number: 7 }, { on: null }), { ok: true, data: { a: 1 } });
  assert.deepEqual(calls[0], { args: ["api", "graphql", "-f", "query=query{a}", "-f", "owner=@o", "-F", "number=7"], options: { on: null } });
  await github.load(where);
  assert.ok(field(calls[1], "query").includes("{viewer{login} repository("));
}
{ // URLs.
  assert.deepEqual(parseUrl("https://github.com/o/r/pull/12"), { host: "github.com", owner: "o", name: "r", number: 12 });
  assert.deepEqual(parseUrl("https://ghe.corp.example/o/r/pull/3/files"), { host: "ghe.corp.example", owner: "o", name: "r", number: 3 });
  assert.equal(parseUrl("https://github.com/o/r/issues/12"), null);
  assert.equal(parseUrl(undefined), null);
}
{ // Why gh failed. The texts are what gh 2.x prints.
  assert.deepEqual(failure({ code: 1, stdout: "", stderr: "failed to run git: fatal: not a git repository (or any of the parent directories): .git\n" }).reason, "no-git");
  assert.deepEqual(failure({ code: 1, stdout: "", stderr: 'no pull requests found for branch "x"\n' }), { ok: false, reason: "no-pr", message: 'no pull requests found for branch "x"' });
  assert.equal(failure({ code: 4, stdout: "", stderr: "To get started with GitHub CLI, please run:  gh auth login\n" }).reason, "auth");
  assert.equal(failure({ code: -1, stdout: "", stderr: 'exec: "gh": executable file not found in $PATH' }).reason, "no-gh");
  assert.deepEqual(failure({ code: 1, stdout: '{"message":"Unprocessable Entity","errors":["Review Can not approve your own pull request"],"status":"422"}', stderr: "gh: Unprocessable Entity (HTTP 422)\n" }), { ok: false, reason: "error", message: "Review Can not approve your own pull request" });
  assert.equal(failure({ code: 1, stdout: '{"data":null,"errors":[{"message":"Could not resolve to a node"}]}', stderr: "gh: Could not resolve to a node\n" }).message, "Could not resolve to a node");
  assert.equal(failure({ code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" }).message, "Not Found (HTTP 404)");
  assert.equal(failure({ code: 3, stdout: "", stderr: "" }).message, "gh ended with code 3");
}
{ // resolve: the folder goes to gh, and the URL gives the pull request.
  const { github, calls } = fake([{ stdout: '{"number":7,"url":"https://github.com/o/r/pull/7"}' }]);
  assert.deepEqual(await github.resolve("/repo", "vps"), { ok: true, where });
  assert.deepEqual(calls[0], { args: ["pr", "view", "--json", "number,url"], options: { cwd: "/repo", on: "vps" } });
  assert.equal((await fake([{ code: 1, stderr: 'no pull requests found for branch "x"' }]).github.resolve("/repo")).reason, "no-pr");
  assert.equal((await fake([new Error("failed to spawn gh")]).github.resolve("/repo")).reason, "no-gh", "a gh that cannot start is an answer, not a throw");
  assert.equal((await fake([{ stdout: "not json" }]).github.resolve("/repo")).ok, false);
}
{ // load: one query and the diff. A refused diff leaves the pull request usable.
  const ok = fake([data(raw()), { stdout: "diff --git a/a b/a\n" }]);
  const loaded = await ok.github.load(where);
  assert.equal(loaded.pr.number, 7);
  assert.equal(loaded.diff, "diff --git a/a b/a\n");
  assert.equal(field(ok.calls[0], "owner"), "o");
  assert.equal(field(ok.calls[0], "number"), "7");
  assert.deepEqual(ok.calls[1].args, ["pr", "diff", "7", "-R", "o/r", "--allow-escape-sequences"], "code with an escape character still has a diff");
  const old = fake([data(raw()), { code: 1, stderr: "unknown flag: --allow-escape-sequences" }, { stdout: "diff --git a/b b/b\n" }]); // A gh from before the flag.
  assert.equal((await old.github.load(where)).diff, "diff --git a/b b/b\n");
  assert.deepEqual(old.calls[2].args, ["pr", "diff", "7", "-R", "o/r"]);
  // The diff is not downloaded again while the head commit and the base are the same.
  const key = diffKey(loaded.pr);
  assert.equal(key, "abc\nmain");
  const same = fake([data(raw())]);
  assert.deepEqual([(await same.github.load(where, {}, { key, diff: "kept" })).diff, same.calls.length], ["kept", 1]);
  const moved = fake([data(raw({ headRefOid: "def" })), { stdout: "new" }]);
  assert.deepEqual([(await moved.github.load(where, {}, { key, diff: "kept" })).diff, moved.calls.length], ["new", 2]);
  assert.equal((await fake([{ code: 1, stderr: "gh: boom" }]).github.load(where, {}, { key, diff: "kept" })).ok, false);
  const refused = await fake([data(raw()), { code: 1, stderr: "could not find pull request diff: HTTP 406: Sorry, the diff exceeded the maximum number of lines (20000)" }]).github.load(where);
  assert.equal(refused.ok, true);
  assert.equal(refused.diff, null);
  assert.ok(refused.diffMessage.includes("exceeded the maximum"));
  assert.equal((await fake([data({ repository: { pullRequest: null } }), {}]).github.load(where)).reason, "no-pr");
  assert.equal((await fake([{ stdout: "<html>" }, {}]).github.load(where)).message, "gh gave an answer that is not JSON.");
  const ghe = fake([data(raw()), {}]);
  await ghe.github.load({ ...where, host: "ghe.corp.example" });
  assert.deepEqual(ghe.calls[0].args.slice(0, 4), ["api", "--hostname", "ghe.corp.example", "graphql"]);
  assert.equal(ghe.calls[1].args[4], "ghe.corp.example/o/r");
}
{ // A body is a raw field: "@file" and "true" stay text.
  const { github, calls } = fake([data({}), data({}), data({}), data({})]);
  const pr = normalize(raw(), where);
  await github.comment(pr, "@/etc/passwd");
  assert.equal(calls[0].args[calls[0].args.indexOf("body=@/etc/passwd") - 1], "-f");
  const nul = fake([data({})]); // gh cannot pass a NUL: no control character goes out but newline and tab.
  await nul.github.comment(pr, "a" + String.fromCharCode(0) + "b" + String.fromCharCode(27) + "[0m\n\tc");
  assert.equal(field(nul.calls[0], "body"), "ab[0m\n\tc");
  await github.reply(pr, pr.threads[0], "true");
  assert.equal(field(calls[1], "thread"), "T1");
  await github.setResolved(pr, pr.threads[0], true);
  await github.setResolved(pr, pr.threads[0], false);
  assert.ok(field(calls[2], "query").includes("resolveReviewThread"));
  assert.ok(field(calls[3], "query").includes("unresolveReviewThread"));
}
{ // submitReview: the three paths, and a failure in the middle.
  const pr = normalize(raw(), where);
  const drafts = [{ id: 1, path: "a", body: "one", side: "RIGHT", line: 5, startSide: null, startLine: null }, { id: 2, path: "b", body: "two", side: "RIGHT", line: 9, startSide: "LEFT", startLine: 7 }];
  const made = data({ addPullRequestReview: { pullRequestReview: { id: "NEW" } } });

  const alone = fake([data({})]); // No drafts, no pending review: one call.
  assert.equal((await alone.github.submitReview(pr, "APPROVE", "", [])).ok, true);
  assert.equal(alone.calls.length, 1);
  assert.equal(field(alone.calls[0], "event"), "APPROVE");
  assert.equal(field(alone.calls[0], "body"), undefined, "an empty body is not sent");

  const fresh = fake([made, data({}), data({}), data({})]); // Drafts: new review, each draft, submit.
  const sent = [];
  assert.equal((await fresh.github.submitReview(pr, "COMMENT", "Sum", drafts, (draft) => sent.push(draft.id))).ok, true);
  assert.deepEqual(sent, [1, 2]);
  assert.equal(fresh.calls.length, 4);
  assert.equal(field(fresh.calls[0], "oid"), "abc");
  assert.equal(field(fresh.calls[0], "event"), undefined, "a review with no event is pending");
  assert.deepEqual([field(fresh.calls[1], "review"), field(fresh.calls[1], "line"), field(fresh.calls[1], "startLine"), field(fresh.calls[1], "startSide")], ["NEW", "5", undefined, undefined]);
  assert.deepEqual([field(fresh.calls[2], "line"), field(fresh.calls[2], "startLine"), field(fresh.calls[2], "startSide")], ["9", "7", "LEFT"]);
  assert.equal(fresh.calls[2].args[fresh.calls[2].args.indexOf("line=9") - 1], "-F", "a line is a number");
  assert.deepEqual([field(fresh.calls[3], "review"), field(fresh.calls[3], "event"), field(fresh.calls[3], "body")], ["NEW", "COMMENT", "Sum"]);

  const pending = fake([data({}), data({})]); // GitHub already has a pending review: it is used.
  assert.equal((await pending.github.submitReview({ ...pr, pendingReviewId: "OLD" }, "COMMENT", "", [drafts[0]])).ok, true);
  assert.equal(field(pending.calls[0], "review"), "OLD");
  assert.ok(field(pending.calls[1], "query").includes("submitPullRequestReview"));

  const broken = fake([made, data({}), { code: 1, stdout: '{"errors":[{"message":"line must be part of the diff"}]}' }]); // The second draft fails.
  const kept = [];
  const result = await broken.github.submitReview(pr, "COMMENT", "", drafts, (draft) => kept.push(draft.id));
  assert.deepEqual(result, { ok: false, reason: "error", message: "line must be part of the diff" });
  assert.deepEqual(kept, [1], "only the draft that GitHub took is reported");
  assert.equal(broken.calls.length, 3, "no submit after a failure");
  assert.equal((await fake([{ code: 1, stderr: "gh: boom" }]).github.submitReview(pr, "COMMENT", "", drafts)).message, "boom");
}
console.log("github: ok");
