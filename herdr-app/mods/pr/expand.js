// The lines that a diff does not show: between two hunks, before the first one and after the last
// one. A click reads the file once and puts these lines between the rows of the diff. Kept free of
// app imports so it can be tested outside Herdr (see expand.test.mjs).
//
// A gap is { file, from, to, delta }: the lines from..to of the new file, with old = new - delta.
// to is null after the last hunk: the diff does not say where the file ends. Its key is the key of
// the row that stands for it: "r" + n of the hunk below it, or "m" + file for the one at the end.
//
// grown is { gaps, sizes, lines }: sizes has { top, bottom } for a gap, the number of lines that are
// shown at each end of it. lines has the text of each file that was read. No part is changed in place.

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const CONTEXT = 3;             // git ends a hunk with this many lines, or with fewer at the end of the file.
export const STEP = 20;
export const MAX_AT_ONCE = 5000;

export function gapsOf(diff) {
  const gaps = new Map();
  for (const file of diff.files) {
    if (file.status === "A" || file.status === "D" || file.binary) continue;
    const end = diff.files[file.index + 1]?.row ?? diff.rows.length;
    let next = 1, delta = 0, seen = false, context = 0;
    for (let n = file.row + 1; n < end; n++) {
      const row = diff.rows[n], match = row.kind === "hunk" && HUNK.exec(row.text);
      context = row.kind === "ctx" ? context + 1 : 0;
      if (!match) continue;
      const [oldAt, oldCount, newAt, newCount] = [+match[1], +(match[2] ?? 1), +match[3], +(match[4] ?? 1)];
      // A side with no lines names the line before it.
      const oldStart = oldCount ? oldAt : oldAt + 1, start = newCount ? newAt : newAt + 1;
      if (start > next) gaps.set("r" + n, { file: file.index, from: next, to: start - 1, delta: start - oldStart });
      next = start + newCount;
      delta = next - (oldStart + oldCount);
      seen = true;
    }
    const cut = diff.truncated && end === diff.rows.length;
    if (seen && !cut && context >= CONTEXT) gaps.set("m" + file.index, { file: file.index, from: next, to: null, delta });
  }
  return gaps;
}

export const textLines = (text) => {
  const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
};

// Is this the version of the file that the diff was made from?
export function fits(diff, file, lines) {
  for (let n = file.row + 1; n < diff.rows.length && diff.rows[n].file === file.index; n++) {
    const row = diff.rows[n];
    if (row.new !== undefined && lines[row.new - 1] !== row.text) return false;
  }
  return true;
}

// The lines of a gap that are not shown. null: the file was not read, so nobody knows.
export function leftOf(grown, diff, key) {
  const gap = grown?.gaps.get(key);
  if (!gap) return 0;
  const end = gap.to ?? grown.lines.get(diff.files[gap.file].path)?.length, size = grown.sizes.get(key);
  return end === undefined ? null : Math.max(0, end - gap.from + 1 - (size ? size.top + size.bottom : 0));
}

// how: "up" shows the lines above the hunk, "down" the ones below the code before it, "all" the rest.
export function grow(grown, diff, key, how) {
  const left = leftOf(grown, diff, key), size = grown.sizes.get(key) ?? { top: 0, bottom: 0 };
  const more = Math.min(left ?? 0, how === "all" ? MAX_AT_ONCE : STEP);
  return { ...grown, sizes: new Map(grown.sizes).set(key, how === "up" ? { ...size, bottom: size.bottom + more } : { ...size, top: size.top + more }) };
}

// The file shows only its diff again.
export function shrink(grown, diff, path) {
  const sizes = new Map([...grown.sizes].filter(([key]) => diff.files[grown.gaps.get(key).file].path !== path));
  return sizes.size === grown.sizes.size ? grown : { ...grown, sizes };
}

// The rows of the diff with the lines that are shown of each gap, marked "extra". The row of a hunk
// goes when nothing is hidden above it any more: the code reads on.
export function rowsWith(diff, grown) {
  if (!grown?.gaps.size) return diff.rows;
  const rows = [];
  const put = (gap, from, count) => {
    const lines = grown.lines.get(diff.files[gap.file].path);
    for (let line = from; line < from + count; line++) rows.push({ n: "x" + gap.file + ":" + line, kind: "ctx", file: gap.file, old: line - gap.delta, new: line, text: lines[line - 1], extra: true });
  };
  for (const row of diff.rows) {
    const key = "r" + row.n, gap = row.kind === "hunk" && grown.gaps.get(key), size = gap && grown.sizes.get(key);
    if (size) put(gap, gap.from, size.top);
    if (!size || leftOf(grown, diff, key) > 0) rows.push(row);
    if (size) put(gap, gap.to + 1 - size.bottom, size.bottom);
    if (diff.rows[row.n + 1]?.file === row.file) continue;
    const last = "m" + row.file, end = grown.gaps.get(last);
    if (!end) continue;
    put(end, end.from, grown.sizes.get(last)?.top ?? 0);
    if (leftOf(grown, diff, last) !== 0) rows.push({ kind: "more", file: row.file });
  }
  return rows;
}
