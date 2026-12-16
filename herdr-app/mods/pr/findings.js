// Reads the findings file of a review agent. The agent read text that other people wrote,
// so the file is not trusted: each value is checked, and a finding becomes a draft only on a
// line that the diff has. Kept free of app imports so it can be tested outside Herdr (see
// findings.test.mjs).

import { isLine } from "./diff.js";
import { sanitize } from "./context.js";

export const MAX_BYTES = 256 * 1024;
export const MAX_FINDINGS = 200;
export const MAX_TITLE = 120;
export const MAX_BODY = 4000;
export const SEVERITIES = ["high", "medium", "low", "info"];
const MAX_PATH_BYTES = 4096;
const MAX_LINE = 10000000;
const MAX_ON_A_LINE = 5;

const KEYS = {
  file: ["version", "pr", "findings"],
  pr: ["repo", "number", "headOid"],
  finding: ["path", "side", "line", "startLine", "severity", "title", "body"],
};

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const unknownKey = (object, known) => Object.keys(object).find((key) => !known.includes(key));
const missingKey = (object, known) => known.find((key) => !Object.hasOwn(object, key));
const sameName = (x, y) => typeof x === "string" && x.toLowerCase() === y.toLowerCase();
const isLineNumber = (value) => Number.isSafeInteger(value) && value >= 1 && value <= MAX_LINE;
const oneLine = (text) => sanitize(sanitize(text.slice(0, 1000)).replace(/\s+/g, " ").slice(0, 80));

// The script engine of Herdr is slow in a loop over characters, and it stops a run of about
// 500 ms. So the work on the full text is in regular expressions that take linear time.
const isLonger = (text, limit) => text.length > limit && (text.length > 2 * limit || [...text].length > limit);

// The size in UTF-8: 2 bytes from U+0080, 3 from U+0800, and 2 for each half of a pair.
function bytes(text) {
  const wide = text.replace(/[\x00-\x7f]+/g, "");
  return text.length + wide.length + wide.replace(/[\x80-\u{7ff}\u{10000}-\u{10ffff}]+/gu, "").length;
}

// text is in lower case. Plain searches come first: they are much faster than a pattern.
const hasOne = (text, parts) => parts.some((part) => text.includes(part));
const WARNINGS = [
  ["It has an @name: GitHub can notify that person.", (text) => text.includes("@") && /(^|[^a-z0-9])@[a-z0-9]/.test(text)],
  ["It has a suggestion block: the author can commit it with one click.", (text) => text.includes("suggestion") && /(`{3}|~{3})[ \t]*suggestion/.test(text)],
  ["It has an image.", (text) => hasOne(text, ["![", "<img"])],
  ["It has a link.", (text) => hasOne(text, ["http://", "https://", "www.", "](", "][", "]:"])],
  ["It has a character code: it can hide an @name, a link or a suggestion.", (text) => text.includes("&") && /&(#\d|#x[0-9a-f]|[a-z][a-z0-9]*;)/.test(text)],
  ["It has HTML.", (text) => text.includes("<") && /<[a-z/!?]/.test(text)],
];

// What a person must know about a text before it can go to GitHub: a body, or a title.
export function warnings(text) {
  const lower = text.toLowerCase();
  return WARNINGS.filter(([, isIn]) => isIn(lower)).map(([warning]) => warning);
}

// The same content gives the same id, so a second read of the file finds the same findings.
function contentId(finding) {
  const text = JSON.stringify([finding.path, finding.side, finding.line, finding.startLine, finding.severity, finding.title, finding.body]);
  let hash = 7;
  // Each step stays below 2^53, so it is exact.
  for (let index = 0; index < text.length; index++) hash = (hash * 131 + text.charCodeAt(index)) % 35184372088777;
  return "f" + hash.toString(36);
}

function pathProblem(path) {
  if (typeof path !== "string" || !path) return "The path is not a text.";
  if (bytes(path) > MAX_PATH_BYTES) return "The path is too long.";
  if (sanitize(path) !== path || /[\n\t]/.test(path)) return "The path has a control or format character.";
  if (path.includes("\\") || /^[/-]/.test(path)) return "The path is not a path in the repository.";
  if (path.split("/").some((part) => part === "." || part === "..")) return "The path has a . or .. part.";
  return null;
}

// The checked finding, or { problem }.
function readFinding(raw) {
  if (!isObject(raw)) return { problem: "It is not an object." };
  const missing = missingKey(raw, KEYS.finding);
  if (missing) return { problem: "It has no " + missing + "." };
  const { path, side, line, startLine, severity } = raw;
  const wrongPath = pathProblem(path);
  if (wrongPath) return { problem: wrongPath };
  if (side !== "LEFT" && side !== "RIGHT") return { problem: "The side is not LEFT or RIGHT." };
  if (!isLineNumber(line)) return { problem: "The line is not a line number." };
  if (startLine !== null && !(isLineNumber(startLine) && startLine < line)) return { problem: "The startLine is not null or a line number before the line." };
  if (!SEVERITIES.includes(severity)) return { problem: "The severity is not high, medium, low or info." };
  if (typeof raw.title !== "string" || typeof raw.body !== "string") return { problem: "The title or the body is not a text." };
  const title = sanitize(raw.title), body = sanitize(raw.body);
  if (!title.trim() || title.includes("\n") || isLonger(title, MAX_TITLE)) return { problem: "The title is empty, has more than one line, or is longer than " + MAX_TITLE + " characters." };
  if (!body.trim() || isLonger(body, MAX_BODY)) return { problem: "The body is empty or longer than " + MAX_BODY + " characters." };
  return { finding: { path, side, line, startLine, severity, title, body } };
}

// The lines of the findings that GitHub takes a comment on, each with its hunk: a range must
// stay in one. A diff can have 30,000 rows, so the others are left out.
function anchorsOf(diff, findings) {
  const anchors = new Map(), paths = new Set(), lines = new Set();
  for (const raw of findings) if (raw) { paths.add(raw.path); lines.add(raw.line).add(raw.startLine); }
  let hunk = 0;
  for (const row of diff?.rows ?? []) {
    if (row.kind === "hunk") hunk++;
    if (!isLine(row) || !(lines.has(row.new) || lines.has(row.old))) continue;
    const path = diff.files[row.file].path;
    if (!paths.has(path)) continue;
    if (row.new !== undefined) anchors.set(path + "\nRIGHT\n" + row.new, { hunk, text: row.text });
    if (row.old !== undefined) anchors.set(path + "\nLEFT\n" + row.old, { hunk, text: row.text });
  }
  return anchors;
}

const bad = (reason) => ({ ok: false, code: "bad", reason });

// text is the file, pr the pull request on the screen, diff its parsed diff (or null).
// drafts are on a line of the diff, outside has the findings that are not, rejected says why
// for each finding that is not correct ({ index, title, reason }), and cut counts the findings
// over the limit. "partial" means: the agent did not finish the file, so read it again later.
export function parseFindings(text, pr, diff) {
  text = String(text ?? "");
  if (text.length > MAX_BYTES || (text.length > MAX_BYTES / 3 && bytes(text) > MAX_BYTES)) return bad("The findings file is larger than 256 KiB.");
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, code: "partial", reason: "The findings file is not complete JSON." };
  }
  if (!isObject(data)) return bad("The findings file is not an object.");
  // JSON.parse makes "__proto__" a key like any other, so this finds it too.
  const extra = unknownKey(data, KEYS.file);
  if (extra !== undefined) return bad("The findings file has an unknown key: " + oneLine(extra) + ".");
  const missing = missingKey(data, KEYS.file);
  if (missing) return bad("The findings file has no " + missing + ".");
  if (data.version !== 1) return bad("The version of the findings file is not 1.");
  if (!isObject(data.pr)) return bad("The pr of the findings file is not an object.");
  const extraPr = unknownKey(data.pr, KEYS.pr);
  if (extraPr !== undefined) return bad("The pr of the findings file has an unknown key: " + oneLine(extraPr) + ".");
  const missingPr = missingKey(data.pr, KEYS.pr);
  if (missingPr) return bad("The pr of the findings file has no " + missingPr + ".");
  if (!sameName(data.pr.repo, pr.repo) || data.pr.number !== pr.number) return bad("The findings are for a different pull request.");
  if (typeof data.pr.headOid !== "string" || !/^[0-9a-f]{40,64}$/.test(data.pr.headOid)) return bad("The headOid of the findings file is not a commit.");
  if (!Array.isArray(data.findings)) return bad("The findings are not a list.");
  for (const raw of data.findings) {
    const key = isObject(raw) ? unknownKey(raw, KEYS.finding) : undefined;
    if (key !== undefined) return bad("A finding has an unknown key: " + oneLine(key) + ".");
  }
  if (data.pr.headOid !== pr.headOid) return { ok: false, code: "stale", reason: "The findings are for commit " + data.pr.headOid.slice(0, 7) + ", and the pull request is at " + String(pr.headOid).slice(0, 7) + "." };

  const findings = data.findings.slice(0, MAX_FINDINGS);
  const anchors = anchorsOf(diff, findings), drafts = [], outside = [], rejected = [], seen = new Set(), onLine = new Map();
  findings.forEach((raw, index) => {
    const reject = (reason) => rejected.push({ index, title: typeof raw?.title === "string" ? oneLine(raw.title) : "", reason });
    const { problem, finding } = readFinding(raw);
    if (problem) return reject(problem);
    const { path, side, line, startLine, severity, title, body } = finding;
    const copy = JSON.stringify([path, side, line, title]), spot = path + "\n" + line;
    if (seen.has(copy)) return reject("It is a copy of a different finding.");
    if ((onLine.get(spot) ?? 0) >= MAX_ON_A_LINE) return reject("The line has " + MAX_ON_A_LINE + " findings already.");
    seen.add(copy);
    onLine.set(spot, (onLine.get(spot) ?? 0) + 1);
    const id = contentId(finding), warn = warnings(body);
    const end = anchors.get(path + "\n" + side + "\n" + line);
    const start = startLine === null ? end : anchors.get(path + "\n" + side + "\n" + startLine);
    if (!end || start?.hunk !== end.hunk) return outside.push({ id, ...finding, warn, state: "proposed" });
    drafts.push({ id, path, side, line, startSide: startLine === null ? null : side, startLine, text: end.text, body, from: "agent", state: "proposed", severity, title, warn });
  });
  return { ok: true, drafts, outside, rejected, cut: Math.max(0, data.findings.length - MAX_FINDINGS) };
}

// Adds the findings that were never imported. The person can edit, drop or submit a finding,
// so only importedIds knows about all of them. It works for the outside list too.
export function mergeFindings(drafts, found, importedIds) {
  drafts ??= []; // a shared list that nobody wrote is null
  const known = new Set([...(importedIds ?? []), ...drafts.map((draft) => draft.id)]);
  return [...drafts, ...found.filter((finding) => !known.has(finding.id) && known.add(finding.id))];
}
