// The pull request of the session, beside its agent: the description, the comments
// and the diff, with replies, a review, and "Send to agent" for a selected block.
//
// Opens as a pane ("pane.split" with mod "pr"). It finds the agent terminal in its
// tab, asks gh for the pull request of the branch in that folder, and shows it.
// A branch with no pull request shows its changes from git (local.js).
// The logic is in diff.js, review.js, context.js and github.js, which have tests.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, Scrollbar, TextView, TextareaState, Textarea, InputState, Input, VirtualListScrollHandle } from "gpui-base";
import { openOverlay, exec, theme, settings, props, panes, focused, agents, run, notify, nextCommand, checking, window } from "herdr";
import { parseDiff, isLine } from "./diff.js";
import { layoutItems, visibleLayout, itemKey, commentTarget, targetLabel, timeline } from "./review.js";
import { linesBlock, threadBlock, commentBlock, reviewBlock, descriptionBlock, draftBlock, textBlock } from "./context.js";
import { createGithub, diffKey } from "./github.js";
import { createLocal } from "./local.js";

const STALE_MS = 120000;   // A pull request in the shown tab of an active window is read again after this long.
const LOCAL_STALE_MS = 30000;
const TICK_MS = 15000;
const MAX_CARDS = 100;     // The conversation shows the newest entries.
const MAX_LINE = 1000;     // A longer line of the diff is cut on screen. The popup of the line shows all of it.
const PEEK_MS = 2000;      // The pointer rests this long on a line that does not fit, then the popup opens.
const PEEK_HEAD = 30;      // The height of the header of that popup.
const DRAG_CLICK_MS = 250;  // The click that Herdr sends at the end of a drag comes in less than this.
const SCROLLBAR = 12;       // The part of the box of the diff where its scrollbars are.
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

// The screen when there is no pull request to show: reason -> [what, what to do].
const EMPTY = {
  "no-terminal": ["No terminal in this tab.", "Open this pane beside an agent or a shell, then press Refresh."],
  "no-git": ["This folder is not a git repository.", "Go to a repository in the terminal, then press Refresh."],
  "no-dir": ["The folder of this terminal does not exist.", "Open this pane beside a terminal in a folder that exists."],
  "no-pr": ["This branch has no pull request.", "In the terminal, check out the branch of the pull request, or open one with: gh pr create"],
  "no-remote": ["This repository has no GitHub remote.", ""],
  "auth": ["The GitHub CLI is not signed in.", "Run in a terminal: gh auth login"],
  "no-gh": ["The GitHub CLI (gh) did not start.", "Install it from https://cli.github.com, then press Refresh."],
  "error": ["GitHub did not give the pull request.", ""],
};
const LOCAL_REASONS = new Set(["no-pr", "no-remote", "auth", "no-gh", "error"]);
const NO_PR = {
  "no-pr": "None. Open one with: gh pr create",
  "no-remote": "None. This repository has no GitHub remote.",
  "auth": "Not known. Run in a terminal: gh auth login",
  "no-gh": "Not known. The GitHub CLI (gh) did not start.",
  "error": "Not known. GitHub did not answer.",
};
const LOCAL_ONLY_OFF = new Set(["resolve", "submit", "approve", "request_changes", "confirm"]);
const FILE_STATUS = { M: ["Modified", "ansi3"], A: ["Added", "ansi2"], D: ["Deleted", "ansi1"], R: ["Renamed", "ansi4"] };
const STATE = { OPEN: ["Open", "ansi2"], DRAFT: ["Draft", "muted"], MERGED: ["Merged", "ansi5"], CLOSED: ["Closed", "ansi1"] };
const DECISION = { APPROVED: ["Approved", "ansi2"], CHANGES_REQUESTED: ["Changes requested", "ansi1"], REVIEW_REQUIRED: ["Review required", "blocked"] };
const CHECKS = { SUCCESS: ["Checks pass", "ansi2"], FAILURE: ["Checks fail", "ansi1"], ERROR: ["Checks fail", "ansi1"], PENDING: ["Checks run", "blocked"], EXPECTED: ["Checks run", "blocked"] };
const REVIEW = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes", COMMENTED: "reviewed", DISMISSED: "review dismissed" };
const EVENTS = { COMMENT: "Submit the review", APPROVE: "Approve", REQUEST_CHANGES: "Request changes" };

const rowHeight = (size) => Math.ceil(size * 1.8);
const charWidth = (size) => size * 0.64;
// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => {
  const parts = text.split("\t"), last = parts.pop();
  return parts.map((part) => part.padEnd(part.length - part.length % 4 + 4)).join("") + last;
};
// Code can hold a control character (an escape sequence in a test, a form feed): it shows as a dot.
const printable = (text) => untab(text).replace(/\p{Cc}/gu, "·");
// The columns that a line takes on screen, with every tab at its full four.
const columns = (text) => Math.min(text.length, MAX_LINE) + (text.includes("\t") ? 3 * (text.split("\t").length - 1) : 0);
// A cut in the middle of an emoji leaves half of it, and Herdr throws on a text with that.
const cut = (text, most) => text.slice(0, most).replace(/\p{Cs}$/u, "");
const firstLine = (text) => cut(text.trim().split("\n")[0], 160);
const when = (iso) => (iso ? iso.slice(0, 10) + " " + iso.slice(11, 16) : "");
const quote = (text) => "“" + (text.length > 80 ? cut(text, 80) + "…" : text) + "”";
const machineOf = (terminal) => (terminal?.includes("/") ? terminal.split("/")[0] : null);

// The pr pane that the person used last. A command ("pr.send", a key of keys.json) goes
// to every pr pane on screen; with two in one tab, only this one acts on it.
let latest = null;

export default class PullRequest extends View {
  init(_props, cx) {
    this.github = createGithub((args, options) => exec("gh", args, options));
    this.local = createLocal((command, args, options) => exec(command, args, options));
    this.phase = "loading";       // "loading" | "ready" | "empty"
    this.empty = null;            // { reason, message } in phase "empty"
    this.pr = null;
    this.diff = parseDiff("");
    this.diffText = null;
    this.full = layoutItems(this.diff, [], []);
    this.layout = visibleLayout(this.full, this.diff, () => true, () => false);
    this.open = new Set();        // the paths of the files whose rows are shown
    this.query = "";              // what the search box holds, in lower case
    this.only = null;             // a key of FILE_STATUS: only the files with this status
    this.longest = 0;
    this.entries = [];
    this.drafts = [];
    this.view = "conversation";   // "conversation" | "files"
    this.sel = null;              // { kind: "lines", a, b } | { kind: "thread" | "draft" | "entry", id }: item and entry keys
    this.picked = null;           // text selected with the pointer in a comment
    this.confirm = null;          // { label, action }: a public write that waits for "Confirm"
    this.busy = null;             // the label of the write that runs
    this.note = null;             // { text, error }
    this.loading = false;
    this.again = null;            // "reuse" | "fresh": a load that was asked for while another one ran
    this.typing = false;
    this.drag = null;             // { key, moved }: the left button is down on a line of the diff
    this.dragEnd = 0;             // when the last drag ended: the click that ends it is not a click
    this.shift = false;           // Shift is down, as the last press or key change said
    this.rest = null;             // { key, event, at }: the pointer is on this line since then
    this.resting = false;         // the timer of the rest runs
    this.peek = null;             // { key, text, label, top | bottom, max }: the popup with a whole line
    this.serial = 0;
    this.focus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.input = TextareaState.new({ placeholder: "Write here…", rows: 3 });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    // "Confirm" is for the text that the question showed, so other text takes the question away.
    this.input.on("change", (_e, cx) => {
      if (!this.confirm) return;
      this.confirm = null;
      this.note = { text: "The text changed. Press the button again.", error: true };
      cx.notify();
    });
    this.search = InputState.new({ placeholder: "Search files…" });
    this.search.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.search.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.search.on("change", (_e, cx) => {
      this.query = this.search.value().trim().toLowerCase();
      if (this.pr) this.relayout();
      cx.notify();
    });
    const given = props() ?? {};
    const [owner, name] = String(given.repo ?? "").split("/");
    this.fixed = owner && name && Number.isInteger(given.number) ? { host: given.host ?? "github.com", owner, name, number: given.number } : null;
    // Herdr does not tell a pane mod which pane it is in. A terminal in the props says
    // it. Without one, the pane is in the shown tab when a person opens it. After a
    // reload of the mod it can be in a tab that is not shown: then the tab is the only
    // one with a pr pane, or it is not known until the person uses the pane (see touch).
    const all = panes(), shown = focused()?.tab, tabs = [...new Set(all.filter((pane) => pane.mod === "pr").map((pane) => pane.tab))];
    this.bound = Boolean(given.terminal);
    this.tab = (given.terminal && all.find((pane) => pane.terminal === given.terminal)?.tab) || (tabs.includes(shown) || !tabs.length ? shown : tabs.length === 1 ? tabs[0] : null) || null;
    latest = this;
    this.terminal = given.terminal ?? this.findTerminal();
    if (checking()) return;
    cx.spawn((cx) => this.load(cx));
    cx.spawn(async (cx) => { for (;;) { const command = await nextCommand(); if (this.owns()) this.act(command, cx); cx.notify(); } });
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
  }

  // ---- The pull request -------------------------------------------------------

  // The agent of the tab, else its first terminal.
  findTerminal() {
    const here = panes().filter((pane) => pane.tab === this.tab && pane.terminal);
    return (here.find((pane) => pane.status) ?? here[0])?.terminal ?? null;
  }

  termPane() {
    return (this.terminal && panes().find((pane) => pane.terminal === this.terminal)) || null;
  }

  // The person used this pane: it is the one that acts on commands, and the pane with
  // the focus is this one, which says for sure which tab it is in.
  touch(cx) {
    latest = this;
    if (this.bound) return;
    const now = focused(), mine = panes().find((pane) => pane.pane === now?.pane && pane.mod === "pr");
    if (!mine) return;
    this.bound = true;
    if (mine.tab === this.tab) return;
    this.tab = mine.tab;
    this.terminal = this.findTerminal();
    this.where = null;
    this.reload(cx, false);
  }

  // See "latest". One pr pane in the shown tab needs no rule.
  owns() {
    const tab = focused()?.tab;
    return latest === this || panes().filter((pane) => pane.mod === "pr" && pane.tab === tab).length < 2;
  }

  // quiet: the screen stays while gh works. reuse: nothing says that the branch or
  // the commit changed, so the lookup of the pull request and its diff are kept.
  async load(cx, quiet = false, reuse = false) {
    // One load at a time. A load that is asked for meanwhile runs after this one: a
    // write that ended during it must show.
    if (this.loading) { this.again = reuse && this.again !== "fresh" ? "reuse" : "fresh"; return; }
    this.loading = true;
    if (!quiet) { this.phase = "loading"; this.note = null; }
    cx.notify();
    try {
      const on = machineOf(this.terminal);
      let where = this.fixed;
      if (!where) {
        if (!this.termPane()) this.terminal = this.findTerminal();
        const pane = this.termPane();
        if (!pane?.cwd) return this.fail("no-terminal", "", quiet);
        const unmoved = reuse && this.seen?.cwd === pane.cwd && this.seen?.branch === pane.branch;
        this.seen = { cwd: pane.cwd, branch: pane.branch };
        if (unmoved && this.pr?.local && Date.now() - (this.askedAt ?? 0) < STALE_MS) return await this.loadLocal(pane.cwd, on, this.pr.why, quiet);
        if (!unmoved || !this.where) {
          this.where = null;
          this.askedAt = Date.now();
          const found = await this.github.resolve(pane.cwd, on);
          if (!found.ok) {
            if (await this.gone(found.reason, pane.cwd, on)) return this.fail("no-dir", found.message, quiet);
            return await this.loadLocal(pane.cwd, on, found, quiet);
          }
          this.where = found.where;
        }
        where = this.where;
      }
      const shown = this.pr && this.pr.host === where.host && this.pr.repo === where.owner + "/" + where.name && this.pr.number === where.number;
      const known = reuse && shown && this.diffText !== null ? { key: diffKey(this.pr), diff: this.diffText } : undefined;
      const loaded = await this.github.load(where, { on }, known);
      if (!loaded.ok) return this.fail(loaded.reason, loaded.message, quiet);
      this.show(loaded);
    } catch (error) {
      this.fail("error", String(error?.message ?? error), quiet);
    } finally {
      this.loading = false;
      this.loadedAt = Date.now();
      cx.notify();
    }
    const again = this.again;
    this.again = null;
    if (again) await this.load(cx, Boolean(this.pr), again === "reuse");
  }

  async loadLocal(cwd, on, why, quiet) {
    const keepsPullRequest = quiet && this.pr && !this.pr.local && (why.reason === "error" || why.reason === "no-gh");
    const loaded = LOCAL_REASONS.has(why.reason) && !keepsPullRequest ? await this.local.load(cwd, on) : null;
    if (!loaded?.ok) return this.fail(why.reason, why.message, quiet);
    const local = loaded.local;
    this.show({
      pr: { ...local, local: true, why: { reason: why.reason, message: why.message }, host: "local", repo: local.cwd, number: 0, title: local.branch, body: "", author: "", head: local.branch, base: local.base ?? "HEAD", comments: [], reviews: [], threads: [], more: false },
      diff: loaded.diff, diffMessage: null,
    });
  }

  // From a click, a key or the timer: their cx ends with them, so the work gets its own.
  reload(cx, reuse) {
    cx.spawn((cx) => this.load(cx, Boolean(this.pr), reuse));
  }

  // The person asked for it: the last message goes, and everything is read again.
  refresh(cx) {
    this.note = null;
    this.reload(cx, false);
  }

  // gh says many things when its folder is not there (a worktree that was removed), so
  // the folder is asked for itself. Not after an answer that gh gives only from a folder.
  async gone(reason, cwd, on) {
    if (reason === "auth" || reason === "no-pr" || reason === "no-remote") return false;
    try { return (await exec("test", ["-d", cwd], { on })).code === 1; } catch { return false; }
  }

  // A refresh in the background that fails keeps the pull request on screen.
  fail(reason, message, quiet) {
    const same = this.pr && this.fixed;
    if (quiet && this.pr && (same || reason === "error" || reason === "no-gh")) { this.note = { text: "Refresh failed: " + message, error: true }; return; }
    this.phase = "empty";
    this.empty = { reason: EMPTY[reason] ? reason : "error", message };
    this.pr = null;
    this.sel = this.picked = this.confirm = this.rest = this.peek = null;
  }

  show({ pr, diff, diffMessage }) {
    const key = "drafts:" + pr.host + "/" + pr.repo + "#" + pr.number;
    this.drafts = readDrafts(key); // Each time: another pane on the same pull request can change them.
    if (key !== this.draftKey) {
      this.draftKey = key;
      this.sel = this.picked = this.confirm = null;
      this.diffText = undefined; // Not null: null is a diff that GitHub refused, and it must replace the last one.
      this.open = new Set();
      this.view = pr.local ? "files" : "conversation";
    }
    if (diff !== this.diffText) {
      this.diffText = diff;
      this.diff = parseDiff(diff ?? "");
      if (this.diff.files.length === 1) this.open.add(this.diff.files[0].path);
      this.digits = Math.max(3, String(this.diff.rows.reduce((most, row) => Math.max(most, row.new ?? 0, row.old ?? 0), 0)).length);
      if (this.sel?.kind === "lines") this.sel = null;
      this.rest = this.peek = null;
    }
    if (pr.local) Object.assign(pr, { changedFiles: this.diff.files.length, additions: this.diff.files.reduce((sum, file) => sum + file.add, 0), deletions: this.diff.files.reduce((sum, file) => sum + file.del, 0) });
    this.pr = pr;
    this.diffMessage = diffMessage;
    this.entries = timeline(pr);
    this.phase = "ready";
    this.relayout();
  }

  relayout() {
    // The search and the open files do not change the full layout, which is slow to make for
    // a long diff. Its parts are replaced, never changed in place.
    const made = [this.diff, this.pr.threads, this.drafts];
    if (!this.made || made.some((part, index) => part !== this.made[index])) this.full = layoutItems(...(this.made = made));
    const words = this.query.split(/\s+/).filter(Boolean);
    const passes = (file) => (!this.only || file.status === this.only) && words.every((word) => file.path.toLowerCase().includes(word));
    this.layout = visibleLayout(this.full, this.diff, passes, (file) => this.open.has(file.path));
    // The widest line on screen, in columns: enough room for it.
    this.longest = this.layout.items.reduce((most, row) => (isLine(row) ? Math.max(most, columns(row.text)) : most), 0);
    const sel = this.sel;
    const gone = sel && (sel.kind === "lines" ? !this.layout.at.has(sel.a) || !this.layout.at.has(sel.b)
      : sel.kind === "thread" ? !this.pr.threads.some((thread) => thread.id === sel.id)
      : sel.kind === "draft" ? !this.drafts.some((draft) => draft.id === sel.id)
      : sel.id !== "body" && !this.entries.some((entry) => entry.key === sel.id));
    if (this.peek && this.layout.at.get(this.peek.key) !== this.peek.index) this.peek = null; // Its line moved or left.
    if (gone) this.sel = this.confirm = null; // A question about a thing that is gone goes with it.
  }

  tick(cx) {
    const shown = window();
    if (shown?.visible === false || shown?.active === false) return;
    if (focused()?.tab !== this.tab) return; // The pane is in a tab that is not shown.
    if (this.loading || this.busy || this.confirm || this.typing) return;
    const pane = this.termPane();
    const moved = !this.fixed && pane && this.seen && (pane.cwd !== this.seen.cwd || pane.branch !== this.seen.branch);
    if (moved || Date.now() - (this.loadedAt ?? 0) > (this.pr?.local ? LOCAL_STALE_MS : STALE_MS)) this.reload(cx, true);
  }

  // ---- Files: open, closed, searched ------------------------------------------

  toggleFile(path, cx) {
    this.touch(cx);
    if (!this.open.delete(path)) this.open.add(path);
    this.relayout();
    cx.notify();
  }

  // Opens every file on screen, or closes all when one of them is open.
  toggleAll(cx) {
    this.touch(cx);
    const shown = this.layout.fileAt.map((index) => this.diff.files[this.layout.items[index].file].path);
    if (shown.some((path) => this.open.has(path))) this.open.clear(); else for (const path of shown) this.open.add(path);
    this.relayout();
    cx.notify();
  }

  toggleSelectedFile(cx) {
    const item = this.sel?.kind === "lines" ? this.layout.items[this.layout.at.get(this.sel.b)] : null;
    if (item) this.toggleFile(this.diff.files[item.file].path, cx);
  }

  showOnly(status, cx) {
    this.touch(cx);
    this.only = this.only === status ? null : status;
    this.relayout();
    cx.notify();
  }

  // ---- Selection --------------------------------------------------------------

  // The indexes in layout.items of a "lines" selection, low to high.
  range() {
    const a = this.layout.at.get(this.sel.a), b = this.layout.at.get(this.sel.b);
    return a <= b ? [a, b] : [b, a];
  }

  thread(id) { return this.pr.threads.find((thread) => thread.id === id); }

  select(sel, cx) {
    this.touch(cx);
    this.sel = sel;
    this.picked = this.confirm = this.note = null;
    cx.notify();
  }

  // A click on an item of the diff: that one line. The same line again: nothing selected.
  // With Shift: from the first line of the selection to this line.
  clickItem(key, cx) {
    if (this.drag?.moved || Date.now() - this.dragEnd < DRAG_CLICK_MS) return;
    const item = this.layout.items[this.layout.at.get(key)];
    if (!item) return;
    if (item.kind === "file") return this.toggleFile(this.diff.files[item.file].path, cx);
    if (item.kind === "thread") return this.select({ kind: "thread", id: item.thread.id }, cx);
    if (item.kind === "draft") return this.select({ kind: "draft", id: item.draft.id }, cx);
    const sel = this.sel;
    if (this.shift && sel?.kind === "lines") return this.select({ kind: "lines", a: sel.a, b: key }, cx);
    if (sel?.kind === "lines" && sel.a === key && sel.b === key) return this.select(null, cx);
    this.select({ kind: "lines", a: key, b: key }, cx);
  }

  // A right click on a file opens its menu (mods/pr-menu) at the pointer.
  fileMenu(path, cx) {
    this.touch(cx);
    if (!this.termPane()) this.terminal = this.findTerminal();
    openOverlay({ mod: "pr-menu", kind: "popup", width: 260, height: 90, props: { path, cwd: this.termPane()?.cwd ?? null, on: machineOf(this.terminal) } });
  }

  // The index in layout.items of the item under the pointer, from an event on the box
  // of the diff. Event positions are window px; the list counts in layout px. inside:
  // null when the pointer is not on an item (outside the box, or on a scrollbar).
  pointIndex(event, inside) {
    const at = event.local_position, box = event.bounds, count = this.layout.items.length;
    if (!at || !count) return null;
    const zoom = settings().zoom ?? 1, x = at.x / zoom, y = at.y / zoom;
    const index = Math.floor((y + this.scroll.offset().y) / rowHeight(settings().font_size));
    if (!inside) return Math.max(0, Math.min(count - 1, index));
    if (!box || x < 0 || y < 0 || x > box.width / zoom - SCROLLBAR || y > box.height / zoom - SCROLLBAR) return null;
    return index < count ? index : null;
  }

  // The left button goes down on a line: a drag can start. The line is selected by the
  // click (clickItem), not here, so a press that does not move is one click.
  press(event, cx) {
    this.unpeek(cx);
    this.shift = Boolean(event.modifiers?.shift);
    this.drag = null;
    const item = this.layout.items[this.pointIndex(event, true) ?? -1];
    if (!item || item.n === undefined || item.kind === "file" || this.shift) return;
    this.drag = { key: itemKey(item), moved: false };
  }

  // The pointer moves with the button down: the lines from the press to the pointer,
  // inside the file of the press. Near an edge of the list, the list scrolls by one line.
  dragTo(event, cx) {
    const drag = this.drag;
    if (!drag) return;
    const items = this.layout.items, from = this.layout.at.get(drag.key);
    // A release outside the window gives no event: the next move without the button ends it.
    if (event.pressed_button !== "left" || from === undefined) return this.release();
    let to = this.pointIndex(event, false);
    if (to === null) return;
    let low = from, high = from;
    while (low > 0 && items[low].kind !== "file") low--;
    if (low !== from) low++;
    while (high + 1 < items.length && items[high + 1].kind !== "file") high++;
    to = Math.max(low, Math.min(high, to));
    while (to !== from && items[to].n === undefined) to += to > from ? -1 : 1; // Not a thread or a draft.
    if (to === from && !drag.moved) return;
    drag.moved = true;
    const key = itemKey(items[to]);
    if (this.sel?.kind !== "lines" || this.sel.a !== drag.key || this.sel.b !== key) this.select({ kind: "lines", a: drag.key, b: key }, cx);
    const row = rowHeight(settings().font_size), y = event.local_position.y / (settings().zoom ?? 1);
    const view = this.scroll.viewport_size().height, top = Math.floor(this.scroll.offset().y / row);
    if (y < row && top > 0) this.scroll.scroll_to_item(top - 1, "top");
    else if (view > 0 && y > view - row && top + 1 < items.length) this.scroll.scroll_to_item(top + 1, "top");
  }

  release() {
    if (this.drag?.moved) this.dragEnd = Date.now();
    this.drag = null;
  }

  // ---- The whole text of a long line --------------------------------------------

  gutter(size) { return Math.ceil(this.digits * charWidth(size)) + 4; }

  // The pointer moves over the diff. One timer runs for a whole movement: each move only
  // sets the time again, and the timer waits for what is left.
  hover(event, cx) {
    const item = event.pressed_button ? null : this.layout.items[this.pointIndex(event, true) ?? -1];
    const key = item && isLine(item) ? itemKey(item) : null;
    // A button that is down here went down in the popup (its scrollbar): a press on the diff closes it.
    if (this.peek && (event.pressed_button || key === this.peek.key)) return;
    this.unpeek(cx);
    if (!key) return;
    this.rest = { key, event, at: Date.now() };
    if (!this.resting) this.waitRest(PEEK_MS, cx);
  }

  waitRest(ms, cx) {
    this.resting = true;
    cx.timer.after(ms, (cx) => {
      this.resting = false;
      if (!this.rest) return;
      const left = PEEK_MS - (Date.now() - this.rest.at);
      if (left > 0) this.waitRest(left, cx); else this.openPeek(cx);
    });
  }

  // The popup touches its line, so the pointer can go into it: below, or above when there is more room.
  openPeek(cx) {
    const { key, event } = this.rest;
    this.rest = null;
    const index = this.pointIndex(event, true), item = this.layout.items[index ?? -1];
    if (!item || itemKey(item) !== key) return; // The rows changed under the pointer.
    const size = settings().font_size, zoom = settings().zoom ?? 1, row = rowHeight(size);
    const width = event.bounds.width / zoom, height = event.bounds.height / zoom;
    // Text cannot be measured here. ASCII has the width of the code font, and each other
    // character counts as wide, in any language: some lines that just fit pass too.
    const wide = item.text.slice(0, MAX_LINE).replace(/[\t -~]/g, "").length;
    if (columns(item.text) * charWidth(size) + wide * (size - charWidth(size)) <= width - 2 * this.gutter(size) - 40) return;
    const least = PEEK_HEAD + row + 14; // The header and one line of text.
    const top = index * row - this.scroll.offset().y, under = height - top - row, below = under >= Math.max(least, Math.min(top, height * 0.4));
    this.peek = { key, index, text: item.text, label: this.diff.files[item.file].path + " " + targetLabel({ side: item.kind === "del" ? "LEFT" : "RIGHT", line: item.new ?? item.old }),
      ...(below ? { top: top + row } : { bottom: height - top }), max: Math.max(least, Math.min(below ? under : top, Math.max(120, height * 0.4))) };
    cx.notify();
  }

  unpeek(cx) {
    this.rest = null;
    if (!this.peek) return;
    this.peek = null;
    cx.notify();
  }

  // Shows items[index] if it is not on screen.
  reveal(index) {
    const top = index * rowHeight(settings().font_size), view = this.scroll.viewport_size().height, at = this.scroll.offset().y;
    if (view === 0 || top < at || top > at + view - 2 * rowHeight(settings().font_size)) this.scroll.scroll_to_item(index, "center");
  }

  // Moves the line selection by one item. extend keeps the first end.
  step(by, extend, cx) {
    const items = this.layout.items;
    if (!items.length) return;
    const from = this.sel?.kind === "lines" ? this.layout.at.get(this.sel.b) : by > 0 ? -1 : items.length;
    let to = from + by;
    while (items[to] && items[to].n === undefined) to += by; // Threads and drafts have their own keys.
    if (!items[to]) return;
    const key = itemKey(items[to]);
    this.view = "files";
    this.select({ kind: "lines", a: extend && this.sel?.kind === "lines" ? this.sel.a : key, b: key }, cx);
    this.reveal(to);
  }

  // Goes to the next or the previous thread (kind "thread") or file (kind "file") of the diff.
  jump(kind, by, cx) {
    if (kind === "thread") { for (const thread of this.pr.threads) this.open.add(thread.path); this.relayout(); }
    const places = kind === "thread" ? this.layout.threadAt : this.layout.fileAt;
    if (!places.length) return;
    const sel = this.sel;
    const here = sel?.kind === "lines" ? this.layout.at.get(sel.b) : sel?.kind === "thread" ? this.layout.at.get("t" + sel.id) ?? -1 : -1;
    const next = by > 0 ? places.find((index) => index > here) ?? places[0] : places.filter((index) => index < here).pop() ?? places[places.length - 1];
    this.goTo(next, cx);
  }

  goTo(index, cx) {
    const item = this.layout.items[index];
    if (!item) return;
    this.view = "files";
    this.select(item.kind === "thread" ? { kind: "thread", id: item.thread.id } : { kind: "lines", a: itemKey(item), b: itemKey(item) }, cx);
    this.scroll.scroll_to_item(index, "center");
  }

  // ---- Send to agent ----------------------------------------------------------

  // The selected thing as text for the agent, or null.
  block() {
    const pr = this.pr, sel = this.sel;
    if (!pr) return null;
    if (this.picked) return textBlock(pr, this.picked);
    if (!sel) return null;
    if (sel.kind === "lines") { const [a, b] = this.range(); return linesBlock(pr, this.diff, this.layout.items.slice(a, b + 1).filter((item) => item.n !== undefined)); }
    if (sel.kind === "thread") return threadBlock(pr, this.thread(sel.id));
    if (sel.kind === "draft") return draftBlock(pr, this.drafts.find((draft) => draft.id === sel.id));
    if (sel.id === "body") return descriptionBlock(pr);
    const entry = this.entries.find((entry) => entry.key === sel.id);
    return entry.kind === "comment" ? commentBlock(pr, entry.comment) : entry.kind === "review" ? reviewBlock(pr, entry.review) : threadBlock(pr, entry.thread);
  }

  // Puts the block in the input of the agent, without Enter. terminal.paste has no
  // target: it goes to the focused terminal, so pane.focus comes first.
  send(cx) {
    const text = this.block();
    if (!text) { this.note = { text: "Select a line, a comment or some text first.", error: true }; return cx.notify(); }
    if (!this.termPane()) this.terminal = this.findTerminal();
    const pane = this.termPane();
    const agent = agents().find((agent) => agent.address === this.terminal);
    const kept = !pane ? "this tab has no terminal" : pane.tab !== focused()?.tab ? "its pane is not shown" : agent?.status === "blocked" ? "the agent waits for your answer" : null;
    cx.write_to_clipboard(text);
    if (kept) {
      notify({ title: "Copied the block", body: "Not put in the input: " + kept + ".", level: "warning", timeout: 5000 });
      this.note = { text: "Copied. Not put in the input: " + kept + ".", error: true };
    } else {
      run("pane.focus", { terminal: this.terminal });
      run("terminal.paste");
      this.note = { text: "Put in the input of " + this.terminal + "." };
    }
    cx.notify();
  }

  // ---- Writes -----------------------------------------------------------------

  text() { return this.input.value().trim(); }

  // A public write: it runs after "Confirm". question is what the bar asks, label what the write is.
  ask(question, label, action, cx) {
    this.confirm = { question, label, action };
    this.note = null;
    cx.notify();
  }

  runConfirmed(cx) {
    const pending = this.confirm;
    if (!pending || this.busy) return;
    this.confirm = null;
    this.work(pending.label, pending.action, cx);
  }

  // Runs a write, shows how it ended, then reads the pull request again.
  work(label, action, cx) {
    if (this.busy) return;
    this.busy = label;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let result;
      try {
        result = await action();
      } catch (error) {
        result = { ok: false, message: String(error?.message ?? error) };
      }
      this.busy = null;
      this.note = result.ok ? { text: "Done: " + label } : { text: result.message, error: true };
      cx.notify();
      await this.load(cx, true, true);
    });
  }

  comment(cx) {
    const body = this.text(), pr = this.pr;
    if (!body) { this.note = { text: "Write the comment first.", error: true }; return cx.notify(); }
    this.ask("Post this comment on " + pr.repo + "#" + pr.number + "? " + quote(body), "Comment", async () => {
      const result = await this.github.comment(pr, body);
      if (result.ok) this.input.set_value("");
      return result;
    }, cx);
  }

  reply(cx) {
    const body = this.text(), pr = this.pr, thread = this.sel?.kind === "thread" ? this.thread(this.sel.id) : null;
    if (!thread) return; // A press on a button of a frame from before the thread went away.
    if (!body) { this.note = { text: "Write the reply first.", error: true }; return cx.notify(); }
    this.ask("Post this reply on " + thread.path + (thread.line == null ? "" : ":" + thread.line) + "? " + quote(body), "Reply", async () => {
      const result = await this.github.reply(pr, thread, body);
      if (result.ok) this.input.set_value("");
      return result;
    }, cx);
  }

  resolve(cx) {
    const thread = this.sel?.kind === "thread" ? this.thread(this.sel.id) : null;
    if (!thread) return;
    const to = !thread.resolved;
    if (to ? !thread.canResolve : !thread.canUnresolve) { this.note = { text: "GitHub does not let you change this thread.", error: true }; return cx.notify(); }
    this.work(to ? "Resolve the thread" : "Unresolve the thread", () => this.github.setResolved(this.pr, thread, to), cx);
  }

  // A draft stays on this machine until the review is submitted.
  addDraft(cx) {
    if (this.sel?.kind !== "lines") return;
    const body = this.text();
    const [a, b] = this.range();
    const target = commentTarget(this.diff, this.layout.items, a, b);
    if (target.error || !body) { this.note = { text: target.error ?? "Write the comment first.", error: true }; return cx.notify(); }
    const draft = { id: Date.now().toString(36) + "-" + this.serial++ + "-" + Math.random().toString(36).slice(2, 6), ...target, body };
    this.drafts = [...readDrafts(this.draftKey), draft]; // Read first: another pane can have a draft that this one did not see.
    writeDrafts(this.draftKey, this.drafts);
    this.input.set_value("");
    this.relayout();
    this.select({ kind: "draft", id: draft.id }, cx);
  }

  // key says which pull request the draft is of: a submit that ends after the pane
  // went to another pull request must not touch the drafts on screen.
  dropDraft(id, key = this.draftKey) {
    const kept = readDrafts(key).filter((draft) => draft.id !== id);
    writeDrafts(key, kept);
    if (key !== this.draftKey) return;
    this.drafts = kept;
    if (this.pr) this.relayout();
  }

  // The text in the box is the summary of the review when the box is not a comment or a reply.
  summary() {
    return this.sel?.kind === "lines" || this.sel?.kind === "thread" ? "" : this.text();
  }

  // Why the review cannot be submitted with this event, or null.
  blocked(event) {
    const pr = this.pr;
    if (pr.state !== "OPEN" && pr.state !== "DRAFT") return "The pull request is " + pr.state.toLowerCase() + ".";
    if (event !== "COMMENT" && pr.mine) return "GitHub does not let you review your own pull request this way.";
    const lost = this.layout.unplaced.length;
    if (lost) return lost + (lost === 1 ? " draft comment does" : " draft comments do") + " not match the diff now. Delete " + (lost === 1 ? "it" : "them") + " first.";
    if (event === "COMMENT" && !this.drafts.length && !pr.pendingReviewId && !this.summary()) return "Add a comment to a line, or write a summary in the box.";
    if (event === "REQUEST_CHANGES" && !this.drafts.length && !pr.pendingReviewId && !this.summary()) return "Say what must change: add a comment to a line, or write a summary in the box.";
    return null;
  }

  submit(event, cx) {
    const why = this.blocked(event);
    if (why) { this.note = { text: why, error: true }; return cx.notify(); }
    const pr = this.pr, body = this.summary(), count = this.drafts.length, key = this.draftKey;
    const parts = [count ? count + (count === 1 ? " comment" : " comments") : "", body ? "the summary in the box" : "", pr.pendingReviewId ? "your pending review on GitHub" : ""].filter(Boolean);
    this.ask(EVENTS[event] + " on " + pr.repo + "#" + pr.number + (parts.length ? " with " + parts.join(", ") : "") + "?", EVENTS[event], async () => {
      const result = await this.github.submitReview(pr, event, body, this.drafts.slice(), (draft) => this.dropDraft(draft.id, key));
      if (result.ok && body) this.input.set_value("");
      return result;
    }, cx);
  }

  // ---- Commands and keys ------------------------------------------------------

  act(command, cx) {
    this.unpeek(cx);
    if (command === "focus") return this.focus.focus();
    if (command === "refresh") return this.refresh(cx);
    if (!this.pr || (this.pr.local && LOCAL_ONLY_OFF.has(command))) return;
    const actions = {
      conversation: () => { this.view = "conversation"; },
      files: () => { this.view = "files"; },
      down: () => this.step(1, false, cx),
      up: () => this.step(-1, false, cx),
      extend_down: () => this.step(1, true, cx),
      extend_up: () => this.step(-1, true, cx),
      next_thread: () => this.jump("thread", 1, cx),
      prev_thread: () => this.jump("thread", -1, cx),
      next_file: () => this.jump("file", 1, cx),
      prev_file: () => this.jump("file", -1, cx),
      toggle_file: () => this.toggleSelectedFile(cx),
      toggle_all: () => { this.view = "files"; this.toggleAll(cx); },
      search: () => { this.view = "files"; this.search.focus(); },
      send: () => this.send(cx),
      resolve: () => this.resolve(cx),
      clear: () => this.select(null, cx),
      submit: () => this.submit("COMMENT", cx),
      approve: () => this.submit("APPROVE", cx),
      request_changes: () => this.submit("REQUEST_CHANGES", cx),
      confirm: () => this.runConfirmed(cx),
    };
    actions[command]?.();
  }

  key(event, cx) {
    this.touch(cx);
    if (event.key === "escape") {
      if (this.peek) { this.unpeek(cx); return cx.stop_propagation(); }
      if (this.typing) this.focus.focus(); else this.select(null, cx);
      return cx.stop_propagation();
    }
    const mods = event.modifiers;
    if (this.typing || mods.control || mods.alt || mods.platform) return;
    const command = { j: mods.shift ? "extend_down" : "down", k: mods.shift ? "extend_up" : "up", down: mods.shift ? "extend_down" : "down", up: mods.shift ? "extend_up" : "up",
      n: mods.shift ? "prev_thread" : "next_thread", "]": "next_file", "[": "prev_file", s: "send", r: "refresh", 1: "conversation", 2: "files", enter: "toggle_file", e: "toggle_all", "/": "search" }[event.key];
    if (!command) return;
    this.act(command, cx);
    cx.stop_propagation();
    cx.notify();
  }

  // ---- Drawing ----------------------------------------------------------------

  // A pane with little height (half of the window): the fixed parts take less room.
  short() { return (this.height ?? 800) < 600; }

  chip(t, [label, color]) {
    return div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t[color] + "26").text_size(10.5).font_semibold().text_color(t[color]).child(label);
  }

  // off: the button does nothing. dim: it looks off, and a click says why.
  button(t, id, label, action, { primary = false, off = false, dim = false } = {}) {
    const pale = off || dim;
    return div().id(id).flex_none().h(24).px(9).flex().items_center().rounded(6).border_1().text_size(11.5)
      .border_color(primary && !pale ? t.solid : t.input).bg(primary && !pale ? t.solid : t.raised).text_color(pale ? t.dim : primary ? t.solid_foreground : t.foreground)
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.touch(cx); if (!off) action(cx); })
      .child(label);
  }

  header(t) {
    const pr = this.pr;
    return h_flex().flex_none().h(36).px(10).gap(8).items_center().border_b(1).border_color(t.border)
      .when(Boolean(pr), (el) => el
        .child(this.chip(t, pr.local ? ["Local", "accent"] : STATE[pr.state] ?? [pr.state, "muted"]))
        .child(div().flex_1().min_w(0).truncate().font_semibold().child(pr.local ? pr.title : "#" + pr.number + " " + pr.title))
        .child(div().flex_none().text_size(11).text_color(t.ansi2).child("+" + pr.additions))
        .child(div().flex_none().text_size(11).text_color(t.ansi1).child("−" + pr.deletions))
        .when(Boolean(DECISION[pr.decision]), (el) => el.child(this.chip(t, DECISION[pr.decision])))
        .when(Boolean(CHECKS[pr.checks]), (el) => el.child(this.chip(t, CHECKS[pr.checks]))))
      .when(!pr, (el) => el.child(div().flex_1().font_semibold().child("Pull request")))
      .when(this.loading, (el) => el.child(div().flex_none().text_color(t.dim).frames(SPIN, 90)))
      .child(this.button(t, "pr-refresh", "Refresh", (cx) => this.refresh(cx), { off: this.loading }))
      .when(Boolean(pr) && !pr.local, (el) => el.child(this.button(t, "pr-open", "Open on GitHub", () => { exec("gh", ["pr", "view", String(pr.number), "--web", "-R", (pr.host === "github.com" ? "" : pr.host + "/") + pr.repo]).catch(() => {}); })));
  }

  tabs(t) {
    const pr = this.pr;
    const tab = (id, label) => div().id("pr-tab-" + id).flex_none().h(22).px(8).flex().items_center().rounded(5).text_size(12).cursor_pointer()
      .when(this.view === id, (el) => el.bg(t.selected).font_medium()).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.touch(cx); this.view = id; cx.notify(); }).child(label);
    return h_flex().flex_none().h(32).px(10).gap(4).items_center().border_b(1).border_color(t.border)
      .child(tab("conversation", pr.local ? "Overview" : "Conversation " + (this.entries.length + 1)))
      .child(tab("files", "Files " + pr.changedFiles))
      .when(pr.more, (el) => el.child(div().flex_none().pl(6).text_size(11).text_color(t.blocked).child("GitHub has more comments than this shows.")))
      .child(div().flex_1())
      .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(pr.head + " → " + pr.base + (pr.local ? "" : " · @" + pr.author)));
  }

  emptyScreen(t) {
    const reason = this.phase === "empty" ? this.empty.reason : null;
    const seen = this.fixed ? null : this.seen;
    let [what, hint] = reason ? EMPTY[reason] : ["Reading the pull request…", ""];
    let detail = reason && this.empty.message ? this.empty.message : "";
    if (reason === "no-pr") {
      if (this.fixed) [what, hint, detail] = [this.empty.message || what, "", ""];
      else { if (seen?.branch) what = 'The branch "' + seen.branch + '" has no pull request.'; detail = seen?.cwd ? "Folder: " + seen.cwd : ""; }
    }
    if (reason === "no-dir") detail = "Folder: " + seen.cwd;
    return v_flex().flex_1().min_h(0).p(24).gap(8).items_center().justify_center().text_size(13)
      .child(div().font_semibold().child(what))
      .when(Boolean(hint), (el) => el.child(div().text_color(t.muted).child(hint)))
      .when(Boolean(detail), (el) => el.child(div().max_w(520).text_size(11.5).text_color(t.dim).child(firstLine(detail))));
  }

  markdown(key, text) {
    return TextView.markdown("pr-md-" + key, text || "*(empty)*").selectable(true).on_selection_change((picked, cx) => {
      this.touch(cx);
      this.picked = picked ? picked.text : null;
      cx.notify();
    });
  }

  card(t, key, title, meta, chips, body) {
    const on = this.sel?.kind === "entry" && this.sel.id === key;
    return v_flex().flex_none().rounded(8).border_1().border_color(on ? t.accent : t.border).bg(t.surface)
      .child(h_flex().id("pr-card-" + key).h(30).px(10).gap(8).items_center().rounded_t(8).bg(on ? t.selected : t.raised).cursor_pointer()
        .on_click((_e, cx) => this.select(on ? null : { kind: "entry", id: key }, cx))
        .child(div().flex_none().max_w(260).truncate().font_semibold().text_size(12).child(title))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(meta))
        .children(chips.map((chip) => this.chip(t, chip))))
      .when(Boolean(body), (el) => el.child(div().px(10).py(8).text_size(12.5).child(body)));
  }

  threadChips(thread) {
    return [thread.resolved ? ["Resolved", "ansi2"] : null, thread.outdated ? ["Outdated", "muted"] : null].filter(Boolean);
  }

  threadText(thread) {
    return thread.comments.map((comment) => "**@" + comment.author + "**" + (comment.pending ? " *(pending)*" : "") + " · " + when(comment.at) + "\n\n" + comment.body).join("\n\n---\n\n");
  }

  conversation(t) {
    const pr = this.pr;
    const shown = this.entries.slice(-MAX_CARDS), hidden = this.entries.length - shown.length;
    const cards = shown.map((entry) => {
      if (entry.kind === "comment") return this.card(t, entry.key, "@" + entry.comment.author, "commented · " + when(entry.at), [], this.markdown(entry.key, entry.comment.body));
      if (entry.kind === "review") return this.card(t, entry.key, "@" + entry.review.author, (REVIEW[entry.review.state] ?? "reviewed") + " · " + when(entry.at), [], entry.review.body ? this.markdown(entry.key, entry.review.body) : null);
      const thread = entry.thread;
      return this.card(t, entry.key, thread.path + (thread.line == null ? "" : ":" + thread.line), thread.comments.length + (thread.comments.length === 1 ? " comment" : " comments"), this.threadChips(thread), this.markdown(entry.key, this.threadText(thread)));
    });
    return div().flex_1().min_h(60).relative()
      .child(v_flex().id("pr-conversation").absolute().inset_0().overflow_y_scroll().p(10).gap(8)
        .child(this.card(t, "body", "@" + pr.author, "opened this pull request", [], this.markdown("body", pr.body)))
        .when(hidden > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(hidden + " older entries are on GitHub only.")))
        .children(cards))
      .child(Scrollbar.vertical("pr-conversation").absolute().inset_0());
  }

  overview(t) {
    const pr = this.pr, newFiles = pr.untracked ? " (" + pr.untracked + " new)" : "";
    const fact = (label, value) => h_flex().flex_none().gap(8).items_start()
      .child(div().flex_none().w(110).text_color(t.muted).child(label))
      .child(div().flex_1().min_w(0).child(value));
    const commit = (entry) => h_flex().flex_none().h(24).gap(8).items_center()
      .child(div().flex_none().text_color(t.accent).font_family(settings().font_family ?? "JetBrains Mono").child(entry.sha))
      .child(div().flex_1().min_w(0).truncate().child(entry.subject))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(entry.author + " · " + when(entry.at)));
    const box = () => v_flex().flex_none().px(10).py(8).gap(4).rounded(8).border_1().border_color(t.border).bg(t.surface).text_size(12.5);
    return div().flex_1().min_h(60).relative()
      .child(v_flex().id("pr-overview").absolute().inset_0().overflow_y_scroll().p(10).gap(8)
        .child(box()
          .child(fact("Branch", pr.head))
          .child(fact("Parent branch", pr.base === "HEAD" ? "Not found. The diff shows the changes that are not committed." : pr.base))
          .child(fact("Folder", pr.repo))
          .child(fact("Files changed", pr.changedFiles + " · +" + pr.additions + " −" + pr.deletions))
          .child(fact("Not committed", pr.changed + (pr.changed === 1 ? " file" : " files") + newFiles))
          .child(fact("Pull request", NO_PR[pr.why.reason] ?? NO_PR.error)))
        .child(box()
          .child(div().font_semibold().child("Commits not in " + pr.base + ": " + pr.commits.length + (pr.moreCommits ? "+" : "")))
          .when(!pr.commits.length, (el) => el.child(div().text_color(t.dim).child("None.")))
          .children(pr.commits.map(commit))))
      .child(Scrollbar.vertical("pr-overview").absolute().inset_0());
  }

  item(item, index, t, size, picked) {
    const height = rowHeight(size), gutter = this.gutter(size);
    const on = picked && index >= picked[0] && index <= picked[1];
    const base = h_flex().w_full().h(height).flex_none().items_center();
    if (item.kind === "file") {
      const file = this.diff.files[item.file], color = t[(FILE_STATUS[file.status] ?? FILE_STATUS.M)[1]];
      const open = this.open.has(file.path), slash = file.path.lastIndexOf("/"), comments = this.layout.comments.get(item.file) ?? 0;
      return base.pr(SCROLLBAR + 6).gap(8).bg(on ? t.selected : open ? t.raised : t.background).border_t(1).border_color(t.border)
        .child(div().flex_none().w(3).h(height).bg(color))
        .child(div().flex_none().w(10).text_color(t.muted).child(open ? "▾" : "▸"))
        .child(div().flex_none().w(height - 8).h(height - 8).flex().items_center().justify_center().rounded(4).bg(color + "33").text_color(color).font_bold().child(file.status))
        .child(div().flex_none().font_semibold().when(file.status === "D", (el) => el.line_through().text_color(color)).child(file.path.slice(slash + 1)))
        .child(div().flex_none().text_color(t.ansi2).child("+" + file.add)).child(div().flex_none().text_color(t.ansi1).child("−" + file.del))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(slash >= 0 ? file.path.slice(0, slash) : ""))
        .when(comments > 0 && !open, (el) => el.child(div().flex_none().text_color(t.accent).child(comments + (comments === 1 ? " comment" : " comments"))));
    }
    if (item.kind === "hunk" || item.kind === "note") return base.px(10).when(on, (el) => el.bg(t.selected)).text_color(t.dim).child(div().min_w(0).truncate().child(item.text));
    if (item.kind === "thread" || item.kind === "draft") {
      const thread = item.thread, draft = item.draft;
      const chosen = thread ? this.sel?.kind === "thread" && this.sel.id === thread.id : this.sel?.kind === "draft" && this.sel.id === draft.id;
      const color = draft ? t.blocked : thread.resolved ? t.dim : t.accent;
      const label = draft ? "Draft: " + firstLine(draft.body) : "@" + thread.comments[0].author + ": " + firstLine(thread.comments[0].body);
      const more = thread && thread.comments.length > 1 ? " · " + (thread.comments.length - 1) + " more" : "";
      return base.pl(gutter * 2 + 16).pr(10).gap(8).bg(chosen ? t.selected : t.surface)
        .child(div().flex_none().w(3).h(height - 6).rounded(2).bg(color))
        .child(div().min_w(0).truncate().text_color(thread?.resolved ? t.dim : t.foreground).child(label + more))
        .when(Boolean(thread?.resolved), (el) => el.child(div().flex_none().text_color(t.dim).child("resolved")))
        .when(Boolean(thread?.outdated), (el) => el.child(div().flex_none().text_color(t.dim).child("outdated")));
    }
    const text = item.text.length > MAX_LINE ? cut(item.text, MAX_LINE) + "…" : item.text;
    return base.gap(8)
      .when(item.kind === "add", (el) => el.bg(t.ansi2 + "24")).when(item.kind === "del", (el) => el.bg(t.ansi1 + "24")).when(on, (el) => el.bg(t.selection))
      .child(div().w(gutter).flex_none().text_right().text_color(t.dim).child(item.old === undefined ? "" : String(item.old)))
      .child(div().w(gutter).flex_none().text_right().text_color(t.dim).child(item.new === undefined ? "" : String(item.new)))
      .child(div().w(8).flex_none().font_bold().text_color(item.kind === "add" ? t.ansi2 : t.ansi1).child(item.kind === "add" ? "+" : item.kind === "del" ? "−" : ""))
      .child(div().flex_1().min_w(0).whitespace_nowrap().child(printable(text) || " "));
  }

  files(t) {
    const size = settings().font_size, items = this.layout.items;
    const picked = this.sel?.kind === "lines" ? this.range() : null;
    const width = Math.max(300, this.longest * charWidth(size) + 2 * this.gutter(size) + 52);
    const total = this.diff.files.length, shown = this.layout.fileAt.length, anyOpen = this.layout.items.length > shown;
    const counts = this.diff.files.reduce((map, file) => map.set(file.status, (map.get(file.status) ?? 0) + 1), new Map());
    const only = (status) => {
      const [label, name] = FILE_STATUS[status], color = t[name], on = this.only === status;
      return h_flex().id("pr-only-" + status).flex_none().h(20).px(7).gap(5).items_center().rounded(5).border_1().border_color(on ? color : color + "55").bg(on ? color + "40" : color + "1c")
        .text_size(11).font_semibold().text_color(color).cursor_pointer().hover((s) => s.bg(color + "40"))
        .on_click((_e, cx) => this.showOnly(status, cx))
        .child(div().flex_none().w(7).h(7).rounded(4).bg(color)).child(label + " " + counts.get(status));
    };
    return v_flex().flex_1().min_h(60)
      .when(total > 1, (el) => el.child(h_flex().flex_none().h(36).px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(h_flex().id("pr-search").flex_1().min_w(80).h(24).px(8).items_center().rounded(6).border_1().border_color(this.query ? t.accent : t.input).bg(t.background).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.search).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .children(Object.keys(FILE_STATUS).filter((status) => counts.has(status)).map(only))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(shown === total ? total + " files" : shown + " of " + total))
        .child(this.button(t, "pr-toggle-all", anyOpen ? "Collapse all" : "Expand all", (cx) => this.toggleAll(cx), { off: !shown }))))
      .when(Boolean(this.diffMessage), (el) => el.child(div().flex_none().px(10).py(6).text_size(11.5).text_color(t.blocked).child("GitHub gave no diff: " + firstLine(this.diffMessage))))
      .when(this.diff.truncated, (el) => el.child(div().flex_none().px(10).py(4).text_size(11).text_color(t.blocked).child("The diff is long: this shows its first " + this.diff.rows.length + " lines.")))
      .when(Boolean(this.pr.hiddenNew), (el) => el.child(div().flex_none().px(10).py(4).text_size(11).text_color(t.blocked).child(this.pr.hiddenNew + " more new files are not shown.")))
      .when(!total && !this.diffMessage, (el) => el.child(div().p(16).text_color(t.dim).child(this.pr.local ? "This branch has no changes." : "This pull request changes no files.")))
      .when(total > 0 && !shown, (el) => el.child(div().p(16).text_color(t.dim).child("No file matches.")))
      .when(this.layout.unplaced.length > 0, (el) => el.child(this.lost(t)))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("pr-diff-x").size_full().overflow_x_scrollbar()
          .on_mouse_down("left", (event, cx) => this.press(event, cx))
          .on_mouse_move((event, cx) => this.hover(event, cx))
          .on_hover((inside, cx) => { if (!inside) this.unpeek(cx); })
          .on_scroll_wheel((_e, cx) => this.unpeek(cx))
          .on_window_mouse_move((event, cx) => this.dragTo(event, cx))
          .on_window_mouse_up("left", () => this.release())
          .child(div().w_full().min_w(width).h_full().child(
            v_virtual_list("pr-diff", items.length, rowHeight(size), (index) => itemKey(items[index]),
              (range) => items.slice(range.start, range.end).map((item, offset) => this.item(item, range.start + offset, t, size, picked)))
              .track_scroll(this.scroll).on_item_click((key, cx) => this.clickItem(key, cx))
              .on_item_secondary_click((key, _e, cx) => {
                const item = items[this.layout.at.get(key)];
                if (item?.kind === "file") this.fileMenu(this.diff.files[item.file].path, cx);
              }).size_full())))
        .child(Scrollbar.vertical("pr-diff").viewport_from_layout().absolute().inset_0())
        .when(Boolean(this.peek), (el) => el.child(this.peekBox(t))));
  }

  // It is over the diff and keeps its pointer events, so the rows below it do not get them.
  peekBox(t) {
    const peek = this.peek, id = "pr-peek-" + peek.key, stop = (_e, cx) => cx.stop_propagation();
    return v_flex().id("pr-peek").absolute().left(8).right(SCROLLBAR + 2).when(peek.top !== undefined, (el) => el.top(peek.top)).when(peek.bottom !== undefined, (el) => el.bottom(peek.bottom))
      .overflow_hidden().rounded(6).border_1().border_color(t.accent).bg(t.popover).shadow_lg()
      .on_mouse_move(stop).on_scroll_wheel(stop).on_mouse_down("left", stop).on_mouse_down("right", stop)
      .child(h_flex().flex_none().h(PEEK_HEAD).px(8).gap(8).items_center().border_b(1).border_color(t.border).text_size(11)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(peek.label))
        .child(this.button(t, "pr-peek-copy", "Copy", (cx) => { cx.write_to_clipboard(peek.text); this.unpeek(cx); })))
      .child(div().relative()
        .child(div().id(id).max_h(peek.max - PEEK_HEAD - 2).overflow_y_scroll().px(8).py(6).child(div().w_full().whitespace_normal().child(printable(peek.text))))
        .child(Scrollbar.vertical(id).absolute().inset_0()));
  }

  // Drafts with no place in the diff now: each one can be opened, read, sent to the agent and deleted.
  lost(t) {
    const drafts = this.layout.unplaced;
    return v_flex().flex_none().px(10).py(6).gap(2).border_b(1).border_color(t.border).bg(t.blocked + "18").text_size(11.5)
      .child(div().text_color(t.blocked).child("The code changed under " + (drafts.length === 1 ? "this draft comment" : "these draft comments") + ". Click one to read it or delete it."))
      .children(drafts.slice(0, 8).map((draft) => div().id("pr-lost-" + draft.id).h(20).flex().items_center().min_w(0).truncate().rounded(4).cursor_pointer().hover((s) => s.bg(t.hover))
        .when(this.sel?.kind === "draft" && this.sel.id === draft.id, (el) => el.bg(t.selected))
        .on_click((_e, cx) => this.select({ kind: "draft", id: draft.id }, cx))
        .child(draft.path + " " + targetLabel(draft) + ": " + firstLine(draft.body))))
      .when(drafts.length > 8, (el) => el.child(div().text_color(t.dim).child((drafts.length - 8) + " more. Delete some to see them.")));
  }

  composer(t, placeholder) {
    return div().id("pr-composer").flex_none().px(8).py(4).rounded(6).border_1().border_color(this.typing ? t.accent : t.input).bg(t.background).cursor_text()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(Textarea.new(this.input).text_size(12.5).text_color(t.foreground))
      .when(!this.typing && !this.input.value(), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(placeholder)));
  }

  // What the selection is, the box, and what can be done with it.
  panel(t) {
    const sel = this.sel, row = () => h_flex().flex_none().gap(6).items_center();
    const send = this.button(t, "pr-send", this.picked ? "Send the selected text to the agent" : "Send to agent", (cx) => this.send(cx), { primary: true });
    const clear = this.button(t, "pr-clear", "Clear", (cx) => this.select(null, cx));
    const box = v_flex().flex_none().p(8).gap(6).border_t(1).border_color(t.border).bg(t.chrome).text_size(12);
    const title = (text) => div().flex_none().min_w(0).truncate().text_color(t.muted).child(text);
    if (this.pr.local) {
      if (sel?.kind !== "lines") return box.child(title("Click a file to open it. Click a line, or drag over lines, then send them to the agent."));
      const [a, b] = this.range();
      const target = commentTarget(this.diff, this.layout.items, a, b);
      return box.child(title(target.error ? (a === b ? "1 row selected." : (b - a + 1) + " rows selected.") : target.path + " " + targetLabel(target))).child(row().child(send).child(clear));
    }
    if (sel?.kind === "lines") {
      const [a, b] = this.range();
      const target = commentTarget(this.diff, this.layout.items, a, b);
      return box.child(title(target.error ? (b - a + 1) + " rows selected. " + target.error : target.path + " " + targetLabel(target)))
        .child(this.composer(t, "A comment on these lines. It stays a draft until you submit the review."))
        .child(row().child(send).child(this.button(t, "pr-draft", "Add comment to the review", (cx) => this.addDraft(cx), { dim: Boolean(target.error) })).child(clear));
    }
    if (sel?.kind === "thread") {
      const thread = this.thread(sel.id);
      return box.child(title(thread.path + (thread.line == null ? "" : ":" + thread.line) + (thread.resolved ? " · resolved" : "") + (thread.outdated ? " · outdated" : "")))
        .child(div().flex_none().h(Math.max(48, Math.min(220, 60 + thread.comments.length * 70, (this.height ?? 800) * (this.short() ? 0.15 : 0.22)))).relative()
          .child(div().id("pr-thread").absolute().inset_0().overflow_y_scroll().pr(8).text_size(12.5).child(this.markdown("panel-" + thread.id, this.threadText(thread))))
          .child(Scrollbar.vertical("pr-thread").absolute().inset_0()))
        .child(this.composer(t, "A reply to this thread."))
        .child(row().child(send).child(this.button(t, "pr-reply", "Reply", (cx) => this.reply(cx), { off: !thread.canReply }))
          .child(this.button(t, "pr-resolve", thread.resolved ? "Unresolve" : "Resolve", (cx) => this.resolve(cx), { off: thread.resolved ? !thread.canUnresolve : !thread.canResolve })).child(clear));
    }
    if (sel?.kind === "draft") {
      const draft = this.drafts.find((draft) => draft.id === sel.id);
      return box.child(title("Draft on " + draft.path + " " + targetLabel(draft)))
        .child(div().flex_none().max_h(120).overflow_hidden().text_size(12.5).child(draft.body))
        .child(row().child(send).child(this.button(t, "pr-draft-drop", "Delete the draft", (cx) => { this.dropDraft(draft.id); this.select(null, cx); })).child(clear));
    }
    const chosen = sel?.kind === "entry" || this.picked;
    return box
      .when(Boolean(chosen), (el) => el.child(title(this.picked ? "Selected text: " + firstLine(this.picked) : "Selected: " + (sel.id === "body" ? "the description" : "one entry of the conversation"))))
      .when(!chosen && this.view === "files", (el) => el.child(title("Click a file to open it. Click a line, or drag over lines. Click a comment to open its thread.")))
      .child(this.composer(t, "A comment on the pull request, or the summary of your review."))
      .child(row().when(Boolean(chosen), (el) => el.child(send)).child(this.button(t, "pr-comment", "Comment", (cx) => this.comment(cx))).when(Boolean(chosen), (el) => el.child(clear)));
  }

  // The review, or the write that waits for "Confirm", or the write that runs.
  bar(t) {
    const pr = this.pr, base = h_flex().flex_none().min_h(38).px(8).py(6).gap(6).items_center().border_t(1).border_color(t.border).text_size(12);
    if (this.busy) return base.child(div().flex_none().text_color(t.dim).frames(SPIN, 90)).child(div().min_w(0).truncate().text_color(t.muted).child(this.busy + "…"));
    if (this.confirm) return base.bg(t.blocked + "18")
      .child(div().flex_1().min_w(0).child(this.confirm.question))
      .child(this.button(t, "pr-confirm", "Confirm", (cx) => this.runConfirmed(cx), { primary: true }))
      .child(this.button(t, "pr-cancel", "Cancel", (cx) => { this.confirm = null; cx.notify(); }));
    const count = this.drafts.length;
    const state = (count ? count + (count === 1 ? " draft comment" : " draft comments") : "No draft comments") + (pr.pendingReviewId ? " · pending review on GitHub" : "");
    const event = (id, event) => this.button(t, id, EVENTS[event], (cx) => this.submit(event, cx), { dim: Boolean(this.blocked(event)) });
    return base
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(state))
      .child(event("pr-submit", "COMMENT")).child(event("pr-approve", "APPROVE")).child(event("pr-changes", "REQUEST_CHANGES"));
  }

  render(cx) {
    const t = theme(), ready = this.phase === "ready" || (this.phase === "loading" && this.pr);
    return v_flex().id("pr-root").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.focus).on_key_down((event, cx) => this.key(event, cx))
      .on_modifiers_changed((event) => { this.shift = Boolean(event.modifiers?.shift); })
      // The height in the px of the layout: a short pane gives the open thread less room.
      .on_size_change((size, cx) => {
        const height = size.height / (settings().zoom ?? 1);
        if (height === this.height) return;
        this.height = height;
        this.input.set_rows(this.short() ? 2 : 3);
        cx.notify();
      })
      .child(this.header(t))
      .when(!ready, (el) => el.child(this.emptyScreen(t)))
      .when(Boolean(ready), (el) => el.child(this.tabs(t)).child(this.view === "files" ? this.files(t) : this.pr.local ? this.overview(t) : this.conversation(t))
        .when(!this.pr?.local || this.view === "files", (el) => el.child(this.panel(t)))
        // How the last action ended, on its own line: the pane can be narrow.
        .when(Boolean(this.note), (el) => el.child(div().flex_none().px(10).py(4).text_size(11.5).text_color(this.note.error ? t.ansi1 : t.ansi2).child(this.note.text)))
        .when(!this.pr?.local, (el) => el.child(this.bar(t))));
  }
}

function readDrafts(key) {
  try {
    const drafts = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(drafts) ? drafts.filter((draft) => draft && typeof draft.path === "string" && typeof draft.body === "string" && Number.isInteger(draft.line)) : [];
  } catch {
    return [];
  }
}

function writeDrafts(key, drafts) {
  try {
    if (drafts.length) localStorage.setItem(key, JSON.stringify(drafts)); else localStorage.removeItem(key);
  } catch {}
}
