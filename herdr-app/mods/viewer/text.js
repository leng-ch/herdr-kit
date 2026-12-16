// Text from a repository as it can be shown: file names and code of other people.

// A tab is two spaces, a control character is a dot. A format character (it can turn the
// direction of the text) and half of an emoji (Herdr throws on it) go away.
export const printable = (text) => text.replace(/\t/g, "  ").replace(/\p{Cc}/gu, "·").replace(/[\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, "");

const LEAD = 60, MOST = 240;

// The part of a line around text[at, at + length), in three texts: before, match, after.
export function snippet(text, at, length) {
  const indent = text.length - text.trimStart().length;
  const from = at > MOST / 2 ? at - LEAD : Math.min(indent, at), to = Math.min(text.length, from + MOST);
  const end = Math.min(at + length, to);
  return { before: (from > indent ? "…" : "") + printable(text.slice(from, at)), match: printable(text.slice(at, end)), after: printable(text.slice(end, to)) + (to < text.length ? "…" : "") };
}
