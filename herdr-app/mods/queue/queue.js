// The pull requests that wait for the review of the person: the calls to GitHub, the answer
// as the view uses it, and what the text in the box means. Free of app imports, so it can be
// tested outside Herdr (see queue.test.mjs).

const FIELDS = "number title url state isDraft createdAt updatedAt additions deletions changedFiles reviewDecision author{login} repository{nameWithOwner} commits(last:1){nodes{commit{statusCheckRollup{state}}}}";
export const QUERY = 'query($after:String){search(query:"is:pr is:open archived:false review-requested:@me sort:updated-desc",type:ISSUE,first:50,after:$after){issueCount pageInfo{hasNextPage endCursor} nodes{... on PullRequest{' + FIELDS + "}}} rateLimit{cost remaining resetAt}}";
export const ONE = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){" + FIELDS + "}}}";

const MAX_NAME = 60;
const MAX_NUMBER = 2147483647; // GraphQL takes no larger Int.

// Other people write the titles. A control character, a mark that turns the direction of the
// text, and half of an emoji do not go on screen.
export const plain = (text) => String(text ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[\p{Cf}\p{Cs}]/gu, "").trim();

export const prKey = (where) => (where.host + "/" + where.owner + "/" + where.name).toLowerCase() + "#" + where.number;
export const tabName = (pr) => plain(pr.name + "#" + pr.number + " " + pr.title).slice(0, MAX_NAME).replace(/\p{Cs}$/u, "").trim();

// One pull request as a row, or null for a node that is not one.
function row(raw, host) {
  const [owner, name] = String(raw?.repository?.nameWithOwner ?? "").split("/");
  if (!owner || !name || !Number.isInteger(raw.number)) return null;
  return {
    host, owner, name,
    number: raw.number,
    title: plain(raw.title),
    author: plain(raw.author?.login ?? "ghost"),
    state: raw.state ?? "OPEN",
    draft: Boolean(raw.isDraft),
    createdAt: raw.createdAt ?? null,
    additions: raw.additions ?? 0,
    deletions: raw.deletions ?? 0,
    checks: raw.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
  };
}

// The answer to QUERY: { prs, total, next }. next is the cursor of the next page, or null.
export function normalize(data, host = "github.com") {
  const search = data?.search;
  if (!search) return null;
  const prs = (search.nodes ?? []).map((node) => row(node, host)).filter(Boolean);
  return { prs, total: search.issueCount ?? prs.length, next: search.pageInfo?.hasNextPage ? search.pageInfo.endCursor : null };
}

// What the mod keeps after a read: { prs, total, next, at, tried, stale, error }. at is the
// time of the list, tried is when the last read of the first page started, stale is the
// queue.stale that this read answers. A failed read keeps the list. With more, the answer is
// the next page: its rows go below the others.
export function keep(last, answer, { started, now, more, stale = null }) {
  const old = last ?? { prs: null, total: 0, next: null, at: null, tried: null, stale: null };
  const asked = more ? { tried: old.tried, stale: old.stale } : { tried: started, stale };
  if (!answer.ok) return { ...old, ...asked, error: { reason: answer.reason, message: plain(answer.message) } };
  const { prs, total, next } = answer.page, error = answer.message ? { reason: "part", message: plain(answer.message) } : null;
  if (!more) return { prs, total, next, at: now, ...asked, error };
  const have = new Set((old.prs ?? []).map(prKey));
  return { prs: [...(old.prs ?? []), ...prs.filter((pr) => !have.has(prKey(pr)))], total, next, at: old.at, ...asked, error };
}

// "now", "5 min", "2 h", "3 d": how long ago. time is an ISO text or milliseconds.
export function age(time, now) {
  const past = (now - new Date(time ?? NaN).getTime()) / 1000;
  if (Number.isNaN(past)) return "";
  return past < 60 ? "now" : past < 3600 ? Math.floor(past / 60) + " min" : past < 86400 ? Math.floor(past / 3600) + " h" : Math.floor(past / 86400) + " d";
}

const HOW = "Write owner/name number, or paste the URL of a pull request.";
// With no https:// the first part must have a dot, as a host has.
const PR_URL = /^(?:https?:\/\/|(?=[^/]*\.))([a-z0-9][a-z0-9.-]*(?::\d+)?)\/([\w-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const FULL = /^([\w-]+)\/([\w.-]+)(?:\s*#\s*|\s+)(\d+)$/;
const SHORT = /^([\w.-]+)(?:\s*#\s*|\s+)(\d+)$/;

// What the text in the box asks for: { where } for one pull request, { reason } when it names
// one that cannot be known, {} for a filter. prs is the list: a name with no owner is one of it.
export function parse(text, prs) {
  const input = text.trim();
  const at = (host, owner, name, number) => (+number >= 1 && +number <= MAX_NUMBER ? { where: { host, owner, name, number: +number } } : { reason: number + " is not the number of a pull request." });
  const url = PR_URL.exec(input);
  if (url) return at(url[1].toLowerCase().replace(/^www\.github\.com$/, "github.com"), url[2], url[3], url[4]);
  if (/^https?:/i.test(input)) return { reason: "This is not the URL of a pull request. It looks like https://github.com/owner/name/pull/12." };
  const full = FULL.exec(input);
  if (full) return at("github.com", full[1], full[2], full[3]);
  const short = SHORT.exec(input);
  if (!short) return {};
  const repos = new Map(prs.filter((pr) => pr.name.toLowerCase() === short[1].toLowerCase()).map((pr) => [(pr.host + "/" + pr.owner).toLowerCase(), pr]));
  if (repos.size === 1) { const [pr] = repos.values(); return at(pr.host, pr.owner, pr.name, short[2]); }
  return repos.size ? { reason: "More than one owner in the queue has a repository " + short[1] + ". " + HOW } : {};
}

// The rows for the text, and what it means: { rows, where, reason }. A text that names one
// pull request shows only that one, so Enter never opens another.
export function find(text, prs) {
  const { where = null, reason = null } = parse(text, prs);
  if (where) return { rows: prs.filter((pr) => prKey(pr) === prKey(where)), where, reason: null };
  if (reason) return { rows: [], where: null, reason };
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = prs.filter((pr) => { const all = (pr.owner + "/" + pr.name + " #" + pr.number + " " + pr.title + " @" + pr.author).toLowerCase(); return words.every((word) => all.includes(word)); });
  return { rows, where: null, reason: rows.length || !words.length ? null : "Nothing in the queue matches. " + HOW };
}

const REASONS = [
  ["auth", /gh auth login|authentication|HTTP 401|bad credentials/i],
  ["no-network", /error connecting to|internet connection|no such host|dial tcp|timed? ?out|network is|connection (refused|reset)/i],
  ["no-pr", /could not resolve to a/i],
  ["no-gh", /executable file not found|no such file or directory|command not found|not installed|failed to spawn|cannot find/i],
];

// Why gh failed, as one line. A copy of failure() of mods/pr/github.js with more reasons: a
// mod cannot import the code of another one.
export function failure(result) {
  let message = "";
  try {
    const body = JSON.parse(result.stdout);
    const first = body.errors?.[0];
    message = typeof first === "string" ? first : first?.message ?? body.message ?? "";
  } catch {}
  if (!message) message = (result.stderr || result.stdout || "").trim().split("\n")[0].replace(/^gh: /, "");
  if (!message) message = "gh ended with code " + result.code;
  const reason = result.code === 4 ? "auth" : REASONS.find(([, pattern]) => pattern.test(result.stderr + "\n" + message))?.[0] ?? "error";
  return { ok: false, reason, message: plain(message) };
}

// run(args) runs gh and resolves { code, stdout, stderr }. A call here never throws.
export function createQueue(run) {
  async function graphql(host, query, fields) {
    let result;
    try {
      result = await run(["api", ...(host === "github.com" ? [] : ["--hostname", host]), "graphql", "-f", "query=" + query, ...fields]);
    } catch (error) {
      result = { code: -1, stdout: "", stderr: String(error?.message ?? error) };
    }
    let data;
    try { data = JSON.parse(result.stdout).data; } catch { if (result.code === 0) return { ok: false, reason: "error", message: "gh gave an answer that is not JSON." }; }
    return result.code === 0 ? { ok: true, data } : { ...failure(result), data };
  }

  return {
    async list(after) {
      const answer = await graphql("github.com", QUERY, after ? ["-f", "after=" + after] : []);
      // GitHub can give the list and an error, for example for one organization.
      const page = normalize(answer.data);
      if (page) return { ok: true, page, message: answer.ok ? null : answer.message };
      return !answer.ok ? answer : { ok: false, reason: "error", message: "GitHub gave no list." };
    },

    async one(where) {
      const answer = await graphql(where.host, ONE, ["-f", "owner=" + where.owner, "-f", "name=" + where.name, "-F", "number=" + where.number]);
      if (!answer.ok) return answer;
      const pr = row(answer.data?.repository?.pullRequest, where.host);
      return pr ? { ok: true, pr } : { ok: false, reason: "no-pr", message: "" };
    },
  };
}
