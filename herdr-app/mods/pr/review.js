// Where threads and draft comments sit in the diff, what a selection of rows can
// become, and the order of the conversation. Kept free of app imports so it can be
// tested outside Herdr (see review.test.mjs).

import { isLine } from "./diff.js";

const lineKey = (path, side, line) => path + "\n" + side + "\n" + line;

export const itemKey = (item) => item.kind === "thread" ? "t" + item.thread.id : item.kind === "draft" ? "d" + item.draft.id : "r" + item.n;

// The rows of the diff, with one item for each thread and each draft after the line
// it is on. A thread on a line that the diff no longer shows goes below its file
// header. A thread on a file that is not in the diff gets no item.
export function layoutItems(diff, threads, drafts) {
  const anchors = new Map();
  for (const row of diff.rows) {
    if (!isLine(row)) continue;
    const path = diff.files[row.file].path;
    if (row.new !== undefined) anchors.set(lineKey(path, "RIGHT", row.new), row.n);
    if (row.old !== undefined) anchors.set(lineKey(path, "LEFT", row.old), row.n);
  }
  const fileRows = new Map(diff.files.map((file) => [file.path, file.row]));
  const after = new Map();
  const place = (item, path, side, line) => {
    const at = (line == null ? undefined : anchors.get(lineKey(path, side, line))) ?? fileRows.get(path);
    if (at === undefined) return;
    if (!after.has(at)) after.set(at, []);
    after.get(at).push(item);
  };
  for (const thread of threads) place({ kind: "thread", thread }, thread.path, thread.side, thread.line);
  for (const draft of drafts) place({ kind: "draft", draft }, draft.path, draft.side, draft.line);
  const items = [], at = new Map(), fileAt = [], threadAt = [];
  for (const row of diff.rows) {
    if (row.kind === "file") fileAt.push(items.length);
    for (const item of [row, ...(after.get(row.n) ?? [])]) {
      if (item.kind === "thread") threadAt.push(items.length);
      at.set(itemKey(item), items.length);
      items.push(item);
    }
  }
  return { items, at, fileAt, threadAt };
}

// What GitHub needs to put a comment on items[a..b], or why it cannot take one.
export function commentTarget(diff, items, a, b) {
  const picked = items.slice(a, b + 1);
  const lines = picked.filter(isLine);
  if (!lines.length) return { error: "Select a line of the diff." };
  if (lines.some((row) => row.file !== lines[0].file)) return { error: "A comment cannot cross two files." };
  const first = picked.indexOf(lines[0]);
  if (picked.some((item, index) => index > first && item.kind === "hunk")) return { error: "A comment cannot cross two hunks." };
  const position = (row) => row.kind === "del" ? { side: "LEFT", line: row.old } : { side: "RIGHT", line: row.new };
  const start = position(lines[0]), end = position(lines[lines.length - 1]);
  const single = lines.length === 1;
  return { path: diff.files[lines[0].file].path, side: end.side, line: end.line, startSide: single ? null : start.side, startLine: single ? null : start.line };
}

// "L5" or "L5-L9", with "old" for a position on the left side.
export function targetLabel(target) {
  const one = (side, line) => (side === "LEFT" ? "old L" : "L") + line;
  return target.startLine == null ? one(target.side, target.line) : one(target.startSide, target.startLine) + "-" + one(target.side, target.line);
}

// The conversation, oldest first: comments, reviews that say something, and threads.
export function timeline(pr) {
  const entries = [
    ...pr.comments.map((comment) => ({ kind: "comment", key: "c" + comment.id, at: comment.at, comment })),
    ...pr.reviews.filter((review) => review.body || review.state !== "COMMENTED").map((review) => ({ kind: "review", key: "v" + review.id, at: review.at, review })),
    ...pr.threads.filter((thread) => thread.comments.length).map((thread) => ({ kind: "thread", key: "t" + thread.id, at: thread.comments[0].at, thread })),
  ];
  return entries.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
}
