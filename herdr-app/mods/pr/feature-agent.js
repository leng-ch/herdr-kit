// The review by an agent: the person chooses the type, Herdr makes a worktree and starts the
// agent there, and the findings of the agent come back as proposed drafts on the diff.
// Nothing here writes to GitHub.

import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, Textarea, TextareaState } from "gpui-base";
import { agents, appHome, exec, focused, notify, panes, readTextFile, run, setShared, shared, terminals } from "herdr";
// hc, pickFolder and writeTextFile are used through the namespace: harness.mjs does not have
// them, and a named import that is missing stops each test that loads main.js.
import * as herdr from "herdr";
import { prKey } from "./github.js";
import { checkClone, findClone, withClone } from "./clones.js";
import { createWorktree } from "./worktree.js";
import { openFile } from "./feature-files.js";
import { targetLabel } from "./review.js";
import { TYPES, fenced, reviewDir, reviewFiles, startArgs, taskText } from "./reviewtask.js";
import { sanitize } from "./context.js";
import { SEVERITIES, mergeFindings, parseFindings, warnings } from "./findings.js";
import { idsOf } from "./seen.js";

const START_MS = 60000;   // An agent that gives no status for this long needs the person.
const MAX_FOLDERS = 40;   // git is asked about this many folders of terminals.
const MAX_COMMENT = 65536; // GitHub takes no longer text.
const MAX_OUTSIDE = 2;    // The findings off the diff that show at one time, of those to check.
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SEVERITY = { high: "ansi1", medium: "blocked", low: "muted", info: "muted" };

const worktrees = createWorktree((command, args, options) => exec(command, args, options));

const plain = (text) => String(text ?? "").replace(/\t/g, "    ").replace(/[\p{Cc}\p{Cs}]/gu, "·");
const lines = (text) => String(text ?? "").split(/\r?\n/).map(plain).join("\n");
const many = (count, word) => count + " " + word + (count === 1 ? "" : "s");
const short = (oid) => String(oid).slice(0, 7);
const spot = (finding) => finding.path + ":" + finding.line + (finding.side === "LEFT" ? " (old version)" : "");
const say = (view, text, cx) => { view.note = { text: plain(text), error: true }; cx.notify(); };
const messageOf = (error) => String(error?.message ?? error);
const cut = (text) => plain(String(text).trim().slice(0, 300));

const stateOf = (view) => view.ext.agent;
const keyOf = (view) => view.where && prKey(view.where);
const recordOf = (key) => (key && shared("pr.worktree:" + key)) || null;

// ---- The agent ----------------------------------------------------------------

const statusOf = (terminal) => terminal.status ?? agents().find((agent) => agent.address === terminal.address)?.status ?? null;
const terminalOf = (record) => terminals().find((terminal) => terminal.address === record.terminal) ?? null;
const isShown = (record) => panes().some((pane) => pane.terminal === record.terminal);

// What the last read of the findings file of this review gave, or null.
const resultOf = (view, record) => (stateOf(view).result?.dir === record.reviewDir ? stateOf(view).result : null);

// "starting" | "works" | "blocked" | "silent" | "ended". An agent is idle for a moment before
// its first turn, so "ended" needs a proof that it worked: a status that this pane saw, a turn
// that is over, or a findings file. After a restart of the computer, the address has a shell
// with no status.
function phaseOf(view, record) {
  const terminal = terminalOf(record), fresh = Date.now() - record.startedAt < START_MS;
  if (terminal?.state === "finished") return "ended";
  const status = terminal && statusOf(terminal);
  if (status === "working") return "works";
  if (status === "blocked") return "blocked";
  const result = resultOf(view, record);
  if (result && !result.missing) return "ended";
  if (status && (stateOf(view).worked === record.reviewDir || terminal.turn > 0)) return "ended";
  if (fresh) return "starting";
  return terminal ? "silent" : "ended";
}

// True when an agent has the review of this pull request in hand, also one that another pane started.
function isRunning(view, key) {
  const record = recordOf(key);
  return Boolean(record) && ["starting", "works", "blocked"].includes(phaseOf(view, record));
}

// True when no agent works in the folder.
function isIdle(path) {
  const inside = (dir) => dir === path || Boolean(dir?.startsWith(path + "/"));
  return !terminals().some((terminal) => terminal.state === "live" && !terminal.address.includes("/")
    && ["working", "blocked"].includes(statusOf(terminal)) && (inside(terminal.cwd) || inside(terminal.foreground?.cwd)));
}

// terminal.keep splits the pane with the focus, so it runs only in the tab of this pane.
function showAgent(view, record, cx) {
  if (isShown(record)) return run("pane.focus", { terminal: record.terminal });
  if (focused()?.tab !== view.tab) return say(view, "Go to the tab of this pull request, then press Show the agent.", cx);
  run("terminal.keep", { terminal: record.terminal, place: "right" });
}

function stop(view, record, cx) {
  view.runs("Stop the review", async () => {
    const result = await herdr.hc(["interrupt", "--json", record.terminal]);
    if (result.code !== 0) return { ok: false, message: "The agent did not stop: " + cut(result.stderr || result.stdout) };
    let outcome = null;
    try { outcome = JSON.parse(result.stdout).outcome; } catch { /* The status of the agent says it too. */ }
    return outcome === "still_working" ? { ok: false, message: "The agent still works. Stop it in its terminal." } : { ok: true };
  }, cx);
}

// ---- Start a review -----------------------------------------------------------

const RUNS = "A review of this pull request runs now. Stop it first.";

function openChoice(view, cx) {
  if (!view.where) return;
  if (view.machine) return say(view, "Agent review works on this computer only. This terminal is on " + view.machine + ".", cx);
  if (isRunning(view, keyOf(view))) return say(view, RUNS, cx);
  if (view.typing && view.typingIn === stateOf(view).instruction) closeInput(view); // The new choice has no box.
  stateOf(view).ask = { key: keyOf(view), step: "type" };
  cx.notify();
}

function closeInput(view) {
  // A box that goes away gives no blur, and the keys of the pane wait for it.
  view.typing = false;
  view.focus.focus();
}

function closeChoice(view, cx) {
  stateOf(view).ask = null;
  closeInput(view);
  cx.notify();
}

function chooseType(view, type, cx) {
  const state = stateOf(view), ask = state.ask;
  if (type === "own" && ask.step !== "own") {
    ask.step = "own";
    return cx.notify();
  }
  const instruction = type === "own" ? state.instruction.value().trim() : "";
  if (type === "own" && !instruction) return say(view, "Write the instruction first.", cx);
  closeInput(view);
  view.note = null;
  state.ask = { key: ask.key, step: "folder", type, instruction, clone: null, path: null, reading: true, message: null };
  prepare(view, state.ask, cx, () => findClone(view.where, { run: exec, folders: folders(view), known: shared("pr.clones") }));
}

// The folders of the terminals on this computer, those of the tab of the view first.
function folders(view) {
  const local = panes().filter((pane) => pane.terminal && !pane.terminal.includes("/") && pane.cwd);
  return [...local.filter((pane) => pane.tab === view.tab), ...local.filter((pane) => pane.tab !== view.tab)].map((pane) => pane.cwd).slice(0, MAX_FOLDERS);
}

// Finds the clone with the function given, then the folder for the worktree. Nothing is made.
function prepare(view, ask, cx, find) {
  const where = view.where;
  ask.reading = true;
  ask.message = null;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const clone = await find();
      if (clone) {
        const path = await worktrees.plan(clone, where);
        const known = shared("pr.clones"), next = withClone(known, where, clone);
        if (JSON.stringify(next) !== JSON.stringify(known)) setShared("pr.clones", next);
        Object.assign(ask, { clone, path, message: path ? null : "Git cannot list the worktrees of " + clone + "." });
      }
    } catch (error) {
      ask.message = messageOf(error);
    }
    ask.reading = false;
    cx.notify();
  });
}

function pickClone(view, cx) {
  const ask = stateOf(view).ask, where = view.where;
  prepare(view, ask, cx, async () => {
    const folder = await herdr.pickFolder({ prompt: "Use this clone" });
    if (!folder) return null;
    const checked = await checkClone(where, folder, { run: exec });
    if (!checked.ok) throw new Error(checked.reason);
    return checked.dir;
  });
}

// A failure leaves the worktree and the question, so the person can press Start again.
// pr.worktree is written only when the agent runs.
function start(view, cx) {
  const state = stateOf(view), ask = state.ask, { pr, where, diffText } = view;
  if (!ask?.path || ask.reading) return;
  if (isRunning(view, ask.key)) {
    state.ask = null;
    return say(view, RUNS, cx);
  }
  view.runs("Make the worktree and start the review", async (cx) => {
    const last = recordOf(ask.key), path = ask.path;
    const made = await worktrees.create(ask.clone, where, { path, headOid: pr.headOid, knownOid: state.known.get(path) ?? (last?.dir === path ? last.headOid : undefined), idle: isIdle(path) });
    if (made.headOid) state.known.set(path, made.headOid);
    if (!made.ok) return { ok: false, message: plain(made.message) };
    const startedAt = Date.now(), dir = reviewDir(appHome(), where, startedAt), files = reviewFiles(dir);
    try {
      const folder = await exec("mkdir", ["-p", "--", dir]);
      if (folder.code !== 0) throw new Error(folder.stderr || "mkdir ended with code " + folder.code + ".");
      if (diffText) await herdr.writeTextFile(files.diff, diffText, null);
      await herdr.writeTextFile(files.task, taskText(pr, { type: ask.type, instruction: ask.instruction, findingsPath: files.findings, diffPath: diffText ? files.diff : null }), null);
    } catch (error) {
      return { ok: false, message: "The task of the agent was not written: " + cut(messageOf(error)) };
    }
    let terminal = null, why = "";
    // Another pane can have started one while git worked.
    if (isRunning(view, ask.key)) {
      if (state.ask === ask) state.ask = null;
      return { ok: false, message: RUNS };
    }
    try {
      const started = await herdr.hc(startArgs({ number: where.number, worktree: made.dir, dir }));
      why = started.stderr || started.stdout;
      if (started.code === 0) terminal = JSON.parse(started.stdout).address;
    } catch (error) {
      why = messageOf(error);
    }
    if (typeof terminal !== "string" || !terminal) return { ok: false, message: "The agent did not start: " + cut(why) };
    const record = { dir: made.dir, clone: ask.clone, headOid: made.headOid, terminal, reviewDir: dir, type: ask.type, startedAt };
    setShared("pr.worktree:" + ask.key, record);
    if (state.ask === ask) state.ask = null;
    if (focused()?.tab === view.tab) showAgent(view, record, cx);
    return { ok: true };
  }, cx);
}

// ---- Findings -----------------------------------------------------------------

const outsideOf = (key) => { const list = shared("pr.outside:" + key); return Array.isArray(list) ? list : []; };
const setOutside = (key, list) => setShared("pr.outside:" + key, list.length ? list : null);

// The drafts that the person did not decide on, in the order of the diff.
function proposedOf(view) {
  const at = (draft) => view.full.at.get("d" + draft.id) ?? Infinity;
  const list = view.drafts.filter((draft) => draft.state === "proposed").map((draft) => ({ draft, at: at(draft) }));
  return list.sort((x, y) => (x.at === y.at ? 0 : x.at - y.at)).map((item) => item.draft);
}

const selectedDraft = (view) => (view.sel?.kind === "draft" ? view.drafts.find((draft) => draft.id === view.sel.id) ?? null : null);
const selected = (view) => { const draft = selectedDraft(view); return draft?.state === "proposed" ? draft : null; };

// The engine of Herdr stops a run of about 500 ms, and a large diff needs a big part of that
// for its layout. A run ends where the code waits for the app, so a small read divides the work.
const pause = (record) => readTextFile(reviewFiles(record.reviewDir).task).catch(() => null);

// Reads the findings file of the last review. announce: the person did not ask for this read.
function importFindings(view, cx, announce) {
  const key = keyOf(view), record = recordOf(key);
  if (!record?.reviewDir) return;
  cx.spawn(async (cx) => {
    let text = null, found = null;
    try {
      text = await readTextFile(reviewFiles(record.reviewDir).findings);
    } catch (error) {
      found = { ok: false, code: "bad", reason: "It cannot be read: " + messageOf(error) };
    }
    // The pane, the commit or the review can be another one after each wait.
    const pr = view.pr, isSame = () => keyOf(view) === key && view.pr.headOid === pr.headOid && recordOf(key)?.reviewDir === record.reviewDir;
    if (!pr || !isSame()) return;
    const missing = text === null && !found;
    found ??= missing ? { ok: false } : parseFindings(text, pr, view.diff);
    await pause(record);
    if (!isSame()) return;
    const placed = found.code === "stale" && wasImported(key, text, { ...pr, headOid: record.headOid });
    stateOf(view).result = { dir: record.reviewDir, missing, placed, ok: found.ok, code: found.code, reason: found.reason,
      count: found.ok ? found.drafts.length + found.outside.length : 0, rejected: found.rejected ?? [], cut: found.cut ?? 0 };
    const added = found.ok ? store(view, key, found) : 0;
    if (announce && added) notify({ title: "Review of #" + view.pr.number + " is complete", body: many(added, "finding") + ". Nothing was sent to GitHub.", level: "success" });
    cx.notify();
    // Another pane on this pull request can have stored them first: then only the screen is old.
    if (!added && JSON.stringify(view.store.read(view.draftKey)) === JSON.stringify(view.drafts)) return;
    await pause(record);
    if (keyOf(view) !== key) return;
    view.drafts = view.store.read(view.draftKey);
    view.relayout();
    cx.notify();
  });
}

// True when this review brought its findings before a push. pr has the commit of the review.
function wasImported(key, text, pr) {
  const ids = new Set(idsOf(shared("pr.imported:" + key)));
  if (!ids.size) return false;
  const found = parseFindings(text, pr, null);
  return found.ok && [...found.drafts, ...found.outside].some((finding) => ids.has(finding.id));
}

// The drafts go first: a stop in the middle must not lose a finding. The layout is not made
// here: it is slow, and a stop in it must not leave pr.imported without these ids.
function store(view, key, { drafts, outside }) {
  const seen = idsOf(shared("pr.imported:" + key)) ?? [], known = new Set(seen), old = outsideOf(key);
  const fresh = drafts.filter((draft) => !known.has(draft.id)), merged = mergeFindings(old, outside, seen);
  if (fresh.length) view.store.change(view.draftKey, (list) => mergeFindings(list, fresh, seen));
  if (merged.length > old.length) setOutside(key, merged);
  const ids = [...new Set([...seen, ...drafts.map((draft) => draft.id), ...outside.map((finding) => finding.id)])];
  if (ids.length > seen.length) setShared("pr.imported:" + key, { ids });
  return fresh.length + merged.length - old.length;
}

// The finding takes the place of the box that is open, but not of the search and the instruction.
function selectFinding(view, draft, cx) {
  const stays = view.typingIn === stateOf(view).instruction || (view.view === "files" && view.typingIn === view.search);
  if (view.typing && !stays) closeInput(view);
  view.view = "files";
  view.select({ kind: "draft", id: draft.id }, cx);
  view.goToItem("d" + draft.id, cx);
}

// by: 1 is the next one, -1 the previous one. An accepted finding also has a place in the order.
function step(view, by, cx) {
  const list = proposedOf(view), now = selectedDraft(view);
  if (!list.length || (selected(view) && !ready(view, cx))) return;
  const index = now ? list.findIndex((draft) => draft.id === now.id) : -1;
  if (index >= 0) return selectFinding(view, list[(index + by + list.length) % list.length], cx);
  const at = (draft) => view.full.at.get("d" + draft.id) ?? Infinity, here = now ? at(now) : by > 0 ? -1 : Infinity;
  const next = by > 0 ? list.find((draft) => at(draft) > here) ?? list[0] : list.filter((draft) => at(draft) < here).pop() ?? list[list.length - 1];
  selectFinding(view, next, cx);
}

// Changes the selected finding, then selects the next one. make gets the stored draft and gives
// the new one, or null to remove it.
function decide(view, draft, make, cx) {
  const list = proposedOf(view), index = list.findIndex((item) => item.id === draft.id);
  const next = list[index + 1] ?? (index > 0 ? list[0] : null);
  let stored = null;
  view.changeDrafts((drafts) => drafts.flatMap((item) => {
    if (item.id !== draft.id) return [item];
    stored = item;
    return make(item) ?? [];
  }), cx);
  if (next) selectFinding(view, next, cx);
  else {
    view.select(null, cx);
    const left = outsideOf(keyOf(view)).filter((finding) => finding.state === "proposed").length;
    if (left) view.note = { text: many(left, "finding") + " left, outside the diff: see above the files." };
  }
  return stored;
}

// The selected finding, or null when its text is open for a change.
function ready(view, cx) {
  const draft = selected(view);
  if (!draft || stateOf(view).edit !== draft.id) return draft;
  say(view, "Save or cancel the change of the text first.", cx);
  return null;
}

function accept(view, cx) {
  const draft = ready(view, cx);
  if (draft) decide(view, draft, (item) => ({ ...item, state: "accepted" }), cx);
}

function edit(view, cx) {
  const state = stateOf(view), draft = selected(view);
  if (!draft) return;
  if (state.edit !== draft.id) {
    const other = view.drafts.find((item) => item.id === state.edit && item.state === "proposed");
    if (other) {
      selectFinding(view, other, cx);
      return ready(view, cx);
    }
    state.edit = draft.id;
    state.editor.set_value(draft.body);
    state.warn = warnings(draft.body);
  }
  state.editor.focus();
  cx.notify();
}

function closeEdit(view, cx) {
  stateOf(view).edit = null;
  closeInput(view);
  cx.notify();
}

function saveEdit(view, cx) {
  const draft = selected(view), body = stateOf(view).editor.value().trim();
  if (!draft) return;
  if (!body) return say(view, "Write the text of the comment first.", cx);
  if (body.length > MAX_COMMENT) return say(view, "The text is longer than " + MAX_COMMENT + " characters. Make it shorter.", cx);
  // The list on the screen still has the finding, so the box stays open with the text.
  if (!view.store.read(view.draftKey).some((item) => item.id === draft.id)) return say(view, "The text was not saved: another pane dropped this finding. Copy the text if you need it, then press Cancel.", cx);
  closeEdit(view, cx);
  decide(view, draft, (item) => ({ ...item, body, warn: warnings(body), state: "accepted" }), cx);
}

function drop(view, cx) {
  const draft = ready(view, cx);
  if (!draft) return;
  const item = decide(view, draft, () => null, cx);
  if (item) stateOf(view).dropped.push({ key: keyOf(view), item, outside: false });
}

const lastDropped = (view) => stateOf(view).dropped.findLast((entry) => entry.key === keyOf(view));

// Puts the object itself back: an import never gives a finding a second time.
function undo(view, cx) {
  const state = stateOf(view), entry = lastDropped(view);
  if (!entry) return;
  state.dropped = state.dropped.filter((other) => other !== entry);
  const back = (list) => (list.some((item) => item.id === entry.item.id) ? list : [...list, entry.item]);
  if (entry.outside) {
    changeOutside(view, back, cx);
    return;
  }
  view.changeDrafts(back, cx);
  selectFinding(view, entry.item, cx);
}

function askAgent(view, cx) {
  const draft = selected(view), record = recordOf(keyOf(view));
  if (!draft) return;
  const text = "I have a question about your finding on " + spot(draft) + ":\n\n" + fenced(draft.title + "\n\n" + draft.body) + "\n\nQuestion: ";
  const address = record && terminalOf(record)?.state === "live" ? record.terminal : view.target();
  // A terminal with no agent status can be a shell, and a shell can run the lines of a text.
  if (address && statusOf(terminals().find((terminal) => terminal.address === address) ?? { address })) return view.paste(text, cx, address);
  cx.write_to_clipboard(sanitize(text));
  say(view, "Copied. Not put in an input: no agent runs in " + (address ?? "this tab") + ".", cx);
}

// ---- Findings off the diff ----------------------------------------------------

// A question on the screen is for the summary that the person saw, and select() takes it away.
function changeOutside(view, make, cx) {
  const key = keyOf(view);
  view.select(view.sel, cx);
  setOutside(key, make(outsideOf(key)));
  cx.notify();
}

const addToSummary = (view, id, cx) => changeOutside(view, (list) => list.map((item) => (item.id === id ? { ...item, state: "accepted" } : item)), cx);

function dropOutside(view, id, cx) {
  const key = keyOf(view), item = outsideOf(key).find((finding) => finding.id === id);
  if (!item) return;
  stateOf(view).dropped.push({ key, item, outside: true });
  changeOutside(view, (list) => list.filter((finding) => finding.id !== id), cx);
}

// The viewer has the new version of the file, so a line of the old version is not a place in it.
function openOutside(view, finding, cx) {
  const old = finding.side === "LEFT";
  view.note = old ? { text: "The finding is on line " + finding.line + " of the old version. The new version opens at line 1." } : null;
  cx.notify();
  openFile(view, { path: finding.path, line: old ? 1 : finding.line }, cx);
}

// A path can have an @name in it. GitHub notifies nobody from a code span.
function codeSpan(text) {
  if (!text.includes("`")) return "`" + text + "`";
  const ticks = "`".repeat(1 + (text.match(/`+/g) ?? []).reduce((most, part) => Math.max(most, part.length), 0));
  return ticks.length === 1 ? ticks + text + ticks : ticks + " " + text + " " + ticks;
}

// ---- Drawing ------------------------------------------------------------------

const row = () => h_flex().flex_none().gap(6).items_center();
const strip = (t) => h_flex().flex_none().min_h(34).px(10).py(5).gap(8).items_center().border_b(1).border_color(t.border).bg(t.chrome).text_size(12);
const severityChip = (view, t, finding) => view.chip(t, [SEVERITIES.includes(finding.severity) ? finding.severity : "finding", SEVERITY[finding.severity] ?? "muted"]);
const warnList = (t, warn) => warn.map((text) => div().flex_none().text_size(11.5).text_color(t.blocked).child(plain(text)));

const scrollBox = (id, max, child) => div().flex_none().relative()
  .child(div().id(id).max_h(max).overflow_y_scroll().pr(12).child(child))
  .child(Scrollbar.vertical(id).absolute().inset_0());

// The raw text, never as markdown: the person must see what goes to GitHub.
const fullText = (text) => div().w_full().whitespace_normal().text_size(12.5).child(lines(text));
const rawText = (id, text, max) => scrollBox(id, max, fullText(text));

const textBox = (t, id, state) => div().id(id).flex_none().px(8).py(4).rounded(6).border_1().border_color(t.accent).bg(t.background).cursor_text()
  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
  .child(Textarea.new(state).text_size(12.5).text_color(t.foreground));

function choice(view, t) {
  const state = stateOf(view), ask = state.ask, pr = view.pr;
  const box = v_flex().flex_none().px(10).py(8).gap(6).border_b(1).border_color(t.border).bg(t.raised).text_size(12);
  const cancel = view.button(t, "pr-agent-cancel", "Cancel", (cx) => closeChoice(view, cx), { off: Boolean(view.busy) });
  if (ask.step !== "folder") return box
    .child(div().font_semibold().child("Review #" + pr.number + " with an agent. Choose the review:"))
    .children(TYPES.map((type) => v_flex().id("pr-agent-type-" + type.id).flex_none().px(8).py(5).rounded(6).border_1().border_color(t.border).bg(t.surface).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => chooseType(view, type.id, cx))
      .child(div().font_semibold().child(type.label)).child(div().text_size(11.5).text_color(t.muted).child(type.about))))
    .when(ask.step === "own", (el) => el.child(textBox(t, "pr-agent-instruction", state.instruction)))
    .child(row().when(ask.step === "own", (el) => el.child(view.button(t, "pr-agent-next", "Next", (cx) => chooseType(view, "own", cx), { primary: true }))).child(cancel));
  const fact = (label, value) => h_flex().flex_none().gap(8).items_start().child(div().flex_none().w(80).text_color(t.dim).child(label)).child(div().flex_1().min_w(0).child(plain(value)));
  const type = TYPES.find((type) => type.id === ask.type);
  return box
    .child(div().font_semibold().child("Start " + (ask.type === "own" ? "your own review" : type.label) + " on #" + pr.number))
    .when(ask.reading, (el) => el.child(div().text_color(t.muted).child("Looking for your clone of " + pr.repo + "…")))
    .when(!ask.reading && !ask.clone && !ask.message, (el) => el.child(div().text_color(t.blocked).child("No clone of " + pr.repo + " in the folders of your terminals. Choose its folder.")))
    .when(Boolean(ask.message), (el) => el.child(div().text_color(t.ansi1).child(plain(ask.message))))
    .when(Boolean(ask.path), (el) => el
      .child(fact("Worktree", ask.path)).child(fact("From clone", ask.clone)).child(fact("Commit", pr.head + " at " + short(pr.headOid)))
      .child(fact("Agent", "Claude Code. It asks you before git push and gh. Your own checkout does not change.")))
    .child(row()
      .when(Boolean(ask.path), (el) => el.child(view.button(t, "pr-agent-start", "Start", (cx) => start(view, cx), { primary: true, off: ask.reading || Boolean(view.busy) })))
      .child(view.button(t, "pr-agent-pick", "Choose a folder…", (cx) => pickClone(view, cx), { off: ask.reading || Boolean(view.busy) }))
      .child(cancel));
}

// What the bar says about the review: { text, error }.
function progress(view, record, phase) {
  if (phase === "starting") return { text: "The agent starts." };
  if (phase === "works") return { text: "The agent reviews the change." };
  if (phase === "blocked") return { text: "The agent needs an answer. Give it in its terminal." };
  if (phase === "silent") return { text: "The agent did not start its work, or gives no status. Look at its terminal." };
  const result = resultOf(view, record);
  if (!result) return { text: "The agent stopped. Its findings are read soon." };
  if (result.missing) return { text: "The agent ended with no findings file.", error: true };
  if (result.placed) return { text: "The findings of this review were imported before the push. Check the ones that are left again." };
  if (result.code === "stale") return { text: plain(result.reason) + " They are not placed on the diff.", error: true };
  if (!result.ok) return { text: "The findings file is not correct: " + plain(result.reason), error: true };
  const [first] = result.rejected;
  return { text: ["The review is done with " + many(result.count, "finding") + ".",
    first ? many(result.rejected.length, "finding") + " not correct. The first one: " + (first.title ? "“" + plain(first.title) + "” " : "") + first.reason : "",
    result.cut ? many(result.cut, "finding") + " over the limit not read." : ""].filter(Boolean).join(" ") };
}

function counts(proposed, outside) {
  const all = [...proposed, ...outside];
  return [all.length + " to check", ...SEVERITIES.map((severity) => [severity, all.filter((finding) => finding.severity === severity).length]).filter(([, count]) => count).map(([severity, count]) => count + " " + severity),
    outside.length ? outside.length + " outside the diff" : ""].filter(Boolean).join(" · ");
}

function bar(view, t, record, outside) {
  const proposed = proposedOf(view), waiting = outside.filter((finding) => finding.state === "proposed");
  if (!record && !proposed.length && !waiting.length) return null;
  const phase = record && phaseOf(view, record), said = record ? progress(view, record, phase) : { text: "Agent findings" };
  const moved = record && record.headOid !== view.pr.headOid, terminal = record && terminalOf(record);
  const now = selected(view), index = now ? proposed.findIndex((draft) => draft.id === now.id) + 1 : 0;
  const asks = phase === "blocked" || phase === "silent";
  return strip(t).id("pr-agent-bar")
    .when(phase === "starting" || phase === "works", (el) => el.child(div().flex_none().text_color(t.accent).frames(SPIN, 90)))
    .child(v_flex().flex_1().min_w(0)
      .child(div().text_color(said.error ? t.ansi1 : asks ? t.blocked : t.foreground).child(said.text))
      .when(Boolean(moved), (el) => el.child(div().text_color(t.blocked).child("A push changed the pull request: this review is for commit " + short(record.headOid) + ", and the head is now " + short(view.pr.headOid) + ".")))
      .when(proposed.length + waiting.length > 0, (el) => el.child(div().text_color(t.muted).child((index ? index + " of " + proposed.length + " · " : "") + counts(proposed, waiting)))))
    .when(Boolean(moved) && phase !== "works" && phase !== "blocked", (el) => el.child(view.button(t, "pr-agent-again", "New review", (cx) => openChoice(view, cx))))
    .when(terminal?.state === "live" && (asks || !isShown(record)), (el) => el.child(view.button(t, "pr-agent-show", asks ? "Go to the terminal" : "Show the agent", (cx) => showAgent(view, record, cx), { primary: asks })))
    .when(proposed.length > 0, (el) => el
      .child(view.button(t, "pr-finding-prev", "Previous", (cx) => step(view, -1, cx)))
      .child(view.button(t, "pr-finding-next", "Next", (cx) => step(view, 1, cx))));
}

const outsideBox = (t) => v_flex().flex_none().px(10).py(5).gap(4).border_b(1).border_color(t.border).text_size(12);
const outsideOpen = (view, t, finding) => view.button(t, "pr-outside-open-" + finding.id, "Open file", (cx) => openOutside(view, finding, cx));

function outsideRow(view, t, finding) {
  return outsideBox(t).bg(t.blocked + "18")
    .child(row().child(severityChip(view, t, finding))
      .child(div().flex_1().min_w(0).truncate().child("Outside the diff · " + plain(spot(finding)) + " · " + plain(finding.title)))
      .child(outsideOpen(view, t, finding))
      .child(view.button(t, "pr-outside-add-" + finding.id, "Add to summary", (cx) => addToSummary(view, finding.id, cx), { primary: true }))
      .child(view.button(t, "pr-outside-drop-" + finding.id, "Drop", (cx) => dropOutside(view, finding.id, cx))))
    .child(rawText("pr-outside-text-" + finding.id, finding.body, 60)).children(warnList(t, finding.warn ?? []));
}

// Each finding that goes into the summary, in every tab: the person can submit from each one.
// There can be 200 and Herdr stops a slow draw, so a row has few parts. A click shows the rest.
function summaryBox(view, t, accepted) {
  const state = stateOf(view);
  return outsideBox(t).bg(t.chrome)
    .child(div().flex_none().text_color(t.muted).child("Your summary gets " + many(accepted.length, "finding") + " outside the diff. Click one to read its text:"))
    .child(scrollBox("pr-outside-accepted", 130, v_flex().w_full().children(accepted.map((finding) => {
      const open = state.reading === finding.id;
      const line = h_flex().flex_none().h(22).gap(6).items_center()
        .child(div().id("pr-outside-read-" + finding.id).flex_1().min_w(0).truncate().cursor_pointer().on_click((_e, cx) => { state.reading = open ? null : finding.id; cx.notify(); }).child(plain(spot(finding)) + " · " + plain(finding.title)))
        .child(div().id("pr-outside-drop-" + finding.id).flex_none().px(8).text_color(t.accent).cursor_pointer().on_click((_e, cx) => dropOutside(view, finding.id, cx)).child("Drop"));
      return open ? v_flex().flex_none().gap(4).child(line).child(row().child(outsideOpen(view, t, finding))).child(fullText(finding.body)).children(warnList(t, finding.warn ?? [])) : line;
    }))));
}

function banner(view, t) {
  const key = keyOf(view), state = stateOf(view);
  if (!key) return null;
  const outside = outsideOf(key), record = recordOf(key), dropped = lastDropped(view);
  const accepted = outside.filter((finding) => finding.state === "accepted"), waiting = view.view === "files" ? outside.filter((finding) => finding.state === "proposed") : [];
  const parts = [
    state.ask?.key === key ? choice(view, t) : null,
    bar(view, t, record, outside),
    dropped ? strip(t).child(div().flex_1().min_w(0).truncate().text_color(t.muted).child("Dropped: " + plain(dropped.item.title))).child(view.button(t, "pr-finding-undo", "Undo", (cx) => undo(view, cx))) : null,
    ...waiting.slice(0, MAX_OUTSIDE).map((finding) => outsideRow(view, t, finding)),
    waiting.length > MAX_OUTSIDE ? strip(t).child(div().text_color(t.dim).child((waiting.length - MAX_OUTSIDE) + " more outside the diff.")) : null,
    accepted.length ? summaryBox(view, t, accepted) : null,
  ].filter(Boolean);
  return parts.length ? v_flex().flex_none().children(parts) : null;
}

function headerActions(view, t) {
  const key = keyOf(view);
  if (!key) return [];
  const record = recordOf(key), phase = record && phaseOf(view, record), off = Boolean(view.busy);
  if (phase === "works" || phase === "blocked") return [view.button(t, "pr-agent-stop", "Stop review", (cx) => stop(view, record, cx), { off })];
  if (phase === "starting") return [];
  return [view.button(t, "pr-agent", "Review with agent", (cx) => openChoice(view, cx), { off })];
}

function draftPanel(view, t, draft) {
  if (draft?.state !== "proposed") return null;
  const state = stateOf(view), box = v_flex().flex_none().p(8).gap(6).border_t(1).border_color(t.border).bg(t.chrome).text_size(12)
    .child(row().child(severityChip(view, t, draft)).child(div().flex_1().min_w(0).truncate().font_semibold().child(plain(draft.title))))
    .child(div().flex_none().min_w(0).truncate().text_color(t.muted).child("Proposed finding on " + plain(draft.path) + " " + targetLabel(draft)));
  const button = (id, label, action, options) => view.button(t, "pr-finding-" + id, label, (cx) => action(view, cx), options);
  if (state.edit === draft.id) return box
    .child(textBox(t, "pr-finding-editor", state.editor))
    .children(warnList(t, state.warn))
    .child(row().child(button("save", "Save and accept", saveEdit, { primary: true })).child(button("cancel", "Cancel", closeEdit)));
  return box
    .child(rawText("pr-finding-text", draft.body, 160))
    .children(warnList(t, draft.warn ?? warnings(draft.body)))
    .child(row().child(button("accept", "Accept", accept, { primary: true })).child(button("edit", "Edit", edit)).child(button("drop", "Drop", drop)).child(button("ask", "Ask agent", askAgent))
      .child(view.button(t, "pr-clear", "Clear", (cx) => view.select(null, cx))));
}

export default {
  id: "agent",

  init(view) {
    const box = (placeholder) => {
      const input = TextareaState.new({ placeholder, rows: 4 });
      input.on("focus", (_e, cx) => { view.typing = true; view.typingIn = input; cx.notify(); });
      input.on("blur", (_e, cx) => { view.typing = false; cx.notify(); });
      return input;
    };
    view.ext.agent = {
      ask: null,        // the question before a start: { key, step, type, instruction, clone, path, reading, message }
      known: new Map(), // folder -> the commit that Herdr checked out there last, also when the agent did not start
      phase: null,      // what the last tick saw
      worked: null,     // the review folder of an agent that this pane saw at work
      read: null,       // the stop of the agent after which the file was read
      result: null,     // what the last read of a findings file gave
      edit: null,       // the id of the finding whose text is open
      reading: null,    // the id of the finding of the summary whose text shows
      dropped: [],      // what Undo puts back: { key, item, outside }
      sent: [],         // the ids of the findings in the summary that went out last
      instruction: box("For example: check only the database code."),
      editor: box("The comment for GitHub."),
      warn: [],         // the warnings of the text in the editor: a draw is too short to look for them
    };
    const state = view.ext.agent;
    state.editor.on("change", (_e, cx) => { state.warn = warnings(state.editor.value()); cx.notify(); });
  },

  commands: {
    review_with_agent: openChoice, accept_finding: accept, edit_finding: edit, drop_finding: drop, undo_drop: undo,
    next_finding: (view, cx) => step(view, 1, cx), prev_finding: (view, cx) => step(view, -1, cx),
  },
  keys: { a: "accept_finding", e: "edit_finding", x: "drop_finding", n: "next_finding", "shift-n": "prev_finding" },
  when(view, key) {
    if (key !== "n" && key !== "shift-n") return Boolean(selected(view));
    const draft = selectedDraft(view);
    return Boolean(draft) && (draft.state === "proposed" || (draft.from === "agent" && proposedOf(view).length > 0));
  },

  banner, headerActions, draftPanel,

  shown(view, cx) { importFindings(view, cx, false); },

  // The app draws the pane again when a status changes. The tick finds what only time changes,
  // and reads the file one time after each stop of the agent.
  tick(view, cx) {
    const state = stateOf(view), record = recordOf(keyOf(view));
    if (!record) return;
    const phase = phaseOf(view, record);
    if (phase === "works") state.worked = record.reviewDir;
    if (phase !== state.phase) {
      state.phase = phase;
      cx.notify();
    }
    const stopped = record.reviewDir + "#" + (terminalOf(record)?.turn ?? "");
    if (phase === "works" || phase === "blocked") state.read = null;
    else if (phase === "ended" && state.read !== stopped) {
      state.read = stopped;
      importFindings(view, cx, true);
    }
  },

  // Only the call at Confirm is for the text that goes out: a draw can see other findings.
  summary(view, sending) {
    const key = keyOf(view), accepted = key ? outsideOf(key).filter((finding) => finding.state === "accepted") : [];
    if (sending) stateOf(view).sent = accepted.map((finding) => finding.id);
    return accepted.map((finding) => codeSpan(finding.path + ":" + finding.line) + (finding.side === "LEFT" ? " (old version)" : "") + "\n" + finding.body).join("\n\n");
  },

  submitted(view) {
    const key = keyOf(view), sent = new Set(stateOf(view).sent);
    if (key && sent.size) setOutside(key, outsideOf(key).filter((finding) => !sent.has(finding.id)));
    stateOf(view).dropped = [];
  },
};
