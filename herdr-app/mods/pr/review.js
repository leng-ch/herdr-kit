// Where threads and draft comments sit in the diff, what a selection of rows can
// become, and the things that can be new. The order on screen is in story.js. Kept free of app imports so it can be
// tested outside Herdr (see review.test.mjs).

import { isLine } from "./diff.js";
import { rowsWith } from "./expand.js";

const lineKey = (path, side, line) => path + "\n" + side + "\n" + line;

const KEYS = {
  thread: (item) => "t" + item.thread.id, comment: (item) => "s" + item.comment.id, earlier: (item) => "e" + item.thread.id, replies: (item) => "p" + item.thread.id, actions: (item) => "a" + item.thread.id, reply: (item) => "w" + item.thread.id,
  draft: (item) => "d" + item.draft.id, bar: (item) => "b" + item.file, more: (item) => "m" + item.file,
};
export const itemKey = (item) => KEYS[item.kind]?.(item) ?? "r" + item.n;

// The rows of the diff, with one item for each thread and each draft directly after its line.
// The place of a thread says where it is:
//   "line"  below its line, as GitHub gives it
//   "file"  below the file header: the comment is about the whole file
//   "away"  below the file header: its line exists, but not in the parts that the diff shows
//   "moved" below the one line that still has the code it was written on
// A thread whose code changed has no line (GitHub calls it outdated). sameCode() looks for its
// code. Without one sure answer it gets no item, because each line could be a wrong one: it is in
// "counts" of its file and in the conversation. A thread on a file that is not in the diff also
// gets no item.
//
// A draft is a comment that GitHub does not have yet, so it must sit on the code it
// was written for: the draft keeps the text of its line. A draft whose line left the
// diff, or now has other text (a push changed the code), is in "unplaced".
//
// grown: the lines between the hunks that the person opened (expand.js), or nothing.
// beside: row number -> the threads of that line. counts: file index -> how many of each.
const SURE = 10; // A shorter line ("}", "return nil") says too little about where it came from.

// The row of the line that a thread was written on, when exactly one line of its file in the
// diff, on the same side, still has that text. The line is the last one of the thread's hunk.
function sameCode(rows, thread) {
  const was = (thread.hunk ?? "").split("\n").slice(1).filter((line) => line && line[0] !== "\\").pop()?.slice(1).replace(/\r$/, "");
  if (!was || was.replace(/\s/g, "").length < SURE) return undefined;
  const found = rows.filter((row) => row[thread.side === "LEFT" ? "old" : "new"] !== undefined && row.text === was);
  return found.length === 1 ? found[0].n : undefined;
}

export function layoutItems(diff, threads, drafts, grown = null) {
  const rows = rowsWith(diff, grown);
  const anchors = new Map(), rowsOf = new Map();
  for (const row of rows) {
    if (!isLine(row)) continue;
    const path = diff.files[row.file].path;
    if (!row.extra) { if (rowsOf.has(row.file)) rowsOf.get(row.file).push(row); else rowsOf.set(row.file, [row]); }
    if (row.new !== undefined) anchors.set(lineKey(path, "RIGHT", row.new), row.n);
    if (row.old !== undefined) anchors.set(lineKey(path, "LEFT", row.old), row.n);
  }
  const files = new Map(diff.files.map((file, index) => [file.path, index]));
  const after = new Map(), beside = new Map(), counts = new Map();
  const put = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };
  const count = (path, name) => {
    const file = files.get(path);
    if (!counts.has(file)) counts.set(file, { open: 0, resolved: 0, outdated: 0, drafts: 0 });
    counts.get(file)[name]++;
  };
  for (const thread of threads) {
    const file = files.get(thread.path);
    if (file === undefined) continue;
    const row = thread.onFile ? undefined : thread.line == null ? sameCode(rowsOf.get(file) ?? [], thread) : anchors.get(lineKey(thread.path, thread.side, thread.line));
    const place = thread.onFile ? "file" : thread.line == null ? (row === undefined ? null : "moved") : row === undefined ? "away" : "line";
    count(thread.path, place ? (thread.resolved ? "resolved" : "open") : "outdated");
    if (!place) continue;
    put(after, row ?? diff.files[file].row, { kind: "thread", thread, place });
    if (row !== undefined) put(beside, row, thread);
  }
  const unplaced = [];
  for (const draft of drafts) {
    const row = anchors.get(lineKey(draft.path, draft.side, draft.line));
    if (diff.rows[row] === undefined || (typeof draft.text === "string" && diff.rows[row].text !== draft.text)) { unplaced.push(draft); continue; }
    put(after, row, { kind: "draft", draft });
    count(draft.path, "drafts");
  }
  const items = [], at = new Map();
  for (const row of rows) for (const item of [row, ...(after.get(row.n) ?? [])]) {
    at.set(itemKey(item), items.length);
    items.push(item);
  }
  return { items, at, beside, counts, unplaced };
}

const LONG = 5; // A thread with more comments than this shows its first one and its last two.

// The rows below the header of a thread that is shown: the main comment, a row that closes and opens
// the replies, the replies, and the reply box or the actions. under: the row is in the block of the
// replies. first: the first one of that block, which has no line above it.
export function cardRows(thread, { all = false, replying = false, closed = false } = {}) {
  const [main, ...replies] = thread.comments.map((comment) => ({ kind: "comment", thread, comment }));
  const rows = main ? [main] : [], shut = closed && replies.length > 0, under = shut ? [] : replies;
  if (replies.length) rows.push({ kind: "replies", thread, closed: shut });
  if (!all && 1 + under.length > LONG) {
    const middle = under.splice(0, under.length - 2);
    under.unshift({ kind: "earlier", thread, count: middle.length });
  }
  const box = replying && !shut;
  if (box) under.push({ kind: "reply", thread });
  rows.push(...under.map((row, index) => ({ ...row, under: true, first: index === 0 })));
  return box ? rows : [...rows, { kind: "actions", thread }];
}

// "3 replies · last reply by bob"
export function repliesText(thread) {
  const count = thread.comments.length - 1;
  return count + (count === 1 ? " reply" : " replies") + " · last reply by " + thread.comments[count].author;
}

// The part of a layout that is on screen: the header of each file that passes isShown, and
// the rows of a file only when isOpen says so. card(thread) gives the rows below the header
// of a thread, or null for a thread that is hidden. An open file with threads gets a "bar"
// below its header, which says how many there are and shows or hides them.
export function visibleLayout(full, diff, isShown, isOpen, card = () => []) {
  const items = [], at = new Map(), fileAt = [], threadAt = [];
  let shown = false, open = false, bar = null;
  const add = (item) => {
    at.set(itemKey(item), items.length);
    items.push(item);
  };
  for (const item of full.items) {
    if (item.kind === "file") {
      const file = diff.files[item.file], counts = full.counts.get(item.file);
      shown = isShown(file);
      open = shown && isOpen(file);
      if (shown) fileAt.push(items.length);
      if (shown) add(item);
      bar = null;
      if (open && counts && counts.open + counts.resolved + counts.outdated) add(bar = { kind: "bar", file: item.file, counts, shown: 0, hidden: 0 });
      continue;
    }
    if (!open) continue;
    if (item.kind !== "thread") { add(item); continue; }
    const rows = card(item.thread);
    if (!rows) { bar.hidden++; continue; }
    bar.shown++;
    threadAt.push(items.length);
    for (const row of [item, ...rows]) add(row);
  }
  return { items, at, fileAt, threadAt, unplaced: full.unplaced };
}

// Where each row of a list starts, and after the last one where the list ends.
export function topsOf(sizes) {
  const tops = new Array(sizes.length + 1);
  let top = 0;
  for (let index = 0; index < sizes.length; index++) { tops[index] = top; top += sizes[index]; }
  tops[sizes.length] = top;
  return tops;
}

// The row at this height. Above the first row and below the last one it is that row.
export function rowAt(tops, y) {
  let low = 0, high = tops.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (tops[middle] <= y) low = middle; else high = middle - 1;
  }
  return low;
}

// What GitHub needs to put a comment on items[a..b], with the text of its last line,
// or why the selection cannot take a comment.
export function commentTarget(diff, items, a, b) {
  const picked = items.slice(a, b + 1);
  const lines = picked.filter(isLine);
  if (!lines.length) return { error: "Select a line of the diff." };
  if (lines.some((row) => row.extra)) return { error: "GitHub takes a comment only on the lines of the diff. You can send these lines to the agent." };
  if (lines.some((row) => row.file !== lines[0].file)) return { error: "A comment cannot cross two files." };
  const first = picked.indexOf(lines[0]);
  if (picked.some((item, index) => index > first && item.kind === "hunk")) return { error: "A comment cannot cross two hunks." };
  const position = (row) => row.kind === "del" ? { side: "LEFT", line: row.old } : { side: "RIGHT", line: row.new };
  const start = position(lines[0]), end = position(lines[lines.length - 1]);
  const single = lines.length === 1;
  return { path: diff.files[lines[0].file].path, side: end.side, line: end.line, startSide: single ? null : start.side, startLine: single ? null : start.line, text: lines[lines.length - 1].text };
}

// "L5" or "L5-L9", with "old" for a position on the left side.
export function targetLabel(target) {
  const one = (side, line) => (side === "LEFT" ? "old L" : "L") + line;
  return target.startLine == null ? one(target.side, target.line) : one(target.startSide, target.startLine) + "-" + one(target.side, target.line);
}

// What people said, oldest first: comments, reviews that say something, and threads.
export function timeline(pr) {
  const entries = [
    ...pr.comments.map((comment) => ({ kind: "comment", key: "c" + comment.id, at: comment.at, comment })),
    ...pr.reviews.filter((review) => review.body || review.state !== "COMMENTED").map((review) => ({ kind: "review", key: "v" + review.id, at: review.at, review })),
    ...pr.threads.filter((thread) => thread.comments.length).map((thread) => ({ kind: "thread", key: "t" + thread.id, at: thread.comments[0].at, thread })),
  ];
  return entries.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
}
