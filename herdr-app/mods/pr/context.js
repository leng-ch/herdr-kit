// The text that goes into the input of the agent. Kept free of app imports so it can
// be tested outside Herdr (see context.test.mjs).
//
// Other people write the comments and the code of a pull request, so the text is not
// trusted: an escape sequence in it could end the bracketed paste and type keys of
// its own. sanitize() removes every control and format character but newline and tab,
// and half of a surrogate pair (what a cut in the middle of an emoji leaves).

import { isLine } from "./diff.js";

export const MAX_LENGTH = 20000;

export function sanitize(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n").replace(/[\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, "").replace(/[^\P{Cc}\n\t]/gu, "");
}

function finish(parts) {
  const text = sanitize(parts.join("\n")).trim();
  return (text.length > MAX_LENGTH ? sanitize(text.slice(0, MAX_LENGTH)) + "\n… (cut: the block was longer than " + MAX_LENGTH + " characters)" : text) + "\n";
}

// What the text is about, as a quote: the place in the code, or what somebody said. The agent
// reads the code itself, and knows the pull request from its session, so neither is repeated.
const quoted = (text) => sanitize(text).trim().split("\n").map((line) => ("> " + line).trimEnd()).join("\n");

// "a.go:2-5". old: the lines are only in the old version of the file.
function place(path, first, last = first, old = false) {
  return path + (last == null ? "" : ":" + (first == null || first === last ? "" : first + "-") + last + (old ? " (old version)" : ""));
}

// The places of the selected rows of the diff, one line for each file.
export function linesBlock(diff, rows) {
  return finish([...new Set(rows.map((row) => row.file))].map((file) => {
    const mine = rows.filter((row) => row.file === file && isLine(row));
    const now = mine.filter((row) => row.kind !== "del"), old = !now.length;
    const numbers = old ? mine.map((row) => row.old) : now.map((row) => row.new);
    return quoted(place(diff.files[file].path, numbers[0], numbers.at(-1), old));
  }));
}

const said = (comment) => "@" + comment.author + (comment.pending ? " (pending)" : "") + ": " + comment.body;

export function threadBlock(thread) {
  const where = place(thread.path, thread.startLine, thread.line, thread.side === "LEFT");
  return finish([where + (thread.outdated ? " (outdated)" : ""), ...thread.comments.map(said)].map(quoted));
}

export function commentBlock(comment) {
  return finish([quoted(said(comment))]);
}

export function reviewBlock(review) {
  return finish([quoted("@" + review.author + " (" + review.state.toLowerCase().replace("_", " ") + "): " + review.body)]);
}

export function descriptionBlock(pr) {
  return finish([quoted("Description by @" + pr.author + ":\n" + (pr.body || "(empty)"))]);
}

// A draft is a comment of the person, so its text is not a quote.
export function draftBlock(draft) {
  const first = draft.startSide === draft.side ? draft.startLine : null;
  return finish([quoted(place(draft.path, first, draft.line, draft.side === "LEFT")), draft.body]);
}

// A block with what the person typed about it. The text goes after the block, so the cut of a
// long block never takes it, and the person can write on directly behind it.
export function withMessage(block, message) {
  const text = sanitize(message).trim();
  return text ? block + text + "\n" : block;
}

// Text that the person selected with the pointer in a comment or the description.
export function textBlock(text) {
  return finish([quoted(text)]);
}
