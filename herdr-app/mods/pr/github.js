// Every call to GitHub, through the gh CLI. createGithub(run) takes the function that
// runs gh, so the same code works in Herdr (exec) and in a test (see github.test.mjs
// and github.live.test.mjs). run(args, { cwd, on }) resolves { code, stdout, stderr }.
//
// A call never throws: it resolves { ok: true, ... } or { ok: false, message }.

const FIELDS = "id number title body url state isDraft author{login} headRefName baseRefName headRefOid reviewDecision additions deletions changedFiles viewerDidAuthor mergeable mergeStateStatus";
const WHO = "author{__typename login}", SAID = "id " + WHO + " body createdAt lastEditedAt isMinimized minimizedReason";
const THREAD_COMMENT = SAID + " state diffHunk pullRequestReview{id}";
const REVIEWER = "requestedReviewer{__typename ... on User{login} ... on Team{name} ... on Bot{login} ... on Mannequin{login}}";
// The events of the pull request: type -> [its name in itemTypes, its fields besides the time and the actor].
const EVENT_TYPES = {
  HeadRefForcePushedEvent: "beforeCommit{abbreviatedOid} afterCommit{abbreviatedOid}", ReviewRequestedEvent: REVIEWER, ReviewRequestRemovedEvent: REVIEWER,
  ReadyForReviewEvent: "", ConvertToDraftEvent: "", ReviewDismissedEvent: "dismissalMessage", MergedEvent: "mergeRefName commit{abbreviatedOid}", ClosedEvent: "", ReopenedEvent: "",
  BaseRefChangedEvent: "previousRefName currentRefName", RenamedTitleEvent: "previousTitle currentTitle", LabeledEvent: "label{name}", UnlabeledEvent: "label{name}",
  AssignedEvent: "assignee{... on User{login} ... on Bot{login}}", AutoMergeEnabledEvent: "", AutoMergeDisabledEvent: "", AddedToMergeQueueEvent: "", RemovedFromMergeQueueEvent: "",
};
const constant = (type) => type.replace(/\B(?=[A-Z])/g, "_").toUpperCase();

// The lists of a pull request. Each comes in pages of 100: the first pages in one call, the
// other ones only for a list that has them.
const LISTS = {
  comments: ["", SAID],
  reviews: ["", "id " + WHO + " state body submittedAt"],
  reviewThreads: ["", "id isResolved isOutdated path line startLine originalLine originalStartLine diffSide startDiffSide subjectType resolvedBy{login} viewerCanResolve viewerCanUnresolve viewerCanReply"
    + " comments(first:50){pageInfo{hasNextPage endCursor} nodes{" + THREAD_COMMENT + "}}"],
  timelineItems: [",itemTypes:[PULL_REQUEST_COMMIT," + Object.keys(EVENT_TYPES).map(constant).join(",") + "]", "__typename ... on Node{id} ... on PullRequestCommit{commit{abbreviatedOid messageHeadline committedDate author{name user{login}}}}"
    + Object.entries(EVENT_TYPES).map(([type, fields]) => " ... on " + type + "{createdAt actor{login} " + fields + "}").join("")],
};
const list = (name, after = "") => " " + name + "(first:100" + after + LISTS[name][0] + "){pageInfo{hasNextPage endCursor} nodes{" + LISTS[name][1] + "}}";
const MAX_MORE = 10; // The pages of one list after the first one.

const QUERY = "query($owner:String!,$name:String!,$number:Int!){viewer{login} repository(owner:$owner,name:$name){pullRequest(number:$number){" + FIELDS
  + " commits(last:1){nodes{commit{statusCheckRollup{state}}}}"
  + " pending:reviews(states:[PENDING],first:1){nodes{id}}"
  + " reviewRequests(first:50){nodes{" + REVIEWER + "}} latestOpinionatedReviews(first:50){nodes{author{login} state}}"
  + Object.keys(LISTS).map((name) => list(name)).join("") + "}}}";
const pageQuery = (name) => "query($owner:String!,$name:String!,$number:Int!,$after:String!){repository(owner:$owner,name:$name){pullRequest(number:$number){" + list(name, ",after:$after") + "}}}";
const REPLIES_QUERY = "query($thread:ID!,$after:String!){node(id:$thread){... on PullRequestReviewThread{comments(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{" + THREAD_COMMENT + "}}}}}";

const MUTATIONS = {
  comment: "mutation($subject:ID!,$body:String!){addComment(input:{subjectId:$subject,body:$body}){clientMutationId}}",
  reply: "mutation($thread:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread,body:$body}){comment{id}}}",
  resolve: "mutation($thread:ID!){resolveReviewThread(input:{threadId:$thread}){thread{id}}}",
  unresolve: "mutation($thread:ID!){unresolveReviewThread(input:{threadId:$thread}){thread{id}}}",
  addReview: "mutation($pr:ID!,$oid:GitObjectID,$event:PullRequestReviewEvent,$body:String){addPullRequestReview(input:{pullRequestId:$pr,commitOID:$oid,event:$event,body:$body}){pullRequestReview{id}}}",
  addThread: "mutation($review:ID!,$path:String!,$body:String!,$line:Int!,$side:DiffSide!,$startLine:Int,$startSide:DiffSide){addPullRequestReviewThread(input:{pullRequestReviewId:$review,path:$path,body:$body,line:$line,side:$side,startLine:$startLine,startSide:$startSide}){thread{id}}}",
  submit: "mutation($review:ID!,$event:PullRequestReviewEvent!,$body:String){submitPullRequestReview(input:{pullRequestReviewId:$review,event:$event,body:$body}){pullRequestReview{id}}}",
};

const login = (author) => author?.login ?? "ghost";
const said = (comment) => ({ id: comment.id, author: login(comment.author), bot: comment.author?.__typename === "Bot", body: comment.body ?? "", at: comment.createdAt,
  edited: Boolean(comment.lastEditedAt), hidden: comment.isMinimized ? (comment.minimizedReason ?? "hidden").toLowerCase().replace("_", " ") : null });
const reviewer = (who) => who?.login ?? who?.name ?? "someone";

// One event of the pull request, in words. A commit is { commit: sha, text, at, author }.
function event(node) {
  if (node.__typename === "PullRequestCommit") {
    const { commit } = node;
    return { id: node.id, at: commit.committedDate, author: commit.author?.user?.login ?? commit.author?.name ?? "ghost", commit: commit.abbreviatedOid, text: commit.messageHeadline };
  }
  const text = {
    HeadRefForcePushedEvent: () => "force-pushed the branch" + (node.beforeCommit && node.afterCommit ? " from " + node.beforeCommit.abbreviatedOid + " to " + node.afterCommit.abbreviatedOid : ""),
    ReviewRequestedEvent: () => "asked " + reviewer(node.requestedReviewer) + " for a review",
    ReviewRequestRemovedEvent: () => "removed the review request for " + reviewer(node.requestedReviewer),
    ReadyForReviewEvent: () => "marked this as ready for review",
    ConvertToDraftEvent: () => "made this a draft",
    ReviewDismissedEvent: () => "dismissed a review" + (node.dismissalMessage ? ": " + node.dismissalMessage : ""),
    MergedEvent: () => "merged this into " + node.mergeRefName + (node.commit ? " as " + node.commit.abbreviatedOid : ""),
    ClosedEvent: () => "closed this",
    ReopenedEvent: () => "opened this again",
    BaseRefChangedEvent: () => "changed the base from " + node.previousRefName + " to " + node.currentRefName,
    RenamedTitleEvent: () => "changed the title from “" + node.previousTitle + "” to “" + node.currentTitle + "”",
    LabeledEvent: () => "added the label " + node.label?.name,
    UnlabeledEvent: () => "removed the label " + node.label?.name,
    AssignedEvent: () => "assigned " + (node.assignee?.login ?? "someone"),
    AutoMergeEnabledEvent: () => "turned on auto-merge",
    AutoMergeDisabledEvent: () => "turned off auto-merge",
    AddedToMergeQueueEvent: () => "added this to the merge queue",
    RemovedFromMergeQueueEvent: () => "removed this from the merge queue",
  }[node.__typename];
  return text ? { id: node.id, at: node.createdAt, author: login(node.actor), commit: null, text: text() } : null;
}

// Who must review and what each person said last: { name, state }, state null for a request with no answer.
function reviewers(raw) {
  const asked = (raw.reviewRequests?.nodes ?? []).map((node) => reviewer(node.requestedReviewer));
  const told = (raw.latestOpinionatedReviews?.nodes ?? []).map((node) => ({ name: login(node.author), state: node.state }));
  return [...told.filter((one) => !asked.includes(one.name)), ...asked.map((name) => ({ name, state: null }))];
}

// A body as GitHub can take it: gh cannot pass a NUL, and no comment needs a control character.
const clean = (body) => String(body ?? "").replace(/[^\P{Cc}\n\t]/gu, "");

// The name of a pull request in the shared storage. GitHub does not look at the case of a name.
export const prKey = (where) => (where.host + "/" + where.owner + "/" + where.name).toLowerCase() + "#" + where.number;

// What the diff of a pull request depends on. While it is the same, the diff is the same.
export const diffKey = (pr) => pr.headOid + "\n" + pr.base;

// The pull request as the view uses it, from the answer to QUERY.
export function normalize(data, where) {
  const raw = data?.repository?.pullRequest;
  if (!raw) return null;
  // GitHub can give a thread with no comment (its only comment is in a review that was deleted).
  const threads = raw.reviewThreads.nodes.filter((thread) => thread.comments.nodes.length).map((thread) => ({
    id: thread.id,
    path: thread.path,
    // null: the code of the thread changed, or the thread is about the whole file.
    line: thread.line ?? null,
    startLine: thread.startLine ?? null,
    wasLine: thread.originalLine ?? null,
    wasStart: thread.originalStartLine ?? null,
    side: thread.diffSide ?? "RIGHT",
    onFile: thread.subjectType === "FILE",
    resolvedBy: thread.resolvedBy?.login ?? null,
    review: thread.comments.nodes[0].pullRequestReview?.id ?? null,
    hunk: thread.comments.nodes[0].diffHunk ?? "",
    resolved: thread.isResolved,
    outdated: thread.isOutdated,
    canResolve: thread.viewerCanResolve,
    canUnresolve: thread.viewerCanUnresolve,
    canReply: thread.viewerCanReply,
    comments: thread.comments.nodes.map((comment) => ({ ...said(comment), pending: comment.state === "PENDING" })),
  }));
  return {
    ...where,
    repo: where.owner + "/" + where.name,
    id: raw.id,
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    url: raw.url,
    state: raw.isDraft && raw.state === "OPEN" ? "DRAFT" : raw.state,
    author: login(raw.author),
    head: raw.headRefName,
    base: raw.baseRefName,
    headOid: raw.headRefOid,
    decision: raw.reviewDecision ?? null,
    checks: raw.commits.nodes[0]?.commit?.statusCheckRollup?.state ?? null,
    additions: raw.additions,
    deletions: raw.deletions,
    changedFiles: raw.changedFiles,
    mine: raw.viewerDidAuthor,
    viewer: data.viewer?.login ?? null,
    pendingReviewId: raw.pending.nodes[0]?.id ?? null,
    mergeable: raw.mergeable ?? null,
    mergeState: raw.mergeStateStatus ?? null,
    reviewers: reviewers(raw),
    comments: raw.comments.nodes.map(said),
    reviews: raw.reviews.nodes.filter((review) => review.state !== "PENDING").map((review) => ({ id: review.id, author: login(review.author), bot: review.author?.__typename === "Bot", state: review.state, body: review.body ?? "", at: review.submittedAt ?? "" })),
    threads,
    events: (raw.timelineItems?.nodes ?? []).map(event).filter(Boolean),
    // A page did not come, or there are too many of them: the view says that more exists.
    more: Object.keys(LISTS).some((name) => raw[name]?.pageInfo.hasNextPage) || raw.reviewThreads.nodes.some((thread) => thread.comments.pageInfo.hasNextPage),
  };
}

// "https://github.com/owner/name/pull/12" -> { host, owner, name, number }
export function parseUrl(url) {
  const match = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url ?? "");
  return match ? { host: match[1], owner: match[2], name: match[3], number: +match[4] } : null;
}

const REASONS = [
  ["auth", /gh auth login|authentication|HTTP 401|bad credentials/i],
  ["no-git", /not a git repository/i],
  ["no-pr", /no pull requests found|no open pull requests/i],
  ["no-remote", /no git remotes|none of the git remotes/i],
  ["no-gh", /executable file not found|no such file or directory|command not found|not installed|failed to spawn|cannot find/i],
];

// Why gh failed, as one line a person can act on.
export function failure(result) {
  let message = "";
  try {
    const body = JSON.parse(result.stdout);
    const first = body.errors?.[0];
    message = typeof first === "string" ? first : first?.message ?? body.message ?? "";
  } catch {}
  if (!message) message = (result.stderr || result.stdout || "").trim().split("\n")[0].replace(/^gh: /, "");
  if (!message) message = "gh ended with code " + result.code;
  const text = result.stderr + "\n" + message;
  const reason = result.code === 4 ? "auth" : REASONS.find(([, pattern]) => pattern.test(text))?.[0] ?? "error";
  return { ok: false, reason, message };
}

export function createGithub(run) {
  const gh = async (args, options = {}) => {
    try {
      return await run(args, options);
    } catch (error) {
      return { code: -1, stdout: "", stderr: String(error?.message ?? error) };
    }
  };
  const host = (where) => (where.host === "github.com" ? [] : ["--hostname", where.host]);

  // strings go as raw fields: a value like "true" or "@file" stays a string.
  async function graphql(where, query, strings = {}, numbers = {}, options) {
    const args = ["api", ...host(where), "graphql", "-f", "query=" + query];
    for (const [key, value] of Object.entries(strings)) if (value != null) args.push("-f", key + "=" + value);
    for (const [key, value] of Object.entries(numbers)) if (value != null) args.push("-F", key + "=" + value);
    const result = await gh(args, options);
    if (result.code !== 0) return failure(result);
    try {
      return { ok: true, data: JSON.parse(result.stdout).data };
    } catch {
      return { ok: false, reason: "error", message: "gh gave an answer that is not JSON." };
    }
  }

  // gh refuses a diff that has an escape character in its code unless it is told to
  // allow them. Nothing here prints the diff to a terminal. An older gh does not know
  // the flag: then the call goes again with no flag.
  async function diff(where, options) {
    const args = ["pr", "diff", String(where.number), "-R", (where.host === "github.com" ? "" : where.host + "/") + where.owner + "/" + where.name];
    const result = await gh([...args, "--allow-escape-sequences"], options);
    return result.code !== 0 && /unknown flag/i.test(result.stderr) ? gh(args, options) : result;
  }

  // Reads the pages after the first one into page, until the last one. read(after) asks for the
  // next page. A page that fails leaves hasNextPage true: what came before it stays usable.
  async function drain(page, read) {
    for (let count = 0; count < MAX_MORE && page.pageInfo.hasNextPage && page.pageInfo.endCursor; count++) {
      const next = await read(page.pageInfo.endCursor);
      if (!next) return;
      page.nodes.push(...next.nodes);
      page.pageInfo = next.pageInfo;
    }
  }

  async function readAll(raw, where, options) {
    await Promise.all(Object.keys(LISTS).filter((name) => raw[name]).map((name) => drain(raw[name], async (after) => {
      const answer = await graphql(where, pageQuery(name), { owner: where.owner, name: where.name, after }, { number: where.number }, options);
      return answer.ok ? answer.data?.repository?.pullRequest?.[name] : null;
    })));
    await Promise.all(raw.reviewThreads.nodes.map((thread) => drain(thread.comments, async (after) => {
      const answer = await graphql(where, REPLIES_QUERY, { thread: thread.id, after }, {}, options);
      return answer.ok ? answer.data?.node?.comments : null;
    })));
  }

  // The text of one file, as it is in the last commit of the pull request. gh refuses an escape
  // character here too (see diff).
  async function file(pr, path, options) {
    const args = ["api", ...host(pr), "-H", "Accept: application/vnd.github.raw", "repos/" + pr.owner + "/" + pr.name + "/contents/" + path.split("/").map(encodeURIComponent).join("/") + "?ref=" + pr.headOid];
    let result = await gh([...args, "--allow-escape-sequences"], options);
    if (result.code !== 0 && /unknown flag/i.test(result.stderr)) result = await gh(args, options);
    return result.code === 0 ? { ok: true, text: result.stdout } : failure(result);
  }

  return {
    graphql,
    file,

    // The pull request of the branch that is checked out in cwd.
    async resolve(cwd, on) {
      const result = await gh(["pr", "view", "--json", "number,url"], { cwd, on });
      if (result.code !== 0) return failure(result);
      let where = null;
      try { where = parseUrl(JSON.parse(result.stdout).url); } catch {}
      return where ? { ok: true, where } : { ok: false, reason: "error", message: "gh gave no pull request URL." };
    },

    // The pull request and its diff. A diff that GitHub refuses (too large) leaves
    // the rest usable: diff is null and diffMessage says why. known is { key, diff }
    // from the last load: when the key (see diffKey) is the same, the diff is not
    // downloaded again.
    async load(where, options, known) {
      const query = graphql(where, QUERY, { owner: where.owner, name: where.name }, { number: where.number }, options);
      const first = known ? null : diff(where, options);
      const [answer, fresh] = await Promise.all([query, first]);
      if (!answer.ok) return answer;
      const raw = answer.data?.repository?.pullRequest;
      if (raw) await readAll(raw, where, options);
      const pr = normalize(answer.data, where);
      if (!pr) return { ok: false, reason: "no-pr", message: "GitHub has no pull request " + where.owner + "/" + where.name + "#" + where.number + "." };
      if (known && known.key === diffKey(pr)) return { ok: true, pr, diff: known.diff, diffMessage: null };
      const result = fresh ?? await diff(where, options);
      return { ok: true, pr, diff: result.code === 0 ? result.stdout : null, diffMessage: result.code === 0 ? null : failure(result).message };
    },

    comment: (pr, body) => graphql(pr, MUTATIONS.comment, { subject: pr.id, body: clean(body) }),
    reply: (pr, thread, body) => graphql(pr, MUTATIONS.reply, { thread: thread.id, body: clean(body) }),
    setResolved: (pr, thread, resolved) => graphql(pr, resolved ? MUTATIONS.resolve : MUTATIONS.unresolve, { thread: thread.id }),

    // Submits a review with the draft comments. The steps are: get a pending review
    // (the one GitHub already has, or a new one), add each draft, submit. sent(draft)
    // is called after GitHub took a draft, so a second try after a failure sends only
    // the remaining drafts. A failure can leave a pending review on GitHub: the next
    // load reports it (pendingReviewId), and the next submit uses it.
    async submitReview(pr, event, body, drafts, sent = () => {}) {
      let review = pr.pendingReviewId;
      body = clean(body);
      if (!review && !drafts.length) return graphql(pr, MUTATIONS.addReview, { pr: pr.id, event, body: body || null });
      if (!review) {
        const made = await graphql(pr, MUTATIONS.addReview, { pr: pr.id, oid: pr.headOid });
        if (!made.ok) return made;
        review = made.data.addPullRequestReview.pullRequestReview.id;
      }
      for (const draft of drafts) {
        const added = await graphql(pr, MUTATIONS.addThread, { review, path: draft.path, body: clean(draft.body), side: draft.side, startSide: draft.startSide }, { line: draft.line, startLine: draft.startLine });
        if (!added.ok) return added;
        sent(draft);
      }
      return graphql(pr, MUTATIONS.submit, { review, event, body: body || null });
    },
  };
}
