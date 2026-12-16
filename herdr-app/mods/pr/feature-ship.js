// The end of a review: the checks of the pull request, the text of a failed one for an agent,
// what an agent changed in the worktree, the Submit view, and the removal of the worktree.
// The logic is in checks.js and worktree.js, which have tests.

import { div } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, Scrollbar } from "gpui-base";
import { exec, agents, terminals, panes, focused, run, settings, shared, setShared } from "herdr";
import { createChecks, listChecks, logBlock } from "./checks.js";
import { createWorktree, MAX_LIST, parseWorktrees } from "./worktree.js";
import { startArgs } from "./reviewtask.js";
import { sanitize } from "./context.js";
import { prKey } from "./github.js";
import { isReady } from "./drafts.js";
import { itemKey, targetLabel } from "./review.js";

const CHECKS = "ship-checks", SUBMIT = "ship-submit", CHANGES = "ship-changes";
const MAX_DIFF_LINES = 2000;
const MAX_DIFF_CHARS = 400000; // The engine stops a long run, so the text is cut before the work on its lines.
const MAX_TEXT = 500;          // of one line on screen
const MAX_ROWS = 100;          // of files, commits and agents on screen
const MAX_DRAFTS = 40;         // on screen: the engine gives one drawing about 50 ms
const MAX_DRAFT = 200, MAX_DRAFT_LINES = 4;
const READY_S = 60;            // A new agent has this long to be ready for text.
const PANE_TRIES = 25;         // terminal.keep ends in the background: look for the pane this often,
const PANE_MS = 200;           // with this time between.

const CHECK = { failed: ["✕", "ansi1", "Failed"], cancelled: ["⊘", "muted", "Cancelled"], running: ["◌", "blocked", "Running"], passed: ["✓", "ansi2", "Passed"], skipped: ["–", "dim", "Skipped"] };
const SENT = { COMMENT: "You sent your review", APPROVE: "You approved this pull request", REQUEST_CHANGES: "You requested changes" };
const EVENTS = [["COMMENT", "Comment"], ["APPROVE", "Approve"], ["REQUEST_CHANGES", "Request changes"]];
const BUSY = new Set(["working", "blocked"]);

const worktrees = createWorktree(exec);

// Text of other people for one line on screen. One dot for a run of hidden characters: a dot
// for each one is too slow in the engine.
const clean = (text, most = MAX_TEXT) => {
  const full = String(text ?? "");
  return (full.length > most ? full.slice(0, most) + "…" : full).replace(/\t/g, "    ").replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, "·");
};
const number = (count) => String(count).replace(/\B(?=(\d{3})+$)/g, ",");
const plural = (count, one, more = one + "s") => (count >= MAX_LIST ? number(MAX_LIST) + "+" : count) + " " + (count === 1 ? one : more);
const baseName = (dir) => clean(dir.replace(/\/+$/, "").split("/").pop());
const mono = () => settings().font_family ?? "JetBrains Mono";

// The state of this feature for the pull request on screen. Another pull request starts with a new one.
function own(view) {
  const key = view.where ? prKey(view.where) : "";
  if (view.ext.ship?.key !== key) {
    view.ext.ship = {
      key,
      checks: null,     // { oid, reading, list, more, error, answered }: the checks of the commit oid
      logs: new Map(),  // the id of a check -> { reading } or the answer of failedLog
      picked: null,     // the id of the check that is open
      choosing: false,  // the list of agents is open
      turns: null,      // address -> { busy, turn }: the agents of the worktree, as the last look found them
      work: null,       // what git said about the worktree, see readWork
      asked: 0,
      refusal: null,    // why the worktree was not removed, a list
      removing: false,
      sent: null,       // { event, kept }: a review that GitHub took
    };
  }
  return view.ext.ship;
}

const recordOf = (s) => (s.key ? shared("pr.worktree:" + s.key) : null);
const say = (view, text, cx) => { view.note = { text, error: true }; cx.notify(); };

// Work that goes on after its click or hook ended.
function spawn(view, cx, work) {
  cx.spawn(async (cx) => {
    try { await work(cx); } catch (error) { view.note = { text: clean(error?.message ?? error), error: true }; }
    cx.notify();
  });
}

// ---- Programs -----------------------------------------------------------------

async function call(command, args, options) {
  try {
    return await exec(command, args, options);
  } catch (error) {
    return { code: -1, stdout: "", stderr: String(error?.message ?? error) };
  }
}

const lineOf = (result) => clean(String(result.stderr || result.stdout || "").trim().split("\n", 1)[0] || "it ended with code " + result.code, 300);

// { ok, data, kind, message }. hc writes its errors as JSON too.
async function callHc(args, timeout) {
  const result = await call("hc", args, { timeout });
  let data = null;
  for (const text of [result.stdout, result.stderr]) if (!data) try { data = JSON.parse(text); } catch {}
  return { ok: result.code === 0, data, kind: data?.error?.kind, message: data?.error?.message ? clean(data.error.message, 300) : lineOf(result) };
}

// ---- Terminals ----------------------------------------------------------------

// macOS does not look at the case of a path, so a difference in case is not a difference here.
function inside(dirs, path) {
  const at = String(path ?? "").toLowerCase() + "/";
  return dirs.some((dir) => dir && at.startsWith(dir.replace(/\/+$/, "").toLowerCase() + "/"));
}

const live = () => terminals().filter((terminal) => terminal.state === "live" && !terminal.address.includes("/"));

// Where a terminal is now. Its first folder counts only when nothing says more.
function foldersOf(terminal) {
  const now = [panes().find((pane) => pane.terminal === terminal.address)?.cwd, terminal.foreground?.cwd].filter(Boolean);
  return now.length ? now : [terminal.cwd];
}
const isIn = (terminal, dirs) => foldersOf(terminal).some((folder) => inside(dirs, folder));
const statusOf = (terminal) => agents().find((agent) => agent.address === terminal.address)?.status ?? terminal.status ?? null;

// git and the system give the real path, and the record can have a link in it.
const dirsOf = (record, work) => [record.dir, work?.root];

// The agents that can get the text: those in the worktree, and for a pane that follows its
// tab, those in the folder of the tab.
function candidates(view, s) {
  const record = recordOf(s), terminal = view.fixed ? null : view.terminal;
  const tab = terminal && !terminal.includes("/") ? panes().find((pane) => pane.terminal === terminal)?.cwd : null;
  const list = live().map((item) => ({ address: item.address, name: item.name || item.title || "", status: statusOf(item), worktree: Boolean(record) && (item.address === record.terminal || isIn(item, dirsOf(record, s.work))), tab: item.address === terminal || Boolean(tab && isIn(item, [tab])) }))
    .filter((item) => item.status && (item.worktree || item.tab));
  // The agent of the tab can be on another machine.
  const mine = agents().find((agent) => agent.address === terminal);
  if (mine && !list.some((item) => item.address === terminal)) list.push({ address: terminal, name: mine.title ?? "", status: mine.status, worktree: false, tab: true });
  return list.sort((a, b) => b.worktree - a.worktree).slice(0, MAX_ROWS);
}

// True when an agent of the worktree stopped since the last look. A turn can start and end
// between two looks: hc counts the turns.
function stopped(s) {
  const record = recordOf(s), before = s.turns, now = new Map();
  if (record) for (const terminal of live()) {
    const status = statusOf(terminal);
    if (status && (terminal.address === record.terminal || isIn(terminal, dirsOf(record, s.work)))) now.set(terminal.address, { busy: BUSY.has(status), turn: terminal.turn ?? 0 });
  }
  s.turns = now;
  if (!before) return false;
  return [...before].some(([address, was]) => was.busy && !now.has(address))
    || [...now].some(([address, is]) => !is.busy && before.has(address) && (before.get(address).busy || before.get(address).turn !== is.turn));
}

// ---- Checks -------------------------------------------------------------------

async function readChecks(view, cx) {
  const s = own(view), oid = view.pr.headOid, last = s.checks?.oid === oid ? s.checks : null;
  const reading = s.checks = { oid, reading: true, list: last?.list ?? null, more: last?.more ?? 0, error: null, answered: last?.answered ?? null };
  cx.notify();
  const answer = await listChecks((...query) => view.graphql(...query), view.where);
  if (s.checks !== reading) return; // A later read replaced this one.
  s.checks = answer.ok ? { oid, reading: false, list: answer.checks, more: answer.more, error: null, answered: answer.oid } : { ...reading, reading: false, error: clean(answer.message, 300) };
  if (!answer.ok) return;
  for (const [id, log] of s.logs) if (!log.ok && !log.reading) s.logs.delete(id);
  const picked = pickedCheck(s);
  if (picked) await readLog(view, s, picked, cx); else s.picked = null;
}

const pickedCheck = (s) => s.checks?.list?.find((check) => check.id === s.picked) ?? null;

// The tab is on screen. GitHub is read one time for each head commit.
function openChecks(view, cx) {
  if (view.where && own(view).checks?.oid !== view.pr.headOid) spawn(view, cx, (cx) => readChecks(view, cx));
}

async function readLog(view, s, check, cx) {
  if (check.state !== "failed" || !check.hasLog || s.logs.has(check.id)) return;
  s.logs.set(check.id, { reading: true });
  cx.notify();
  const on = view.machine;
  s.logs.set(check.id, await createChecks((command, args, options) => exec(command, args, { ...options, on })).failedLog(view.where, check.id));
}

function pick(view, check, cx) {
  const s = own(view);
  s.picked = check?.id ?? null;
  s.choosing = false;
  if (check) spawn(view, cx, (cx) => readLog(view, s, check, cx));
  cx.notify();
}

// ---- The text for an agent ----------------------------------------------------

const keep = (view, terminal) => focused()?.tab === view.tab && Boolean(run("terminal.keep", { terminal, place: "right" }) ?? true);

// Puts the text in the input of the agent. One with no pane gets a pane first.
async function give(view, address, text, cx) {
  const hidden = () => !panes().some((pane) => pane.terminal === address);
  if (hidden() && keep(view, address)) for (let left = PANE_TRIES; left > 0 && hidden(); left--) await cx.sleep(PANE_MS);
  view.paste(text, cx, address);
}

function sendTo(view, s, address, text, cx) {
  s.choosing = false;
  const read = stopped(s); // The turn that starts now is compared with this.
  spawn(view, cx, async (cx) => {
    await give(view, address, text, cx);
    if (read) await readWork(s);
  });
  cx.notify();
}

function startAgent(view, s, text, cx) {
  const record = recordOf(s);
  s.choosing = false;
  if (view.machine) return say(view, "A new agent starts on this computer only. This terminal is on " + view.machine + ".", cx);
  if (!record) return say(view, "This pull request has no worktree now.", cx);
  const number = view.where.number;
  view.runs("Start an agent in the worktree", async (cx) => {
    const failed = (message) => {
      cx.write_to_clipboard(sanitize(text));
      return { ok: false, message: message + " The text is in the clipboard." };
    };
    const started = await callHc(startArgs({ number, worktree: record.dir }), 90000), address = started.data?.address;
    if (!started.ok || !address) return failed("The agent did not start: " + started.message + ".");
    // With no task, wait ends when the agent says its first word: it is ready, or it asks something.
    const { data, message } = await callHc(["wait", address, "--timeout", String(READY_S), "--json"], (READY_S + 30) * 1000);
    if (data?.reason !== "status" || BUSY.has(data.status) || data.status === "error") {
      if (data?.reason !== "exit") keep(view, address);
      return failed(address + (data?.status === "blocked" ? " waits for your answer." : data?.reason === "exit" ? " ended before it was ready." : data?.reason ? " is not ready." : " is not ready: " + message + "."));
    }
    await give(view, address, text, cx);
    return { ok: true };
  }, cx);
}

// ---- The worktree -------------------------------------------------------------

// True when the person removed the worktree by hand: the folder is not there, and git does not
// list it. Only the last part of the path is compared: git writes the real path, and nobody can
// ask for the real path of a folder that is gone.
async function isGone(record) {
  if ((await call("ls", ["-d", "--", record.dir])).code <= 0) return false; // Below 0, ls did not run.
  const known = await call("git", ["worktree", "list", "--porcelain", "-z"], { cwd: record.clone });
  const last = (path) => path.replace(/\/+$/, "").split("/").pop().toLowerCase();
  return known.code === 0 && !parseWorktrees(known.stdout).some((entry) => last(entry.path) === last(record.dir));
}

// Reads what is in the worktree. It runs when an agent stops, on Refresh, and before a removal.
async function readWork(s) {
  const record = recordOf(s), asked = ++s.asked;
  let work = null;
  if (record) {
    const root = await call("git", ["rev-parse", "--show-toplevel"], { cwd: record.dir });
    const state = await worktrees.state(record.dir, record.headOid);
    const diff = state.ok && state.changed ? await call("git", ["--no-optional-locks", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "HEAD", "--"], { cwd: record.dir, timeout: 60000 }) : null;
    work = { root: root.code === 0 ? root.stdout.replace(/\n$/, "") : null, state, gone: !state.ok && await isGone(record), rows: state.ok ? rowsOf(state, diff) : [] };
  }
  if (asked === s.asked) s.work = work;
  return work;
}

// The rows of the Changes tab: [text, color]. The text is cut here, and made printable when the
// list draws it: that is slow, and the engine stops a long run.
function rowsOf(state, diff) {
  const cut = (text) => text.slice(0, MAX_TEXT + 1);
  const rows = [], more = (list) => { if (list.length > MAX_ROWS) rows.push([number(list.length - MAX_ROWS) + (list.length >= MAX_LIST ? "+" : "") + " more", "dim"]); };
  if (state.changed) rows.push([plural(state.changed, "changed file"), "muted"], ...state.files.slice(0, MAX_ROWS).map((file) => [file.state.padEnd(3) + cut(file.path), "foreground"]));
  more(state.files);
  if (state.unpushed) rows.push([plural(state.unpushed, "commit") + " not pushed", "muted"], ...state.commits.slice(0, MAX_ROWS).map((commit) => [cut(commit.sha + " " + commit.subject), "foreground"]));
  more(state.commits);
  if (!diff) return rows;
  rows.push(["", "dim"]);
  if (diff.code !== 0) return [...rows, ["Git did not give the diff: " + lineOf(diff), "ansi1"]];
  const text = diff.stdout.slice(0, MAX_DIFF_CHARS);
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n", MAX_DIFF_LINES + 1);
  const long = lines.length > MAX_DIFF_LINES || diff.stdout.length > MAX_DIFF_CHARS;
  if (state.files.some((file) => file.state === "??")) rows.push(["The diff does not have the new files (??).", "dim"]);
  for (const line of lines.slice(0, MAX_DIFF_LINES)) rows.push([cut(cut(line).replaceAll("\t", "    ")), line.startsWith("diff ") ? "accent" : line.startsWith("@@") ? "dim" : line[0] === "+" ? "ansi2" : line[0] === "-" ? "ansi1" : "foreground"]);
  if (long) rows.push(["The diff is long: this shows its first " + number(Math.min(lines.length, MAX_DIFF_LINES)) + " lines.", "blocked"]);
  return rows;
}

const isDirty = (work) => Boolean(work?.state.ok && (work.state.changed || work.state.unpushed));

// The terminal of the review. An old record can name a terminal that has another task now, so
// it counts only when it started in the worktree.
const reviewer = (record, work) => live().find((terminal) => terminal.address === record.terminal && inside(dirsOf(record, work), terminal.cwd));

// Each reason to leave the worktree alone, as far as Herdr can see now.
function reasonsToKeep(record, work) {
  const reasons = [], state = work?.state;
  if (work?.gone) reasons.push("The folder does not exist now.");
  else if (!state?.ok) reasons.push("Git did not give its state: " + clean(state?.message, 300));
  if (state?.changed) reasons.push(plural(state.changed, "file") + (state.changed === 1 ? " has" : " have") + " changes that are not committed.");
  if (state?.unpushed) reasons.push(plural(state.unpushed, "commit") + (state.unpushed === 1 ? " is" : " are") + " not pushed.");
  if (state?.locked) reasons.push("The worktree is locked.");
  const agent = reviewer(record, work), status = agent && statusOf(agent);
  if (BUSY.has(status)) reasons.push("The agent in " + agent.address + (status === "working" ? " works." : " waits for your answer."));
  for (const terminal of live()) if (terminal.address !== agent?.address && isIn(terminal, dirsOf(record, work))) reasons.push("The terminal " + terminal.address + " is in this folder.");
  return reasons;
}

function askRemove(view, cx) {
  const s = own(view), record = recordOf(s);
  if (s.removing) return;
  if (!record) return say(view, "This pull request has no worktree now.", cx);
  s.removing = true;
  s.refusal = null;
  cx.notify();
  spawn(view, cx, async (cx) => {
    let work;
    try { work = await readWork(s); } finally { s.removing = false; }
    if (own(view) !== s) return; // The pane shows another pull request now.
    if (work?.gone) return; // The banner offers to forget it.
    const reasons = reasonsToKeep(record, work);
    if (reasons.length) { s.refusal = reasons; return; }
    // A question that came meanwhile must not change under the pointer.
    if (view.confirm || view.busy) return say(view, "Answer the other question first, then press Remove worktree again.", cx);
    view.ask("Remove the worktree " + clean(record.dir) + "? " + (reviewer(record, work) ? "This ends the review terminal " + record.terminal + ". " : "") + "Git also deletes the ignored files in it, for example .env or build output.", "Remove the worktree", () => remove(s, record), cx, { local: true });
  });
}

// Deletes the record only. The folder can be back since the last look, so it is looked for again.
function forget(view, cx) {
  const s = own(view), record = recordOf(s);
  spawn(view, cx, async () => {
    const work = await readWork(s);
    if (!work?.gone || JSON.stringify(recordOf(s)) !== JSON.stringify(record)) return;
    setShared("pr.worktree:" + s.key, null);
    s.work = s.turns = null;
  });
}

// Runs after Confirm only. The question can be old, so each reason is looked for again before
// the terminal ends. worktree.js reads the state one more time.
async function remove(s, record) {
  const refuse = (reasons) => { s.refusal = reasons; return { ok: false, message: "The worktree was not removed." }; };
  const same = () => JSON.stringify(recordOf(s)) === JSON.stringify(record);
  const work = await readWork(s);
  if (!same()) return refuse(["The worktree of this pull request changed. Look at it again."]);
  const reasons = reasonsToKeep(record, work);
  if (reasons.length) return refuse(reasons);
  if (reviewer(record, work)) {
    const ended = await callHc(["kill", record.terminal, "--json"], 60000);
    if (!ended.ok && ended.kind !== "not_found") return refuse(["The review terminal " + record.terminal + " did not end: " + ended.message]);
    if (ended.data?.state === "live") return refuse(["The review terminal " + record.terminal + " did not end."]);
  }
  const removed = await worktrees.remove(record.dir, record.clone, record.headOid);
  if (!removed.ok) return refuse([clean(removed.message, 300)]);
  if (same()) setShared("pr.worktree:" + s.key, null);
  s.refusal = s.work = s.turns = null;
  return { ok: true };
}

// ---- Drawing ------------------------------------------------------------------

const strip = (t, color) => h_flex().flex_none().min_h(34).px(10).py(5).gap(8).items_center().border_b(1).border_color(t.border).bg(t[color] + "18").text_size(12);
const line = (t, text, color = "dim") => div().flex_none().px(10).py(5).text_size(11.5).text_color(t[color]).child(text);
const grow = () => div().flex_1().min_w(0);

function openTab(view, id, cx) {
  view.view = id;
  cx.notify();
}

function changesButton(view, t, work, id) {
  return work?.rows.length && view.view !== CHANGES ? [view.button(t, id, "Show changes", (cx) => openTab(view, CHANGES, cx))] : [];
}

function banner(view, t) {
  if (!view.where) return null;
  const s = own(view), record = recordOf(s), parts = [];
  if (s.refusal) {
    const files = s.work?.state.files ?? [];
    parts.push(strip(t, "ansi1")
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().font_semibold().child("Herdr did not remove " + (record ? baseName(record.dir) : "the worktree") + "."))
        .children(s.refusal.slice(0, 10).map((reason) => div().child(reason)))
        .children(files.slice(0, 5).map((file) => div().truncate().text_color(t.muted).child(clean(file.path)))))
      .children(changesButton(view, t, s.work, "ship-refusal-changes"))
      .child(view.button(t, "ship-refusal-again", "Try again", (cx) => askRemove(view, cx)))
      .child(view.button(t, "ship-refusal-keep", "Keep worktree", (cx) => { s.refusal = null; if (s.sent) s.sent.kept = true; cx.notify(); }, { primary: true })));
  }
  if (s.sent) {
    const offer = record && !s.sent.kept && !s.refusal && !s.work?.gone;
    parts.push(strip(t, "ansi2")
      .child(grow().text_color(t.ansi2).child("✓ " + SENT[s.sent.event] + "."))
      .when(Boolean(offer), (el) => el.child(div().min_w(0).truncate().text_color(t.muted).child("Worktree " + baseName(record.dir)))
        .child(view.button(t, "ship-keep", "Keep", (cx) => { s.sent.kept = true; cx.notify(); }))
        .child(view.button(t, "ship-remove", s.removing ? "Reads the worktree…" : "Remove worktree", (cx) => askRemove(view, cx), { off: s.removing })))
      .child(view.button(t, "ship-queue", "Open the queue", () => { run("mod.open", { name: "queue" }); }))
      .when(!offer, (el) => el.child(view.button(t, "ship-close", "Close", (cx) => { s.sent = null; cx.notify(); }))));
  }
  if (record && s.work && !s.refusal) {
    const { state } = s.work;
    if (s.work.gone) parts.push(strip(t, "blocked").child(grow().child("The worktree " + baseName(record.dir) + " does not exist now.")).child(view.button(t, "ship-forget", "Forget this worktree", (cx) => forget(view, cx))));
    else if (!state.ok) parts.push(strip(t, "blocked").child(grow().child("Git did not give the state of the worktree: " + clean(state.message, 300))));
    else if (isDirty(s.work)) {
      const what = [state.changed ? plural(state.changed, "file") + " changed" : "", state.unpushed ? plural(state.unpushed, "commit") : ""].filter(Boolean).join(" and ");
      parts.push(strip(t, "blocked").child(grow().child(what + " in the worktree, not pushed")).children(changesButton(view, t, s.work, "ship-show-changes")));
    }
  }
  return parts.length ? v_flex().flex_none().children(parts) : null;
}

function checksLabel(view) {
  const { checks } = own(view), failed = checks?.list?.filter((check) => check.state === "failed").length;
  if (failed) return "Checks · " + failed + (checks.more ? "+" : "") + " failed";
  // Before the first read, GitHub said only if one failed.
  return !checks?.list && ["FAILURE", "ERROR"].includes(view.pr.checks) ? "Checks · failed" : "Checks";
}

function checksTab(view, t) {
  const s = own(view), checks = s.checks, check = pickedCheck(s);
  // A tab has no hook for "opened". A new id for each commit gives the event again.
  return v_flex().id("ship-checks-" + view.pr.headOid).flex_1().min_h(60)
    .on_size_change((_size, cx) => openChecks(view, cx))
    .when(Boolean(checks?.error), (el) => el.child(line(t, "GitHub did not give the checks: " + checks.error + " Press Refresh.", "ansi1")))
    .when(Boolean(checks?.answered && checks.answered !== checks.oid), (el) => el.child(line(t, "The pull request has a newer commit. Press Refresh.", "blocked")))
    .when(!checks?.list && !checks?.error, (el) => el.child(line(t, "Reading the checks…")))
    .children(checks?.list ? [check ? checkDetail(view, t, s, check) : checkList(view, t, checks)] : []);
}

function checkList(view, t, checks) {
  return v_flex().flex_1().min_h(0)
    .when(!checks.list.length, (el) => el.child(line(t, "This commit has no checks.")))
    .child(v_flex().id("ship-check-list").flex_1().min_h(0).overflow_y_scrollbar().children(checks.list.map((check, index) => {
      const [mark, color, word] = CHECK[check.state];
      return h_flex().id("ship-check-" + index).flex_none().h(32).px(10).gap(10).items_center().border_b(1).border_color(t.border).cursor_pointer().hover((el) => el.bg(t.hover))
        .on_click((_e, cx) => pick(view, check, cx))
        .child(div().flex_none().w(14).font_bold().text_color(t[color]).child(mark))
        .child(grow().truncate().child(check.name))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(word));
    })))
    .when(checks.more > 0, (el) => el.child(line(t, number(checks.more) + " more checks are on GitHub only.", "blocked")));
}

function checkDetail(view, t, s, check) {
  const [mark, color] = CHECK[check.state], log = s.logs.get(check.id);
  return v_flex().flex_1().min_h(0)
    .child(strip(t, color)
      .child(view.button(t, "ship-back", "All checks", (cx) => pick(view, null, cx)))
      .child(grow().truncate().font_semibold().text_color(t[color]).child(mark + " " + check.name))
      .when(Boolean(check.url), (el) => el.child(view.button(t, "ship-link", check.hasLog ? "Full log" : "Open the check", (cx) => cx.open_url(check.url))))
      .when(Boolean(log?.ok), (el) => el.child(view.button(t, "ship-send", "Send to an agent", (cx) => { s.choosing = !s.choosing; cx.notify(); }, { primary: true }))))
    .children(s.choosing && log?.ok ? [chooser(view, t, s, check, log)] : [])
    .children(log?.ok ? [logBox(t, log)] : [line(t, log?.reading ? "Reading the log…" : log ? log.message && clean(log.message, 300) : check.state === "failed" ? "This check has no log that Herdr can read." : "Herdr shows the log of a failed check only.")]);
}

function logBox(t, log) {
  return div().flex_1().min_h(0).relative()
    .child(v_flex().id("ship-log").absolute().inset_0().overflow_y_scroll().px(10).py(8).bg(t.chrome).font_family(mono()).text_size(12)
      .child(div().flex_none().text_color(t.dim).child("--- last " + log.lines.length + " of " + number(log.total) + (log.total >= 200000 ? "+" : "") + " lines" + (log.step ? " of " + clean(log.step) : "") + " ---"))
      .children(log.lines.map((item) => div().flex_none().w_full().whitespace_normal().text_color(item.error ? t.ansi1 : t.foreground).child(item.text.replaceAll("\t", "    ") || " "))))
    .child(Scrollbar.vertical("ship-log").absolute().inset_0());
}

// The agents that can get the log. Nothing is sent: the person presses Enter in the terminal.
function chooser(view, t, s, check, log) {
  const text = () => logBlock(view.pr, check, log.lines), found = candidates(view, s);
  const entry = (id, title, about, action) => v_flex().id(id).flex_none().px(12).py(7).gap(2).border_b(1).border_color(t.border).cursor_pointer().hover((el) => el.bg(t.hover))
    .on_click((_e, cx) => action(cx))
    .child(div().truncate().font_semibold().child(title)).child(div().truncate().text_size(11.5).text_color(t.muted).child(about));
  return v_flex().id("ship-agents").flex_none().max_h(220).overflow_y_scroll().bg(t.popover).border_b(1).border_color(t.accent).text_size(12.5)
    .children(found.map((agent) => entry("ship-agent-" + agent.address, clean(agent.name || "Agent", 80) + " · " + agent.address, agent.status + " · " + (agent.worktree ? "in this worktree" : "in the folder of this tab"), (cx) => sendTo(view, s, agent.address, text(), cx))))
    .children(recordOf(s) ? [entry("ship-new-agent", "New agent in this worktree", "Starts with no earlier context.", (cx) => startAgent(view, s, text(), cx))]
      : found.length ? [] : [line(t, "No agent is in the folder of this pull request. Start a review with an agent first: it makes a worktree.")]);
}

function changesTab(view, t) {
  const rows = own(view).work?.rows ?? [], size = Math.max(9, settings().font_size - 1), height = Math.ceil(size * 1.45);
  const longest = rows.reduce((most, [text]) => Math.max(most, text.length), 0);
  return v_flex().flex_1().min_h(60)
    .when(!rows.length, (el) => el.child(line(t, "The worktree has no changes.")))
    .child(div().flex_1().min_h(0).relative().font_family(mono()).text_size(size)
      .child(div().id("ship-diff-x").size_full().overflow_x_scrollbar().child(div().w_full().min_w(longest * size * 0.64 + 32).h_full()
        .child(v_virtual_list("ship-diff", rows.length, height, (index) => "c" + index, (range) => rows.slice(range.start, range.end).map(([text, color]) =>
          h_flex().w_full().h(height).flex_none().px(10).items_center().child(div().whitespace_nowrap().text_color(t[color]).child(clean(text) || " ")))).size_full()))));
}

// The start of a comment: a press on it shows all of it. All drafts are drawn in one run.
function startOf(body) {
  const lines = body.slice(0, MAX_DRAFT).split("\n", MAX_DRAFT_LINES + 1), shown = lines.slice(0, MAX_DRAFT_LINES);
  return body.length > MAX_DRAFT || lines.length > MAX_DRAFT_LINES ? [...shown, "…"] : shown;
}

function submitTab(view, t) {
  const ready = view.drafts.filter(isReady), stay = view.drafts.length - ready.length, why = view.blocked("COMMENT");
  // With a line or a thread selected, the text in the box is a comment, not the summary.
  const taken = view.sel?.kind === "lines", typed = taken ? "" : view.text(), summary = view.summary();
  return div().flex_1().min_h(60).relative()
    .child(v_flex().id("ship-submit-view").absolute().inset_0().overflow_y_scroll().p(12).gap(10).text_size(12.5)
      .child(div().flex_none().text_size(14).font_semibold().child("Submit the review of #" + view.pr.number))
      .child(taken ? h_flex().flex_none().gap(8).items_center().child(div().text_color(t.muted).child("The box belongs to the selected lines now.")).child(view.button(t, "ship-summary", "Use it for the summary", (cx) => view.select(null, cx)))
        : view.composer(t, "The summary of your review."))
      .when(Boolean(summary) && summary !== typed, (el) => el.child(v_flex().flex_none().px(10).py(8).gap(2).rounded(8).border_1().border_color(t.border).bg(t.surface)
        .child(div().text_color(t.muted).child("The full summary:"))
        .children(summary.slice(0, 8000).split("\n", MAX_ROWS).map((text) => div().whitespace_normal().child(clean(text) || " ")))))
      .child(div().flex_none().text_color(t.muted).child(ready.length ? plural(ready.length, "comment") + (ready.length === 1 ? " goes" : " go") + " on lines of the diff:" : "No comment goes on a line of the diff."))
      .children(ready.slice(0, MAX_DRAFTS).map((draft) => v_flex().id("ship-draft-" + draft.id).flex_none().px(10).py(6).gap(2).rounded(8).border_1().border_color(t.border).bg(t.surface).cursor_pointer().hover((el) => el.bg(t.hover))
        .on_click((_e, cx) => { view.view = "files"; view.select({ kind: "draft", id: draft.id }, cx); view.goToItem(itemKey({ kind: "draft", draft }), cx); })
        .child(div().truncate().text_color(t.muted).child(clean(draft.path, 200) + " " + targetLabel(draft)))
        .children(startOf(draft.body).map((text) => div().whitespace_normal().child(clean(text) || " ")))))
      .when(ready.length > MAX_DRAFTS, (el) => el.child(div().flex_none().text_color(t.dim).child(number(ready.length - MAX_DRAFTS) + (ready.length === MAX_DRAFTS + 1 ? " more comment goes" : " more comments go") + " with the review.")))
      .when(stay > 0, (el) => el.child(div().flex_none().text_color(t.blocked).child(plural(stay, "proposed finding") + (stay === 1 ? " stays" : " stay") + " here. Only accepted findings go to GitHub.")))
      .child(h_flex().flex_none().gap(8).children(EVENTS.map(([event, label]) => view.button(t, "ship-event-" + event, label, (cx) => view.submit(event, cx), { dim: Boolean(view.blocked(event)) }))))
      .when(Boolean(why), (el) => el.child(div().flex_none().text_color(t.dim).child(why))))
    .child(Scrollbar.vertical("ship-submit-view").absolute().inset_0());
}

const open = (view) => Boolean(view.where) && ["OPEN", "DRAFT"].includes(view.pr.state);

export default {
  id: "ship",
  tabs: [
    { id: CHECKS, label: checksLabel, shown: (view) => Boolean(view.where), render: checksTab },
    { id: SUBMIT, label: () => "Submit", shown: open, render: submitTab },
    { id: CHANGES, label: () => "Changes", shown: (view) => Boolean(view.where) && view.view === CHANGES, render: changesTab },
  ],
  banner,
  headerActions: (view, t) => (open(view) && view.view !== SUBMIT ? [view.button(t, "ship-open-submit", "Submit review…", (cx) => openTab(view, SUBMIT, cx))] : []),

  shown(view, cx) {
    if (!view.where) return;
    const s = own(view);
    s.refusal = null; // Its reasons can be old now.
    stopped(s);
    spawn(view, cx, () => readWork(s));
    // Checks that nobody opened are not read: the tab reads them when it opens.
    if (s.checks || view.view === CHECKS) spawn(view, cx, (cx) => readChecks(view, cx));
  },

  submitted(view, event, cx) {
    const s = own(view);
    setShared("queue.stale", Date.now());
    run("queue.refresh");
    s.sent = { event, kept: false };
    s.refusal = null;
    if (view.view === SUBMIT) view.view = "files";
    cx.notify();
  },

  // Looks at the terminals only. git is read when an agent stopped.
  tick(view, cx) {
    if (!view.where) return;
    const s = own(view);
    if (stopped(s)) spawn(view, cx, () => readWork(s));
  },
};
