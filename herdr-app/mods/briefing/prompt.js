// The text of a brief's next step, safe to paste into a terminal.
// A language model writes the brief from a transcript, so the text is not trusted:
// an escape sequence in it could end the bracketed paste and type keys of its own.

// Controls (C0, DEL, C1), format characters (bidi overrides, zero width) and line separators.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
const MAX_LENGTH = 400;

export function promptText(next) {
  if (typeof next !== "string") return "";
  return next.replace(UNSAFE, " ").replace(/ {2,}/g, " ").trim().slice(0, MAX_LENGTH).replace(/\p{Cs}$/u, ""); // Not half of an emoji at the end.
}
