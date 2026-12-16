// What the viewer asks "git grep", and what it reads from the answer.

export const MAX_HITS = 300;
export const PER_FILE = 50;

// Herdr stops a script that runs for about 500 ms, so there is a limit before each loop.
const MAX_RECORDS = 10000; // The records of one answer that are read.
const FAR = 1000; // A place in a line after it is in generated code.

const NAME = /[\p{L}_$][\p{L}\p{N}_$]*/gu;
const PATHS = { go: ["*.go"], ts: ["*.ts", "*.tsx"] };

export const languageOf = (path) => (/\.go$/.test(path) ? "go" : /\.tsx?$/.test(path) ? "ts" : null);
export const isTest = (path) => /_test\.go$|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\//.test(path);

// The name in the selection, or the name that the cursor is in or beside. Null for none.
export function nameAt(text, start, end) {
  const next = text.indexOf("\n", start);
  const from = Math.max(text.lastIndexOf("\n", start - 1) + 1, start - FAR), line = text.slice(from, Math.min(next < 0 ? text.length : next, start + FAR));
  for (const match of line.matchAll(NAME)) {
    const a = from + match.index, b = a + match[0].length;
    if (end > start ? b > start && a < end : a <= start && start <= b) return match[0];
  }
  return null;
}

// The arguments of "git grep" after its options: the pattern, then the files.
export const textArgs = (text) => ["-F", "-e", text, "--"];
export const referenceArgs = (name, language) => ["-w", "-F", "-e", name, "--", ...PATHS[language]];

export function definitionArgs(name, language) {
  const n = name.replace(/\$/g, "\\$"), space = "[[:space:]]", word = "[A-Za-z_][A-Za-z0-9_]*";
  const pattern = language === "go" ? [
    "^func (\\([^)]*\\) )?" + n + "[[(]",
    "^type " + n + "[[ ]",
    "^" + space + "*(var|const) " + n + " ",
    "^" + space + "+" + n + space + "+[A-Za-z*[]", // A struct field, or a name in a group.
    "^\t" + n + " += ", // A name in a group with a value. In a function it can be an assignment.
    "^\t" + n + space + "*(/[/*].*)?$", // A constant in an iota group with no value.
    // A method of an interface. A call has no result after it, and no types in it.
    "^" + space + "+" + n + "\\([^{]*\\) +[[A-Za-z*(][^{]*$",
    "^" + space + "+" + n + "\\(" + word + "(, " + word + ")* [[A-Za-z*.][^{]*\\)$",
  ].join("|") : "^" + space + "*" + ["export", "default", "declare", "abstract", "async"].map((before) => "(" + before + space + "+)?").join("")
    + "((class|interface|type|enum|const" + space + "+enum|function|const|let|var)" + space + "+|function" + space + "*\\*" + space + "*)" + n + "([^A-Za-z0-9_$]|$)";
  return ["-E", "-e", pattern, "--", ...PATHS[language]];
}

// git counts bytes, a string counts UTF-16 units. byte starts at 0.
export function byteToIndex(text, byte) {
  let index = 0;
  while (byte > 0 && index < text.length) {
    const code = text.codePointAt(index);
    byte -= code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    index += code < 0x10000 ? 1 : 2;
  }
  return index;
}

// The records "path NUL line NUL column NUL text NEWLINE" of "git grep -n -z --column". A
// path can hold a newline. prefix is what git puts before a path of a commit ("<oid>:").
// A last record with no newline is one that the limit of the output cut: it goes away.
// byte is the place of the match in the line, from 0.
export function parseGrep(output, prefix = "") {
  const hits = [];
  let at = 0;
  while (at < output.length) {
    if (hits.length === MAX_RECORDS) return { hits, cut: true };
    const a = output.indexOf("\0", at), b = output.indexOf("\0", a + 1), c = output.indexOf("\0", b + 1), end = output.indexOf("\n", c + 1);
    if (a < 0 || b < 0 || c < 0 || end < 0) return { hits, cut: true };
    const path = output.slice(at, a), text = output.slice(c + 1, end);
    hits.push({ path: path.startsWith(prefix) ? path.slice(prefix.length) : path, line: +output.slice(a + 1, b), byte: +output.slice(b + 1, c) - 1, text });
    at = end + 1;
  }
  return { hits, cut: false };
}

// Where a hit of a search for a text or a name starts in its line. Far in a long line the
// first place of the text is enough: a count of its bytes takes too long.
export const placeOf = ({ text, byte }, what) => (byte > FAR ? Math.max(0, text.indexOf(what)) : byteToIndex(text, byte));

// The hits that are shown, in groups by file: the files of the folder of "beside" first.
export function groupHits({ hits, cut }, beside = null) {
  const folder = beside === null ? null : beside.slice(0, beside.lastIndexOf("/") + 1);
  const near = [], others = [], shown = [];
  let group = null, full = false, left = MAX_HITS;
  for (const hit of hits) { // git gives the hits of one file together.
    if (group?.path !== hit.path) {
      group = { path: hit.path, hits: [] };
      (folder !== null && hit.path.startsWith(folder) && !hit.path.includes("/", folder.length) ? near : others).push(group);
    }
    if (group.hits.push(hit) >= PER_FILE) full = true;
  }
  for (const group of [...near, ...others]) {
    if (left <= 0) break;
    shown.push({ path: group.path, hits: group.hits.slice(0, left) });
    left -= group.hits.length;
  }
  return { groups: shown, count: Math.min(hits.length, MAX_HITS), more: cut || hits.length > MAX_HITS || full };
}

// The place of a name in the line of its definition, where git gives the start of the line.
export function nameIn(text, name) {
  for (const match of text.slice(0, FAR).matchAll(NAME)) if (match[0] === name) return match.index;
  return 0;
}
