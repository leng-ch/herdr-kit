// Run: node ~/.config/herdr-app/mods/queue/queue.test.mjs
import assert from "node:assert/strict";
import { QUERY, ONE, plain, prKey, tabName, normalize, keep, age, parse, find, failure, createQueue } from "./queue.js";

const node = (number, extra = {}) => ({ number, title: "Fix " + number, url: "https://github.com/acme/ledger/pull/" + number, state: "OPEN", isDraft: false, createdAt: "2026-01-01T10:00:00Z", updatedAt: "2026-01-02T10:00:00Z",
  additions: 3, deletions: 1, changedFiles: 2, reviewDecision: null, author: { login: "ann" }, repository: { nameWithOwner: "acme/ledger" }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] }, ...extra });
const answer = (nodes, extra = {}) => ({ search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes, ...extra } });
const rows = (...nodes) => normalize(answer(nodes)).prs;

{ // A row has what the list shows.
  assert.deepEqual(normalize(answer([node(7, { isDraft: true })])), { total: 1, next: null, prs: [{ host: "github.com", owner: "acme", name: "ledger", number: 7, title: "Fix 7", author: "ann", state: "OPEN", draft: true, createdAt: "2026-01-01T10:00:00Z", additions: 3, deletions: 1, checks: "SUCCESS" }] });
}
{ // An author that is gone, no checks, no commits, and a node that is not a pull request.
  const [a, b, c, ...rest] = rows(node(1, { author: null }), node(2, { commits: { nodes: [{ commit: { statusCheckRollup: null } }] } }), node(3, { commits: { nodes: [] }, title: null }), {}, null);
  assert.deepEqual([a.author, b.checks, c.checks, c.title, rest.length], ["ghost", null, null, "", 0]);
}
{ // The empty list, an answer with no search, and more than one page.
  assert.deepEqual(normalize(answer([])), { prs: [], total: 0, next: null });
  assert.equal(normalize({}), null);
  assert.equal(normalize(null), null);
  const page = normalize(answer([node(1)], { issueCount: 73, pageInfo: { hasNextPage: true, endCursor: "CUR" } }));
  assert.deepEqual([page.total, page.next], [73, "CUR"]);
}
{ // Hostile titles: no control character, no change of direction, no half of an emoji.
  assert.equal(rows(node(1, { title: "a\x1b[201~\r\nrm -rf\x00 \u{202e}txt\u{2028}b\u{200b}" }))[0].title, "a [201~ rm -rf  txt b");
  const emoji = "\u{1F600}";
  assert.equal(plain("x" + emoji.slice(0, 1)), "x");
  assert.equal(tabName({ name: "ledger", number: 7, title: "Fix\nit" }), "ledger#7 Fix it");
  assert.equal(tabName({ name: "ledger", number: 7, title: "x".repeat(100) }).length, 60);
  const cut = tabName({ name: "ledger", number: 7, title: "x".repeat(50) + emoji });
  assert.equal(cut, "ledger#7 " + "x".repeat(50), "a cut in an emoji leaves no half of it");
  assert.equal(tabName({ name: "ledger", number: 7, title: "" }), "ledger#7");
}
{ // keep: a failed read keeps the list with its time, and a page goes below the others.
  const page = (numbers, next = null, total = numbers.length) => ({ ok: true, page: { prs: rows(...numbers.map((number) => node(number))), total, next } });
  const first = keep(null, page([1, 2], "CUR", 3), { started: 10, now: 12, more: false });
  assert.deepEqual([first.prs.length, first.at, first.tried, first.error, first.next], [2, 12, 10, null, "CUR"]);
  const failed = keep(first, { ok: false, reason: "no-network", message: "a\x1bb" }, { started: 20, now: 22, more: false });
  assert.deepEqual([failed.prs.length, failed.at, failed.tried, failed.error], [2, 12, 20, { reason: "no-network", message: "a b" }]);
  const none = keep(null, { ok: false, reason: "auth", message: "" }, { started: 5, now: 6, more: false });
  assert.deepEqual([none.prs, none.at, none.tried], [null, null, 5]);
  const more = keep(failed, page([2, 3], null, 3), { started: 30, now: 32, more: true });
  assert.deepEqual([more.prs.map((pr) => pr.number), more.at, more.tried, more.next, more.error], [[1, 2, 3], 12, 20, null, null], "the next page is not a new read of the list");
  assert.deepEqual(keep(first, page([9]), { started: 40, now: 41, more: false }).prs.map((pr) => pr.number), [9]);
}
{ // An answer with rows and an error: the rows stay, with the message. With no list it is a failure.
  const partial = (data) => createQueue(async () => ({ code: 1, stdout: JSON.stringify({ data, errors: [{ type: "FORBIDDEN", message: "Resource protected by SAML" }] }), stderr: "gh: Resource protected by SAML" })).list();
  const got = await partial(answer([node(1), null]));
  assert.deepEqual([got.ok, got.page.prs.map((pr) => pr.number), got.message], [true, [1], "Resource protected by SAML"]);
  const kept = keep(null, got, { started: 10, now: 12, more: false });
  assert.deepEqual([kept.prs.length, kept.at, kept.error], [1, 12, { reason: "part", message: "Resource protected by SAML" }]);
  for (const data of [null, { search: null }]) assert.deepEqual([(await partial(data)).ok, (await partial(data)).message], [false, "Resource protected by SAML"]);
}
{ // Ages.
  const now = Date.parse("2026-01-10T10:00:00Z");
  assert.deepEqual([now - 5000, "2026-01-10T09:57:00Z", "2026-01-10T07:30:00Z", "2026-01-07T09:00:00Z", now + 9000, "x", null].map((time) => age(time, now)), ["now", "3 min", "2 h", "3 d", "now", "", ""]);
}

const list = [...rows(node(88), node(89, { title: "Payout table", author: { login: "jon" } }), node(5, { repository: { nameWithOwner: "acme/web-app" } }), node(5, { repository: { nameWithOwner: "other/web-app" } }))];
{ // Every form of the text that names a pull request.
  const where = (host, owner, name, number) => ({ where: { host, owner, name, number } });
  const forms = [
    ["https://github.com/acme/ledger/pull/91", where("github.com", "acme", "ledger", 91)],
    ["  https://github.com/acme/ledger/pull/91/files#diff-1 ", where("github.com", "acme", "ledger", 91)],
    ["https://www.github.com/acme/ledger/pull/91?w=1", where("github.com", "acme", "ledger", 91)],
    ["https://git.acme.dev:8443/a/b.c/pull/3", where("git.acme.dev:8443", "a", "b.c", 3)],
    ["github.com/acme/ledger/pull/91", where("github.com", "acme", "ledger", 91)],
    ["git.acme.dev/a/b/pull/3/files", where("git.acme.dev", "a", "b", 3)],
    ["new/repo#12", where("github.com", "new", "repo", 12)],
    ["new/repo 12", where("github.com", "new", "repo", 12)],
    ["new/repo #12", where("github.com", "new", "repo", 12)],
    ["ledger 91", where("github.com", "acme", "ledger", 91)],
    ["LEDGER 91", where("github.com", "acme", "ledger", 91)],
  ];
  for (const [text, expected] of forms) assert.deepEqual(parse(text, list), expected, text);
}
{ // Text that names nothing: a filter, or a reason.
  for (const text of ["", "ledger", "unknown 91", "payout", "91", "#91", "a/b/c 4", "new/repo", "a/b/c/pull/4"]) assert.deepEqual(parse(text, list), {}, text);
  const reasons = [["https://github.com/acme/ledger/issues/4", /not the URL/], ["https://github.com@evil.dev/acme/ledger/pull/4", /not the URL/], ["https://-x/acme/ledger/pull/4", /not the URL/], ["https://github.com/acme/ledger/pull/4x", /not the URL/],
    ["web-app 5", /More than one owner/], ["acme/ledger 0", /not the number/], ["acme/ledger 99999999999", /not the number/]];
  for (const [text, reason] of reasons) { assert.match(parse(text, list).reason, reason, text); assert.deepEqual(find(text, list).rows, []); }
}
{ // The filter, and a name that is in the list.
  const numbers = (text) => find(text, list).rows.map((pr) => pr.number);
  assert.deepEqual([numbers(""), numbers("ledger"), numbers("JON"), numbers("payout table"), numbers("#88"), numbers("ledger 88")], [[88, 89, 5, 5], [88, 89], [89], [89], [88], [88]]);
  assert.deepEqual(find("ledger 8", list), { rows: [], where: { host: "github.com", owner: "acme", name: "ledger", number: 8 }, reason: null }, "8 is not 88");
  assert.match(find("zzz", list).reason, /Nothing in the queue matches/);
  assert.equal(find("", []).reason, null);
  assert.equal(prKey({ host: "GitHub.com", owner: "Acme", name: "Ledger", number: 8 }), "github.com/acme/ledger#8");
}
{ // Why gh failed.
  const reason = (result) => failure({ code: 1, stdout: "", stderr: "", ...result }).reason;
  assert.equal(reason({ code: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login" }), "auth");
  assert.equal(reason({ stderr: "gh: Bad credentials (HTTP 401)" }), "auth");
  assert.equal(reason({ stderr: "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com" }), "no-network");
  assert.equal(reason({ code: -1, stderr: "failed to spawn gh: No such file or directory (os error 2)" }), "no-gh");
  assert.equal(reason({ stdout: JSON.stringify({ errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository with the name 'a/b'." }] }) }), "no-pr");
  assert.deepEqual(failure({ code: 1, stdout: "", stderr: "gh: Odd\x1b[2J (HTTP 500)" }), { ok: false, reason: "error", message: "Odd [2J (HTTP 500)" });
}
{ // The calls, with exact arguments, and no throw.
  const calls = [];
  const run = (result) => createQueue(async (args) => { calls.push(args); if (result instanceof Error) throw result; return { code: 0, stdout: "", stderr: "", ...result }; });
  assert.equal((await run({ stdout: JSON.stringify({ data: answer([node(1)]) }) }).list()).page.prs[0].number, 1);
  await run({ stdout: JSON.stringify({ data: answer([]) }) }).list("@CUR");
  const one = await run({ stdout: JSON.stringify({ data: { repository: { pullRequest: node(9, { state: "MERGED" }) } } }) }).one({ host: "git.acme.dev", owner: "acme", name: "ledger", number: 9 });
  assert.deepEqual([one.ok, one.pr.host, one.pr.state], [true, "git.acme.dev", "MERGED"]);
  assert.deepEqual(calls, [
    ["api", "graphql", "-f", "query=" + QUERY],
    ["api", "graphql", "-f", "query=" + QUERY, "-f", "after=@CUR"],
    ["api", "--hostname", "git.acme.dev", "graphql", "-f", "query=" + ONE, "-f", "owner=acme", "-f", "name=ledger", "-F", "number=9"],
  ]);
  assert.ok(QUERY.includes('"is:pr is:open archived:false review-requested:@me sort:updated-desc"') && QUERY.includes("first:50"));
  const where = { host: "github.com", owner: "a", name: "b", number: 1 };
  assert.equal((await run({ stdout: '{"data":{"repository":{"pullRequest":null}}}' }).one(where)).reason, "no-pr");
  assert.equal((await run({ stdout: "<html>" }).list()).reason, "error");
  assert.equal((await run({ stdout: '{"data":null}' }).list()).reason, "error");
  assert.equal((await run(new Error("the command timed out")).list()).reason, "no-network");
}
console.log("queue: ok");
