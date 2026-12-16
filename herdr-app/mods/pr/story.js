// The whole life of a pull request in one list, oldest first: what people said, the review
// threads below the review that made them, the commits and the events. Kept free of app
// imports so it can be tested outside Herdr (see story.test.mjs).

import { timeline } from "./review.js";

export const FILTERS = { all: "All", open: "Open threads", people: "People only" };

// Each entry is one of:
//   { kind: "comment" | "review" | "thread", key, at, ... }  as timeline() gives it
//   { kind: "reviewed", key, at, review, count }   a review with no text: only its threads follow
//   { kind: "event", key, at, event }
//   { kind: "commits", key, at, commits }          commits with nothing between them
export function story(pr) {
  const said = timeline(pr), threads = new Map(), groups = [];
  const reviews = new Set(pr.reviews.map((review) => review.id));
  for (const entry of said) {
    if (entry.kind === "thread" && reviews.has(entry.thread.review)) threads.set(entry.thread.review, [...(threads.get(entry.thread.review) ?? []), entry]);
    else if (entry.kind !== "review") groups.push([entry]);
  }
  for (const review of pr.reviews) {
    const own = threads.get(review.id) ?? [], entry = said.find((entry) => entry.key === "v" + review.id);
    // A reply in a thread also makes a review on GitHub, with no text and no thread of its own.
    if (entry) groups.push([entry, ...own]);
    else if (own.length) groups.push([{ kind: "reviewed", key: "v" + review.id, at: review.at, review, count: own.length }, ...own]);
  }
  for (const event of pr.events ?? []) groups.push([event.commit ? { kind: "commits", key: "g" + event.id, at: event.at, commits: [event] } : { kind: "event", key: "g" + event.id, at: event.at, event }]);
  groups.sort((x, y) => (x[0].at < y[0].at ? -1 : x[0].at > y[0].at ? 1 : 0));
  const entries = [];
  for (const entry of groups.flat()) {
    const last = entries[entries.length - 1];
    if (entry.kind === "commits" && last?.kind === "commits") last.commits.push(...entry.commits); else entries.push(entry);
  }
  return entries;
}

export function passes(entry, filter) {
  if (filter === "open") return entry.kind === "thread" && !entry.thread.resolved;
  if (filter !== "people") return true;
  if (entry.kind === "thread") return entry.thread.comments.some((comment) => !comment.bot);
  return entry.kind === "comment" || entry.kind === "review" ? !entry[entry.kind].bot : entry.kind === "reviewed" && !entry.review.bot;
}

const MERGE = {
  CLEAN: ["It can be merged.", "ansi2"],
  HAS_HOOKS: ["It can be merged.", "ansi2"],
  UNSTABLE: ["It can be merged, but a check fails or still runs.", "blocked"],
  BLOCKED: ["It cannot be merged yet: a review, a check or a rule is missing.", "blocked"],
  BEHIND: ["It cannot be merged yet: the branch is behind its base.", "blocked"],
  DIRTY: ["It has conflicts with its base.", "ansi1"],
  DRAFT: ["It is a draft.", "muted"],
};

// Can it be merged: [text, colour], or null when that is not a question any more.
export function mergeText(pr) {
  if (pr.state !== "OPEN" && pr.state !== "DRAFT") return null;
  if (pr.mergeable === "CONFLICTING") return MERGE.DIRTY;
  return MERGE[pr.mergeState] ?? ["GitHub did not say yet if it can be merged.", "dim"];
}

// How a thread names its place: "Line 12", "Lines 10–12", "The whole file".
export function placeText(thread) {
  if (thread.onFile) return "The whole file";
  const end = thread.line ?? thread.wasLine, start = thread.line == null ? thread.wasStart : thread.startLine;
  if (end == null) return "An older version of the file";
  const lines = start != null && start < end ? "Lines " + start + "–" + end : "Line " + end;
  return (thread.side === "LEFT" ? "Old " + lines[0].toLowerCase() + lines.slice(1) : lines) + (thread.line == null ? " of an older version" : "");
}
