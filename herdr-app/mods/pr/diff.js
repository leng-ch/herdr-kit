// Parses a git unified diff (the output of "gh pr diff") into files and rows.
// Kept free of app imports so it can be tested outside Herdr (see diff.test.mjs).
//
// A row is one of:
//   { n, kind: "file", file }                 the header of files[file]
//   { n, kind: "hunk", file, text }           an "@@ -a,b +c,d @@" line
//   { n, kind: "add",  file, new, text }
//   { n, kind: "del",  file, old, text }
//   { n, kind: "ctx",  file, old, new, text }
//   { n, kind: "note", file, text }           binary file, rename, no newline at end
// n is the index of the row in rows.

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const ESCAPES = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v" };

// Git quotes a path that has special bytes: "a/caf\303\251.txt".
export function unquote(path) {
  if (path.length < 2 || !path.startsWith('"') || !path.endsWith('"')) return path;
  const body = path.slice(1, -1);
  try {
    return decodeURIComponent(body.replace(/\\([0-7]{3}|[\s\S])|[^\\]+/g, (match, escape) => {
      if (escape === undefined) return encodeURIComponent(match);
      if (escape.length === 3) return "%" + parseInt(escape, 8).toString(16).padStart(2, "0");
      return encodeURIComponent(ESCAPES[escape] ?? escape);
    }));
  } catch {
    return body;
  }
}

const strip = (path) => path.replace(/^[ab]\//, "");

// The path from "diff --git a/x b/x". Later lines ("+++ b/x", "rename to x") correct it.
function headerPath(line) {
  const rest = line.slice("diff --git ".length);
  const quoted = /^(?:"(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*")$/.exec(rest);
  if (quoted) return strip(unquote(quoted[1]));
  const half = (rest.length - 5) / 2; // "a/" + path + " b/" + path
  if (Number.isInteger(half) && half > 0 && rest.slice(2, 2 + half) === rest.slice(rest.length - half)) return rest.slice(rest.length - half);
  const split = /^a\/.* b\/(.*)$/.exec(rest);
  return split ? split[1] : rest;
}

export function parseDiff(text, maxRows = 30000) {
  const files = [], rows = [];
  let file = null, oldLeft = 0, newLeft = 0, oldNo = 0, newNo = 0, truncated = false;
  const lines = String(text ?? "").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const push = (row) => { row.n = rows.length; rows.push(row); };
  for (let line of lines) {
    if (rows.length >= maxRows) { truncated = true; break; }
    if (line.endsWith("\r")) line = line.slice(0, -1);
    // Inside a hunk the counts of the header decide what a line is, so a removed
    // line that reads "-- a/x" is not taken for a file header.
    if (oldLeft > 0 || newLeft > 0) {
      const mark = line[0];
      if (mark === "+" && newLeft > 0) { newLeft--; file.add++; push({ kind: "add", file: file.index, new: newNo++, text: line.slice(1) }); continue; }
      if (mark === "-" && oldLeft > 0) { oldLeft--; file.del++; push({ kind: "del", file: file.index, old: oldNo++, text: line.slice(1) }); continue; }
      if (mark === "\\") { push({ kind: "note", file: file.index, text: line.slice(2) }); continue; }
      if ((mark === " " || line === "") && oldLeft > 0 && newLeft > 0) { oldLeft--; newLeft--; push({ kind: "ctx", file: file.index, old: oldNo++, new: newNo++, text: line.slice(1) }); continue; }
      oldLeft = newLeft = 0; // The hunk is shorter than its header says.
    }
    if (line.startsWith("diff --git ")) {
      file = { index: files.length, path: headerPath(line), oldPath: null, status: "M", add: 0, del: 0, binary: false, row: rows.length };
      files.push(file);
      push({ kind: "file", file: file.index });
      continue;
    }
    if (!file) continue;
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldNo = +hunk[1]; oldLeft = hunk[2] === undefined ? 1 : +hunk[2];
      newNo = +hunk[3]; newLeft = hunk[4] === undefined ? 1 : +hunk[4];
      push({ kind: "hunk", file: file.index, text: line });
    } else if (line.startsWith("new file mode")) file.status = "A";
    else if (line.startsWith("deleted file mode")) file.status = "D";
    else if (line.startsWith("rename from ")) { file.status = "R"; file.oldPath = unquote(line.slice(12)); }
    else if (line.startsWith("rename to ")) { file.path = unquote(line.slice(10)); push({ kind: "note", file: file.index, text: "Renamed from " + file.oldPath }); }
    else if (line.startsWith("+++ ") && line !== "+++ /dev/null") file.path = strip(unquote(line.slice(4).replace(/\t.*$/, "")));
    else if (line.startsWith("Binary files ") || line === "GIT binary patch") { file.binary = true; push({ kind: "note", file: file.index, text: "Binary file" }); }
    else if (line[0] === "\\") push({ kind: "note", file: file.index, text: line.slice(2) });
  }
  return { files, rows, truncated };
}

export const isLine = (row) => row.kind === "add" || row.kind === "del" || row.kind === "ctx";
