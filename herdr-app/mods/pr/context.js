// The text that goes into the input of the agent. Kept free of app imports so it can
// be tested outside Herdr (see context.test.mjs).
//
// Other people write the comments and the code of a pull request, so the text is not
// trusted: an escape sequence in it could end the bracketed paste and type keys of
// its own. sanitize() removes every control and format character but newline and tab,
// and half of a surrogate pair (what a cut in the middle of an emoji leaves).

import { isLine } from "./diff.js";
import { targetLabel } from "./review.js";

export const MAX_LENGTH = 20000;

export function sanitize(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n").replace(/[\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, "").replace(/[^\P{Cc}\n\t]/gu, "");
}

function finish(parts) {
  const text = sanitize(parts.join("\n")).trim();
  return (text.length > MAX_LENGTH ? sanitize(text.slice(0, MAX_LENGTH)) + "\n… (cut: the block was longer than " + MAX_LENGTH + " characters)" : text) + "\n";
}

const head = (pr) => pr.local ? "Local changes in " + pr.repo + " (" + pr.head + " → " + pr.base + ")" : "PR " + pr.repo + "#" + pr.number + ' "' + pr.title + '" (' + pr.head + " → " + pr.base + ")";

function fenced(language, text) {
  let fence = "~~~";
  while (text.includes(fence)) fence += "~";
  return fence + language + "\n" + text + "\n" + fence;
}

const MARK = { add: "+", del: "-", ctx: " " };

// The selected rows of the diff, one section for each file.
export function linesBlock(pr, diff, rows) {
  const parts = [head(pr)];
  for (const file of new Set(rows.map((row) => row.file))) {
    const mine = rows.filter((row) => row.file === file && (isLine(row) || row.kind === "hunk"));
    if (!mine.length) { parts.push("File: " + diff.files[file].path); continue; }
    const numbers = mine.filter(isLine).map((row) => row.new ?? row.old);
    const onlyOld = mine.filter(isLine).every((row) => row.kind === "del");
    const range = numbers.length ? (onlyOld ? " old lines " : " lines ") + numbers[0] + "-" + numbers[numbers.length - 1] : "";
    parts.push("File: " + diff.files[file].path + range, fenced("diff", mine.map((row) => (MARK[row.kind] ?? "") + row.text).join("\n")));
  }
  return finish(parts);
}

const said = (comment) => "@" + comment.author + (comment.pending ? " (pending)" : "") + ":\n" + comment.body;

export function threadBlock(pr, thread) {
  const where = thread.path + (thread.line == null ? "" : ":" + thread.line);
  const state = thread.resolved ? "resolved" : thread.outdated ? "outdated" : "open";
  return finish([head(pr), "Review thread on " + where + " (" + state + "):", ...thread.comments.map(said)]);
}

export function commentBlock(pr, comment) {
  return finish([head(pr), "Comment by " + said(comment)]);
}

export function reviewBlock(pr, review) {
  return finish([head(pr), "Review (" + review.state.toLowerCase().replace("_", " ") + ") by @" + review.author + ":\n" + review.body]);
}

export function descriptionBlock(pr) {
  return finish([head(pr), "Description by @" + pr.author + ":\n" + (pr.body || "(empty)")]);
}

export function draftBlock(pr, draft) {
  return finish([head(pr), "My draft comment on " + draft.path + " " + targetLabel(draft) + ":\n" + draft.body]);
}

// Text that the person selected with the pointer in a comment or the description.
export function textBlock(pr, text) {
  return finish([head(pr), "Selected text:", fenced("", text)]);
}
