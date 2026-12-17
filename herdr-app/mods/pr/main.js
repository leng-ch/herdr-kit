// The pull request of the session, beside its agent: the description, the comments
// and the diff, with replies, a review, and "Send to agent" for a selected block.
//
// Opens as a pane ("pane.split" with mod "pr"). It finds the agent terminal in its
// tab, asks gh for the pull request of the branch in that folder, and shows it.
// A branch with no pull request shows its changes from git (local.js).
// The logic is in diff.js, expand.js, review.js, story.js, context.js and github.js, which have tests.
// The review threads are drawn by cards.js.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, Scrollbar, TextView, TextareaState, Textarea, InputState, Input, ScrollHandle, VirtualListScrollHandle } from "gpui-base";
import { openOverlay, exec, theme, settings, props, panes, focused, agents, terminals, run, notify, nextCommand, checking, window, shared, setShared } from "herdr";
import { parseDiff, isLine } from "./diff.js";
import { layoutItems, visibleLayout, cardRows, itemKey, commentTarget, targetLabel, timeline, topsOf, rowAt } from "./review.js";
import { story, passes, mergeText, FILTERS } from "./story.js";
import { BADGE, cardBox, heightOf, measure, isMeasured, buttonAt, badge, isCard, cardRow, gapRow, threadCard, when } from "./cards.js";
import { gapsOf, textLines, fits, leftOf, grow, shrink, STEP } from "./expand.js";
import { tidy } from "./body.js";
import { linesBlock, threadBlock, commentBlock, reviewBlock, descriptionBlock, draftBlock, textBlock, sanitize, withMessage } from "./context.js";
import { createGithub, diffKey, prKey } from "./github.js";
import { createLocal } from "./local.js";
import { loadLink, dropLink } from "./link.js";
import { createDrafts, isReady, storageKey } from "./drafts.js";
import { itemsOf, idsOf, keepIds, unseenOf, addIds, countNews, age } from "./seen.js";
import { features } from "./features.js";

const LOCAL_STALE_MS = 30000; // The changes of a branch with no pull request are read again from git after this long.
const LINK_MS = 2000;         // A small file: the person gave the agent another pull request.
const TICK_MS = 15000;        // No timer reads GitHub.
const MAX_CARDS = 100;     // The conversation shows the newest entries. A button shows this many older ones.
const MAX_OLD_NEW = 20;    // And this many older ones that are new. When they are seen, the next ones show.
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
const KEEPS_SCREEN = new Set(["error", "no-gh", "auth"]); // gh or GitHub did not answer: this says nothing about the pull request.
const keyOf = (where) => (where ? prKey(where) : null);
const LOCAL_ONLY_OFF = new Set(["reply", "post_reply", "toggle_comments", "resolve", "submit", "approve", "request_changes"]);
const FILE_STATUS = { M: ["Modified", "ansi3"], A: ["Added", "ansi2"], D: ["Deleted", "ansi1"], R: ["Renamed", "ansi4"] };
const STATE = { OPEN: ["Open", "ansi2"], DRAFT: ["Draft", "muted"], MERGED: ["Merged", "ansi5"], CLOSED: ["Closed", "ansi1"] };
const DECISION = { APPROVED: ["Approved", "ansi2"], CHANGES_REQUESTED: ["Changes requested", "ansi1"], REVIEW_REQUIRED: ["Review required", "blocked"] };
const CHECKS = { SUCCESS: ["Checks pass", "ansi2"], FAILURE: ["Checks fail", "ansi1"], ERROR: ["Checks fail", "ansi1"], PENDING: ["Checks run", "blocked"], EXPECTED: ["Checks run", "blocked"] };
const REVIEW = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes", COMMENTED: "reviewed", DISMISSED: "review dismissed" };
const NEW = ["New", "accent"];
const REVIEWER = { APPROVED: ["approved", "ansi2"], CHANGES_REQUESTED: ["wants changes", "ansi1"], DISMISSED: ["was dismissed", "muted"], null: ["did not answer yet", "blocked"] };
const MAX_COMMITS = 3; // Of commits with nothing between them, the last ones show.
const EVENTS = { COMMENT: "Submit the review", APPROVE: "Approve", REQUEST_CHANGES: "Request changes" };

// The code is one step smaller than a terminal, with about the same room between its lines.
const codeSize = () => Math.max(9, settings().font_size - 1);
const rowHeight = (size) => Math.ceil(size * 1.45);
const charWidth = (size) => size * 0.64;
// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => {
  const parts = text.split("\t"), last = parts.pop();
  return parts.map((part) => part.padEnd(part.length - part.length % 4 + 4)).join("") + last;
};
// Code can hold a control character (an escape sequence in a test, a form feed) or half of an emoji: it shows as a dot.
const printable = (text) => untab(text).replace(/[\p{Cc}\p{Cs}]/gu, "·");
// The columns that a line takes on screen, with every tab at its full four.
const columns = (text) => Math.min(text.length, MAX_LINE) + (text.includes("\t") ? 3 * (text.split("\t").length - 1) : 0);
// A cut in the middle of an emoji leaves half of it, and Herdr throws on a text with that.
const cut = (text, most) => text.slice(0, most).replace(/\p{Cs}$/u, "");
const firstLine = (text) => cut(text.trim().split("\n")[0], 160);
const quote = (text) => "“" + (text.length > 80 ? cut(text, 80) + "…" : text) + "”";
const problem = (feature, error) => feature.id + ": " + printable(firstLine(String(error?.message ?? error)));
const machineOf = (terminal) => (terminal?.includes("/") ? terminal.split("/")[0] : null);

// The pr pane that the person used last. A command ("pr.send", a key of keys.json) goes
// to every pr pane on screen; with two in one tab, only this one acts on it.
let latest = null;

export default class PullRequest extends View {
  init(_props, cx) {
    this.github = createGithub((args, options) => exec("gh", args, options));
    this.local = createLocal((command, args, options) => exec(command, args, options));
    this.store = createDrafts({ shared, setShared, storage: localStorage });
    this.phase = "loading";       // "loading" | "ready" | "empty"
    this.empty = null;            // { reason, message } in phase "empty"
    this.pr = null;
    this.where = null;            // { host, owner, name, number } of pr, or null for a local view
    this.linked = null;           // the pull request that the person gave the agent (link.js)
    this.found = null;            // the pull request of the branch, as the last lookup said
    this.why = null;              // { reason, message }: why the branch has none, so git is read for its changes
    this.readAt = null;           // the time of the last read of pr from GitHub that did not fail
    this.aged = "";               // how long ago that was, as the screen says it
    this.setUnseen([]);           // the comments and reviews of other people that are new
    this.before = null;           // the head commit, the checks and the state that the person knows
    this.ext = {};                // the state of each feature, by its id
    this.diff = parseDiff("");
    this.diffText = null;
    this.grown = { gaps: new Map(), sizes: new Map(), lines: new Map() }; // the lines that are shown between the hunks (expand.js)
    this.reading = new Set();     // the paths of the files that are read for them
    this.full = layoutItems(this.diff, [], []);
    this.layout = visibleLayout(this.full, this.diff, () => true, () => false);
    this.open = new Set();        // the paths of the files whose rows are shown
    this.query = "";              // what the search box holds, in lower case
    this.only = null;             // a key of FILE_STATUS: only the files with this status
    this.longest = 0;
    this.entries = [];            // what people said (timeline), for the selection and the counts
    this.story = [];              // the same with the commits and the events, in the order of the screen
    this.filter = "all";          // a key of FILTERS
    this.limit = MAX_CARDS;
    this.folds = new Map();       // thread or comment id -> shown: what the person chose. See shows().
    this.whole = new Set();       // the long threads that show every reply
    this.closed = new Set();      // the threads whose replies are collapsed
    this.heights = new Map();     // comment id -> { text, width, height }: its measured text (cards.js)
    this.tops = [0];              // where each row of the diff starts, see resize()
    this.sizes = 0;               // the height of every row, or one number when all are the same
    this.replying = null;         // the id of the thread whose reply box is open
    this.replies = new Map();     // thread id -> the text that is not posted yet
    this.hit = null;              // { key, x, y }: where the last press was in its row of the diff
    this.aim = null;              // the key of the row to show, until the rows above it are measured
    this.drafts = [];
    this.view = "conversation";   // "conversation" | "files" | the id of a tab of a feature
    this.sel = null;              // { kind: "lines", a, b } | { kind: "thread" | "draft" | "entry", id }: item and entry keys
    this.picked = null;           // text selected with the pointer in a comment
    this.confirm = null;          // { label, action }: a public write that waits for "Confirm"
    this.busy = null;             // the label of the write that runs
    this.note = null;             // { text, error }
    this.failed = null;           // the note of the last read that failed
    this.loading = false;
    this.again = null;            // "reuse" | "fresh": a load that was asked for while another one ran
    this.typing = false;
    this.typingIn = null;         // the text box that had the focus last
    this.drag = null;             // { key, moved }: the left button is down on a line of the diff
    this.dragEnd = 0;             // when the last drag ended: the click that ends it is not a click
    this.shift = false;           // Shift is down, as the last press or key change said
    this.rest = null;             // { key, event, at }: the pointer is on this line since then
    this.resting = false;         // the timer of the rest runs
    this.peek = null;             // { key, text, label, top | bottom, max }: the popup with a whole line
    this.serial = 0;
    this.focus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.side = ScrollHandle.new(); // how far the diff is scrolled to the side
    this.cardScroll = ScrollHandle.new();
    this.input = this.textBox("Write here…", () => {});
    this.replyInput = this.textBox("Reply…", () => { if (this.replying) this.replies.set(this.replying, this.replyInput.value()); });
    this.search = InputState.new({ placeholder: "Search files…" });
    this.search.on("focus", (_e, cx) => { this.typing = true; this.typingIn = this.search; cx.notify(); });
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
    this.each("init", cx);
    if (checking()) return;
    cx.spawn((cx) => this.load(cx));
    cx.spawn(async (cx) => { for (;;) { const command = await nextCommand(); if (this.owns()) this.act(command, cx); cx.notify(); } });
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    cx.timer.every(LINK_MS, (cx) => this.follow(cx));
  }

  textBox(placeholder, changed) {
    const input = TextareaState.new({ placeholder, rows: 3 });
    input.on("focus", (_e, cx) => { this.typing = true; this.typingIn = input; cx.notify(); });
    input.on("blur", (_e, cx) => { if (this.typingIn === input) this.typing = false; cx.notify(); });
    // "Confirm" is for the text that the question showed, so other text takes the question away.
    input.on("change", (_e, cx) => {
      changed();
      if (!this.confirm) return;
      this.confirm = null;
      this.note = { text: "The text changed. Press the button again.", error: true };
      cx.notify();
    });
    return input;
  }

  // The machine of the terminal. null is this computer.
  get machine() { return machineOf(this.terminal); }

  // ---- Features (features.js) ---------------------------------------------------

  // Runs the code of a feature. What it throws, now or later, shows in the note.
  guard(feature, cx, work) {
    const failed = (error, cx) => { this.note = { text: problem(feature, error), error: true }; cx.notify(); };
    try {
      const result = work();
      if (typeof result?.then === "function") cx.spawn(async (cx) => { try { await result; } catch (error) { failed(error, cx); } });
    } catch (error) {
      failed(error, cx);
    }
  }

  // Calls one member of every feature. The cx comes last.
  each(member, cx, ...args) {
    for (const feature of features) this.guard(feature, cx, () => feature[member]?.(this, ...args, cx));
  }

  // What a feature draws. What it throws shows in the place of the element.
  part(feature, t, make) {
    try {
      return make() ?? null;
    } catch (error) {
      return div().flex_none().px(10).py(4).text_size(11.5).text_color(t.ansi1).child(problem(feature, error));
    }
  }

  // The tabs of the features that show now. error: the tab cannot say its name.
  featureTabs() {
    const tabs = [];
    for (const feature of features) for (const tab of feature.tabs ?? []) {
      try {
        if (!tab.shown || tab.shown(this)) tabs.push({ feature, tab, label: tab.label(this) });
      } catch (error) {
        tabs.push({ feature, tab, error });
      }
    }
    return tabs;
  }

  runFeature(name, cx) {
    const feature = features.find((feature) => feature.commands?.[name]);
    if (feature) this.guard(feature, cx, () => feature.commands[name](this, cx));
  }

  // True when a feature took the key.
  featureKey(event, cx) {
    if (!this.pr) return false;
    const pressed = (event.modifiers.shift ? "shift-" : "") + event.key;
    for (const feature of features) {
      const name = feature.keys?.[pressed];
      if (!name) continue;
      let takes = false;
      this.guard(feature, cx, () => { takes = !feature.when || feature.when(this, pressed) !== false; });
      if (!takes) continue;
      this.unpeek(cx);
      this.guard(feature, cx, () => feature.commands[name](this, cx));
      cx.notify();
      return true;
    }
    return false;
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
    if (this.fixed) return; // Its pull request does not come from the tab.
    this.found = null;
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
    if (!quiet) this.phase = "loading";
    cx.notify();
    let moved = false; // The folder or the branch is not the one of the pull request on screen.
    try {
      const on = this.machine;
      let where = this.fixed;
      if (!where) {
        if (!this.termPane()) this.terminal = this.findTerminal();
        const pane = this.termPane();
        if (!pane?.cwd) { this.seen = null; return this.fail("no-terminal", "", quiet); }
        const linked = await loadLink(this.terminal), turned = keyOf(linked) !== keyOf(this.linked);
        moved = turned || (!linked && (this.seen?.cwd !== pane.cwd || this.seen?.branch !== pane.branch));
        this.linked = linked;
        this.seen = { cwd: pane.cwd, branch: pane.branch };
        if (linked) { this.why = null; this.found = linked; }
        else if (turned) this.found = this.why = null;
        if (reuse && !moved && this.why) return await this.loadLocal(pane.cwd, on, this.why, quiet, cx);
        if (!linked && (!reuse || moved || !this.found)) {
          this.found = this.why = null;
          const answer = await this.github.resolve(pane.cwd, on);
          if (!answer.ok) {
            if (await this.gone(answer.reason, pane.cwd, on)) return this.fail("no-dir", answer.message, quiet);
            if (quiet && !moved && this.pr && !this.pr.local && KEEPS_SCREEN.has(answer.reason)) return this.fail(answer.reason, answer.message, quiet);
            return await this.loadLocal(pane.cwd, on, answer, quiet && !moved, cx);
          }
          this.found = answer.where;
        }
        where = this.found;
      }
      const shown = this.pr && this.pr.host === where.host && this.pr.repo === where.owner + "/" + where.name && this.pr.number === where.number;
      const known = reuse && shown && this.diffText !== null ? { key: diffKey(this.pr), diff: this.diffText } : undefined;
      const loaded = await this.github.load(where, { on }, known);
      if (!loaded.ok) return this.fail(loaded.reason, loaded.message, quiet && !moved);
      this.readAt = Date.now();
      this.show(loaded);
      this.each("shown", cx);
    } catch (error) {
      this.fail("error", String(error?.message ?? error), quiet && !moved);
    } finally {
      this.loading = false;
      this.loadedAt = Date.now();
      cx.notify();
    }
    const again = this.again;
    this.again = null;
    if (again) await this.load(cx, Boolean(this.pr), again === "reuse");
  }

  async loadLocal(cwd, on, why, quiet, cx) {
    this.why = LOCAL_REASONS.has(why.reason) ? { reason: why.reason, message: why.message } : null;
    const loaded = this.why && await this.local.load(cwd, on);
    if (loaded && !loaded.ok && quiet && this.pr?.local) { this.note = this.failed = { text: "Git did not give the changes: " + loaded.message, error: true }; return; }
    if (!loaded?.ok) return this.fail(why.reason, why.message, quiet);
    const local = loaded.local;
    this.show({
      pr: { ...local, local: true, why: this.why, host: "local", repo: local.cwd, number: 0, title: local.branch, body: "", author: "", head: local.branch, base: local.base ?? "HEAD", comments: [], reviews: [], threads: [], more: false },
      diff: loaded.diff, diffMessage: null,
    });
    this.each("shown", cx);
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

  // A refresh that fails keeps the pull request on screen. quiet is false when the branch or
  // the folder changed: then the pull request on screen is not the one of the terminal.
  fail(reason, message, quiet) {
    if (quiet && this.pr && (this.fixed || KEEPS_SCREEN.has(reason))) { this.note = this.failed = { text: "Refresh failed: " + message, error: true }; return; }
    this.phase = "empty";
    this.empty = { reason: EMPTY[reason] ? reason : "error", message };
    this.pr = this.where = this.readAt = null;
    this.sel = this.picked = this.confirm = this.rest = this.peek = null;
  }

  show({ pr, diff, diffMessage }) {
    const key = pr.local ? storageKey(pr) : "pr.drafts:" + prKey(pr);
    if (!pr.local) this.store.move(storageKey(pr), key);
    this.drafts = this.store.read(key); // Each time: another pane on the same pull request can change them.
    if (key !== this.draftKey) {
      this.draftKey = key;
      this.before = null;
      this.sel = this.picked = this.confirm = null;
      this.diffText = undefined; // Not null: null is a diff that GitHub refused, and it must replace the last one.
      this.open = new Set();
      for (const kept of [this.folds, this.whole, this.closed, this.heights, this.replies]) kept.clear();
      this.replying = null;
      this.filter = "all";
      this.limit = MAX_CARDS;
      this.view = pr.local ? "files" : "conversation";
    }
    if (diff !== this.diffText) {
      this.diffText = diff;
      this.diff = parseDiff(diff ?? "");
      this.grown = { gaps: gapsOf(this.diff), sizes: new Map(), lines: new Map() };
      this.reading = new Set();
      if (this.diff.files.length === 1) this.open.add(this.diff.files[0].path);
      this.digits = Math.max(3, String(this.diff.rows.reduce((most, row) => Math.max(most, row.new ?? 0, row.old ?? 0), 0)).length);
      if (this.sel?.kind === "lines") this.sel = null;
      this.rest = this.peek = null;
    }
    if (pr.local) Object.assign(pr, { changedFiles: this.diff.files.length, additions: this.diff.files.reduce((sum, file) => sum + file.add, 0), deletions: this.diff.files.reduce((sum, file) => sum + file.del, 0) });
    // "Confirm" is for the commit, the base and the state that the person saw.
    if (this.confirm && (diffKey(pr) !== diffKey(this.pr) || pr.state !== this.pr.state)) {
      this.confirm = null;
      this.note = { text: "The pull request " + (pr.state !== this.pr.state ? "is now " + pr.state.toLowerCase() : "has a new commit or base") + ". Press the button again.", error: true };
    }
    if (this.note === this.failed) this.note = null; // A read that is good takes away what a failed one said.
    this.pr = pr;
    this.where = pr.local ? null : { host: pr.host, owner: pr.owner, name: pr.name, number: pr.number };
    this.diffMessage = diffMessage;
    this.entries = timeline(pr);
    this.story = story(pr);
    if (this.replying && !this.thread(this.replying)) this.replying = null;
    this.compare();
    this.phase = "ready";
    this.relayout();
  }

  relayout() {
    // The search and the open files do not change the full layout, which is slow to make for
    // a long diff. Its parts are replaced, never changed in place.
    const made = [this.diff, this.pr.threads, this.drafts, this.grown];
    if (!this.made || made.some((part, index) => part !== this.made[index])) this.full = layoutItems(...(this.made = made));
    const words = this.query.split(/\s+/).filter(Boolean);
    const passes = (file) => (!this.only || file.status === this.only) && words.every((word) => file.path.toLowerCase().includes(word));
    this.layout = visibleLayout(this.full, this.diff, passes, (file) => this.open.has(file.path),
      (thread) => (this.shows(thread) ? cardRows(thread, { all: this.whole.has(thread.id), replying: this.replying === thread.id, closed: this.closed.has(thread.id) }) : null));
    // The widest line on screen, in columns: enough room for it.
    this.longest = this.layout.items.reduce((most, row) => (isLine(row) ? Math.max(most, columns(row.text)) : most), 0);
    const sel = this.sel;
    const gone = sel && (sel.kind === "lines" ? !this.layout.at.has(sel.a) || !this.layout.at.has(sel.b)
      : sel.kind === "thread" ? !this.pr.threads.some((thread) => thread.id === sel.id)
      : sel.kind === "draft" ? !this.drafts.some((draft) => draft.id === sel.id)
      : sel.id !== "body" && !this.entries.some((entry) => entry.key === sel.id));
    if (this.peek && this.layout.at.get(this.peek.key) !== this.peek.index) this.peek = null; // Its line moved or left.
    if (gone) this.sel = this.confirm = null; // A question about a thing that is gone goes with it.
    this.resize();
  }

  // The heights of the rows of the diff: after a new layout, a measured text, another width or font.
  resize() {
    const size = codeSize(), row = this.rowPx = rowHeight(size), items = this.layout.items, box = cardBox(this, size);
    const sizes = items.map((item) => heightOf(this, item, row, box));
    this.tops = topsOf(sizes);
    this.sizes = sizes.every((height) => height === row) ? row : sizes;
    if (this.aim) this.goNear(this.aim);
  }

  // Puts the row with this key in the middle, with the code above it in view. The heights above it
  // can be a guess: then it goes there again when they are measured (see resize).
  goNear(key) {
    const index = this.layout.at.get(key);
    this.aim = index === undefined || isMeasured(this, codeSize()) ? null : key;
    if (index !== undefined) this.scroll.scroll_to_item(index, "center"); // "top" is the nearest edge, which can be the bottom.
  }

  // ---- Threads: shown, hidden, answered ------------------------------------------

  // An open thread is shown and a resolved one is hidden, until the person says something else.
  // The code and the conversation use the same answer. It stays after Refresh.
  shows(thread) { return this.folds.get(thread.id) ?? !thread.resolved; }

  fold(threads, shown, cx) {
    this.touch(cx);
    this.aim = null;
    for (const thread of threads) this.folds.set(thread.id, shown);
    this.relayout();
    cx.notify();
  }

  // The threads that have a place in the code of a file.
  placed(path) { return this.pr.threads.filter((thread) => thread.path === path && this.full.at.has("t" + thread.id)); }

  showThreads(file, shown, cx) { this.fold(this.placed(this.diff.files[file].path), shown, cx); }

  // The threads whose code is gone have no line: the conversation shows them with their old code.
  showOutdated(file, cx) {
    const path = this.diff.files[file].path, thread = this.pr.threads.find((thread) => thread.path === path && !this.full.at.has("t" + thread.id));
    if (thread) this.showEntry("t" + thread.id, cx);
  }

  showInCode(thread, cx) {
    this.select({ kind: "thread", id: thread.id }, cx);
    this.goToItem("t" + thread.id, cx);
  }

  // The thread that a command is for: the selected one, in the code or in the conversation.
  current() {
    const sel = this.sel, id = sel?.kind === "thread" ? sel.id : sel?.kind === "entry" && sel.id[0] === "t" ? sel.id.slice(1) : null;
    return (id && this.thread(id)) || null;
  }

  // Key "c": the selected thread, else the threads of the selected line, else those of its file, else all.
  toggleThreads(cx) {
    const current = this.current(), item = this.sel?.kind === "lines" ? this.layout.items[this.layout.at.get(this.sel.b)] : null;
    const threads = current ? [current] : item ? this.full.beside.get(item.n) ?? this.placed(this.diff.files[item.file].path)
      : this.view === "files" ? this.pr.threads.filter((thread) => this.full.at.has("t" + thread.id)) : this.pr.threads;
    if (threads.length) this.fold(threads, !threads.some((thread) => this.shows(thread)), cx);
  }

  startReply(thread, cx) {
    if (!thread) { this.note = { text: "Select a comment first.", error: true }; return cx.notify(); }
    if (!thread.canReply) { this.note = { text: "GitHub does not let you reply to this thread.", error: true }; return cx.notify(); }
    this.select(this.view === "files" ? { kind: "thread", id: thread.id } : { kind: "entry", id: "t" + thread.id }, cx);
    if (this.replying !== thread.id) {
      this.replying = null; // The next line is not a change by the person.
      this.replyInput.set_value(this.replies.get(thread.id) ?? "");
      this.replying = thread.id;
    }
    this.closed.delete(thread.id);
    this.fold([thread], true, cx);
    this.replyInput.focus();
    const index = this.layout.at.get("w" + thread.id);
    if (this.view === "files" && index !== undefined) this.reveal(index);
  }

  // Closes or opens the replies of a thread, with its reply box. The text in the box stays.
  toggleReplies(thread, cx) {
    this.touch(cx);
    this.aim = null;
    if (!this.closed.delete(thread.id)) {
      this.closed.add(thread.id);
      if (this.typing && this.typingIn === this.replyInput && this.replying === thread.id) this.focus.focus();
    }
    this.relayout();
    cx.notify();
  }

  // The text stays: Reply on the same thread shows it again.
  endReply(cx) {
    this.replying = this.confirm = null;
    this.relayout();
    this.focus.focus();
    cx.notify();
  }

  sendThread(thread, cx) {
    this.select(this.view === "files" ? { kind: "thread", id: thread.id } : { kind: "entry", id: "t" + thread.id }, cx);
    this.send(cx);
  }

  // A comment on the pull request has no thread on GitHub: an answer is a new comment with a quote.
  quoteReply(comment, cx) {
    this.touch(cx);
    const before = this.input.value().trimEnd();
    this.input.set_value((before ? before + "\n\n" : "") + "> @" + comment.author + " wrote:\n" + comment.body.trim().split(/\r?\n/).map((line) => "> " + line).join("\n") + "\n\n");
    this.select(null, cx);
    this.input.focus();
  }

  // ---- What is new ------------------------------------------------------------

  // After a read: what the person did not see yet.
  compare() {
    const pr = this.pr;
    this.setUnseen([]);
    if (pr.local) return;
    this.before ??= { headOid: pr.headOid, checks: pr.checks, state: pr.state };
    const key = "pr.seen:" + prKey(pr), items = itemsOf(pr), stored = idsOf(shared(key)), ids = keepIds(stored, items);
    if (JSON.stringify(ids) !== JSON.stringify(stored)) setShared(key, { ids });
    this.setUnseen(unseenOf(ids, items));
  }

  // Each card and each thread row asks isNew, so the keys of the cards are in a set.
  setUnseen(items) {
    this.unseen = items;
    this.newKeys = new Set(items.map((item) => item.key));
  }

  isNew(key) { return this.newKeys.has(key); }

  markSeen(items) {
    if (!items.length) return;
    const key = "pr.seen:" + prKey(this.pr), ids = new Set(items.map((item) => item.id));
    setShared(key, { ids: addIds(idsOf(shared(key)), ids) });
    this.setUnseen(this.unseen.filter((item) => !ids.has(item.id)));
  }

  readAll(cx) {
    this.touch(cx);
    this.markSeen(this.unseen);
    this.before = { headOid: this.pr.headOid, checks: this.pr.checks, state: this.pr.state };
    cx.notify();
  }

  // Opens the first new thing: a thread below its line, the others in the conversation.
  nextNew(cx) {
    const item = this.unseen[0];
    if (!item) return;
    if (item.thread) { this.whole.add(item.thread); this.closed.delete(item.thread); } // The new reply can be in a part that is hidden.
    if (item.thread && this.full.at.has(item.key)) return this.showInCode(this.thread(item.thread), cx);
    this.showEntry(item.key, cx);
  }

  // Goes to a card of the conversation.
  showEntry(key, cx) {
    this.view = "conversation";
    if (!this.story.some((entry) => entry.key === key && passes(entry, this.filter))) this.filter = "all";
    this.select({ kind: "entry", id: key }, cx);
    const thread = this.current();
    if (thread) this.fold([thread], true, cx);
    const { cards, hidden } = this.cards();
    // Before the cards are the status, the filters, the description and the button for older ones.
    this.cardScroll.scroll_to_item(cards.findIndex((entry) => entry.key === key) + 2 + (this.filter === "open" ? 0 : 1) + (hidden ? 1 : 0));
  }

  // The newest entries, the first older ones that are new, and the selected one.
  cards() {
    const entries = this.story.filter((entry) => passes(entry, this.filter)), older = entries.length - this.limit;
    let room = MAX_OLD_NEW;
    const cards = entries.filter((entry, index) => index >= older || (this.sel?.kind === "entry" && this.sel.id === entry.key) || (this.isNew(entry.key) && room-- > 0));
    return { cards, hidden: entries.length - cards.length };
  }

  age() { return this.pr && !this.pr.local && this.readAt ? age(this.readAt, Date.now()) : ""; }

  // Reads the folder and the branch of the terminal, and git for a branch with no pull
  // request. GitHub is asked only when the folder or the branch changed.
  tick(cx) {
    if (this.pr) this.each("tick", cx);
    if (this.age() !== this.aged) cx.notify();
    const shown = window();
    if (shown?.visible === false || shown?.active === false) return;
    if (focused()?.tab !== this.tab) return; // The pane is in a tab that is not shown.
    if (this.loading || this.busy || this.confirm || this.typing) return;
    if (!this.fixed && !this.termPane()) this.terminal = this.findTerminal() ?? this.terminal; // It was closed, or there was none.
    const pane = this.termPane();
    const moved = !this.fixed && !this.linked && pane?.cwd && (pane.cwd !== this.seen?.cwd || pane.branch !== this.seen?.branch);
    if (moved) this.reload(cx, true);
    // quiet: also an empty screen stays while git works, after a read that failed.
    else if (this.why && Date.now() - this.loadedAt > LOCAL_STALE_MS) cx.spawn((cx) => this.load(cx, true, true));
  }

  // The session can get another pull request while the pane is open.
  follow(cx) {
    const shown = window();
    if (this.fixed || shown?.visible === false || focused()?.tab !== this.tab) return;
    if (this.loading || this.busy || this.confirm || this.typing) return;
    cx.spawn(async (cx) => {
      const linked = await loadLink(this.terminal);
      if (keyOf(linked) !== keyOf(this.linked) && !this.loading && !this.busy && !this.confirm && !this.typing) await this.load(cx, Boolean(this.pr), false);
    });
  }

  // Back to the pull request of the folder.
  unlink(cx) {
    this.note = null;
    cx.spawn(async (cx) => { await dropLink(this.terminal); await this.load(cx, Boolean(this.pr), false); });
  }

  // ---- Files: open, closed, searched ------------------------------------------

  toggleFile(path, cx) {
    this.touch(cx);
    if (this.open.delete(path)) this.grown = shrink(this.grown, this.diff, path); else this.open.add(path);
    this.relayout();
    cx.notify();
  }

  // Opens every file on screen, or closes all when one of them is open.
  toggleAll(cx) {
    this.touch(cx);
    const shown = this.layout.fileAt.map((index) => this.diff.files[this.layout.items[index].file].path);
    if (shown.some((path) => this.open.has(path))) { this.open.clear(); this.grown = { ...this.grown, sizes: new Map() }; } else for (const path of shown) this.open.add(path);
    this.relayout();
    cx.notify();
  }

  // ---- The lines between the hunks -----------------------------------------------

  // The lines that a row of the list stands for: a number, or null when the file was not read yet.
  hiddenAt(item) { return leftOf(this.grown, this.diff, itemKey(item)); }

  isReading(item) { return this.reading.has(this.diff.files[item.file].path) && this.grown.gaps.has(itemKey(item)); }

  // Is there code of the same file above this gap?
  isBetween(item) { return this.grown.gaps.get(itemKey(item))?.from > 1; }

  // What a click on the row does: 20 lines more, or all when there are not more than that.
  nextPart(item) {
    const left = this.hiddenAt(item);
    return left !== null && left <= STEP ? "all" : item.kind === "more" ? "down" : "up";
  }

  // Key "x": the gap nearest to the selected line, in its file.
  expandNear(cx) {
    const items = this.layout.items, at = this.sel?.kind === "lines" ? this.layout.at.get(this.sel.b) : this.sel?.kind === "thread" ? this.layout.at.get("t" + this.sel.id) : undefined;
    const isGap = (item) => item && (item.kind === "hunk" || item.kind === "more") && this.hiddenAt(item) !== 0;
    let up = at, down = at;
    while (up !== undefined || down !== undefined) {
      for (const index of [up, down]) if (index !== undefined && isGap(items[index])) return cx.spawn((cx) => this.expand(items[index], this.nextPart(items[index]), cx));
      up = up > 0 && items[up].kind !== "file" ? up - 1 : undefined;
      down = down !== undefined && items[down + 1] && items[down + 1].kind !== "file" ? down + 1 : undefined;
    }
    this.note = { text: at === undefined ? "Select a line first." : "This file has no hidden lines, or it is closed." };
    cx.notify();
  }

  // how: see grow() in expand.js. The file is read one time, for all its gaps.
  async expand(item, how, cx) {
    const key = itemKey(item), file = this.diff.files[item.file], reading = this.reading, pr = this.pr;
    if (reading.has(file.path)) return;
    if (!this.grown.lines.has(file.path)) {
      reading.add(file.path);
      cx.notify();
      const answer = pr.local ? await this.local.file(pr.repo, file.path, this.machine) : await this.github.file(pr, file.path, { on: this.machine });
      reading.delete(file.path);
      if (reading !== this.reading) return; // Another diff came meanwhile.
      const lines = answer.ok ? textLines(answer.text) : null;
      if (!lines || !fits(this.diff, file, lines)) {
        this.note = { text: lines ? "The file is not the version of this diff. Press Refresh." : "The file did not come: " + answer.message, error: true };
        return cx.notify();
      }
      this.grown = { ...this.grown, lines: new Map(this.grown.lines).set(file.path, lines) };
      this.digits = Math.max(this.digits, String(lines.length).length);
    }
    if (this.hiddenAt(item) === 0) this.note = { text: "The file ends here." };
    this.grown = grow(this.grown, this.diff, key, how);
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
    const key = sel?.kind === "thread" ? "t" + sel.id : sel?.kind === "entry" ? sel.id : null;
    if (key) this.markSeen(this.unseen.filter((item) => item.key === key));
    cx.notify();
  }

  // A click on an item of the diff: that one line. The same line again: nothing selected.
  // With Shift: from the first line of the selection to this line.
  clickItem(key, cx) {
    if (this.drag?.moved || Date.now() - this.dragEnd < DRAG_CLICK_MS) return;
    const item = this.layout.items[this.layout.at.get(key)], hit = this.hit?.key === key ? this.hit : null;
    this.hit = null;
    if (!item) return;
    if (item.kind === "file") return this.toggleFile(this.diff.files[item.file].path, cx);
    const button = hit && buttonAt(this, item, cardBox(this, codeSize()), hit);
    if (button) { this.touch(cx); return button.off ? undefined : button.run(this, cx); }
    const left = item.kind === "hunk" || item.kind === "more" ? this.hiddenAt(item) : 0;
    if (left !== 0 && !this.shift) { this.touch(cx); return cx.spawn((cx) => this.expand(item, this.nextPart(item), cx)); }
    if (item.kind === "bar" || item.kind === "more") return;
    if (item.kind === "earlier") { this.whole.add(item.thread.id); this.relayout(); return cx.notify(); }
    if (item.kind === "replies") return this.toggleReplies(item.thread, cx);
    if (item.kind === "reply" && hit) this.replyInput.focus();
    if (isCard(item)) return this.select({ kind: "thread", id: item.thread.id }, cx);
    const beside = hit && hit.x < BADGE && this.full.beside.get(item.n);
    if (beside) return this.fold(beside, beside.some((thread) => !this.shows(thread)), cx);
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
    // The folder of the terminal can be another repository than the one of the props.
    const dir = this.worktree()?.dir;
    const at = dir ? { cwd: dir, on: null } : { cwd: this.fixed || this.linked ? null : this.termPane()?.cwd ?? null, on: this.machine };
    openOverlay({ mod: "pr-menu", kind: "popup", width: 260, height: 90, props: { path, ...at } });
  }

  // The index in layout.items of the item under the pointer, from an event on the box
  // of the diff. Event positions are window px; the list counts in layout px. inside:
  // null when the pointer is not on an item (outside the box, or on a scrollbar).
  pointIndex(event, inside) {
    const at = event.local_position, box = event.bounds, count = this.layout.items.length;
    if (!at || !count) return null;
    const zoom = settings().zoom ?? 1, x = at.x / zoom, y = at.y / zoom;
    const down = y + this.scroll.offset().y, index = rowAt(this.tops, down);
    if (!inside) return index;
    if (!box || x < 0 || y < 0 || x > box.width / zoom - SCROLLBAR || y > box.height / zoom - SCROLLBAR) return null;
    return down < this.tops[count] ? index : null;
  }

  // The left button goes down on a line: a drag can start. The line is selected by the
  // click (clickItem), not here, so a press that does not move is one click.
  press(event, cx) {
    this.unpeek(cx);
    this.shift = Boolean(event.modifiers?.shift);
    this.drag = this.aim = this.hit = null;
    const index = this.pointIndex(event, true), item = this.layout.items[index ?? -1], zoom = settings().zoom ?? 1;
    if (item) this.hit = { key: itemKey(item), x: event.local_position.x / zoom + this.side.offset().x, y: event.local_position.y / zoom + this.scroll.offset().y - this.tops[index] };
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
    const row = rowHeight(codeSize()), y = event.local_position.y / (settings().zoom ?? 1);
    const view = this.scroll.viewport_size().height, top = rowAt(this.tops, this.scroll.offset().y);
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
    const size = codeSize(), zoom = settings().zoom ?? 1, row = rowHeight(size);
    const width = event.bounds.width / zoom, height = event.bounds.height / zoom;
    // Text cannot be measured here. ASCII has the width of the code font, and each other
    // character counts as wide, in any language: some lines that just fit pass too.
    const wide = item.text.slice(0, MAX_LINE).replace(/[\t -~]/g, "").length;
    if (columns(item.text) * charWidth(size) + wide * (size - charWidth(size)) <= width - 2 * this.gutter(size) - 40) return;
    const least = PEEK_HEAD + row + 14; // The header and one line of text.
    const top = this.tops[index] - this.scroll.offset().y, under = height - top - row, below = under >= Math.max(least, Math.min(top, height * 0.4));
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
    const top = this.tops[index], end = this.tops[index + 1], view = this.scroll.viewport_size().height, at = this.scroll.offset().y;
    if (view === 0 || top < at || end > at + view - rowHeight(codeSize())) this.scroll.scroll_to_item(index, "center");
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
    // A thread that is hidden is not a stop: "Show hidden" or the mark of its line brings it back.
    if (kind === "thread") { for (const thread of this.pr.threads) if (this.shows(thread) && this.full.at.has("t" + thread.id)) this.open.add(thread.path); this.relayout(); }
    const places = kind === "thread" ? this.layout.threadAt : this.layout.fileAt;
    if (!places.length) {
      if (kind === "thread") this.note = { text: this.pr.threads.some((thread) => !thread.resolved && this.full.at.has("t" + thread.id)) ? "The comments are hidden. Press c to show them." : "No open comment has a line in this diff. Conversation shows all of them." };
      return cx.notify();
    }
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
    if (item.kind === "thread") this.goNear(itemKey(item)); else this.scroll.scroll_to_item(index, "center");
  }

  // Shows the item with this key (see itemKey): its file opens, and a filter that hides it goes.
  goToItem(key, cx) {
    const item = this.full.items[this.full.at.get(key) ?? -1];
    if (!item) return;
    this.view = "files";
    this.open.add(item.thread?.path ?? item.draft?.path ?? this.diff.files[item.file].path);
    if (item.thread) this.folds.set(item.thread.id, true);
    this.relayout();
    if (!this.layout.at.has(key)) {
      this.only = null;
      this.query = "";
      this.search.set_value("");
      this.relayout();
    }
    if (item.thread) this.goNear(key); else this.scroll.scroll_to_item(this.layout.at.get(key), "center");
    cx.notify();
  }

  // The selected rows of the diff.
  rows() {
    if (this.sel?.kind !== "lines") return [];
    const [a, b] = this.range();
    return this.layout.items.slice(a, b + 1).filter((item) => item.n !== undefined)
      .map((row) => ({ kind: row.kind, path: this.diff.files[row.file].path, old: row.old, new: row.new, text: row.text }));
  }

  // ---- Send to agent ----------------------------------------------------------

  // The folder that a review by an agent made for this pull request, or null.
  worktree() { return this.where && shared("pr.worktree:" + prKey(this.where)); }

  // The terminal that gets the text: the agent of the worktree for a pane that was opened
  // on a pull request, else the agent of the tab.
  target() {
    const own = this.fixed && this.worktree()?.terminal;
    if (own && terminals().some((terminal) => terminal.address === own && terminal.state === "live")) return own;
    if (!this.termPane()) this.terminal = this.findTerminal();
    return this.terminal;
  }

  // The selected thing as text for the agent, or null.
  block() {
    const pr = this.pr, sel = this.sel;
    if (!pr) return null;
    if (this.picked) return textBlock(this.picked);
    if (!sel) return null;
    if (sel.kind === "lines") { const [a, b] = this.range(); return linesBlock(this.diff, this.layout.items.slice(a, b + 1).filter((item) => item.n !== undefined)); }
    if (sel.kind === "thread") return threadBlock(this.thread(sel.id));
    if (sel.kind === "draft") return draftBlock(this.drafts.find((draft) => draft.id === sel.id));
    if (sel.id === "body") return descriptionBlock(pr);
    const entry = this.entries.find((entry) => entry.key === sel.id);
    return entry.kind === "comment" ? commentBlock(entry.comment) : entry.kind === "review" ? reviewBlock(entry.review) : threadBlock(entry.thread);
  }

  // What the person typed about the selected thing: the reply box of the selected thread, and the
  // box below when it is on screen (see panel). A draft has its text in its block.
  message() {
    const sel = this.sel, open = this.replying && this.current()?.id === this.replying;
    const below = !this.pr.local && (this.picked || sel?.kind === "lines" || sel?.kind === "entry");
    return [open ? this.replyInput.value().trim() : "", below ? this.text() : ""].filter(Boolean).join("\n\n");
  }

  send(cx) {
    const block = this.block();
    if (!block) { this.note = { text: "Select a line, a comment or some text first.", error: true }; return cx.notify(); }
    const message = this.message();
    if (!this.paste(withMessage(block, message), cx)) return;
    if (message) this.note = { text: this.note.text.replace(/\.$/, ", with your comment.") };
    // The comment on these lines must not go out again with the next lines. Other text stays: it
    // can also be the answer to the thread, or the summary of the review.
    if (this.sel?.kind === "lines" && !this.picked) this.input.set_value("");
    cx.notify();
  }

  // Puts the text in the input of an agent, without Enter, and says if that was possible.
  // If not, the text is in the clipboard. terminal.paste has no target: it goes to the
  // focused terminal, so pane.focus comes first.
  paste(text, cx, terminal = this.target()) {
    const pane = terminal && panes().find((pane) => pane.terminal === terminal);
    const agent = agents().find((agent) => agent.address === terminal);
    const kept = !terminal ? "this tab has no terminal" : !pane || pane.tab !== focused()?.tab ? "its pane is not shown" : agent?.status === "blocked" ? "the agent waits for your answer" : null;
    cx.write_to_clipboard(sanitize(text));
    if (kept) {
      notify({ title: "Copied the block", body: "Not put in the input: " + kept + ".", level: "warning", timeout: 5000 });
      this.note = { text: "Copied. Not put in the input: " + kept + ".", error: true };
    } else {
      run("pane.focus", { terminal });
      run("terminal.paste");
      this.note = { text: "Put in the input of " + terminal + "." };
    }
    cx.notify();
    return !kept;
  }

  // ---- Writes -----------------------------------------------------------------

  text() { return this.input.value().trim(); }

  // A public write: it runs after "Confirm". question is what the bar asks, label what the write is.
  // local: the action changes nothing on GitHub, so nothing is read again after it.
  ask(question, label, action, cx, { local = false } = {}) {
    this.confirm = { question, label, action, local };
    this.note = null;
    cx.notify();
  }

  runConfirmed(cx) {
    const pending = this.confirm;
    if (!pending || this.busy) return;
    this.confirm = null;
    if (pending.local) this.runs(pending.label, pending.action, cx); else this.work(pending.label, pending.action, cx);
  }

  // Runs a write to GitHub, shows how it ended, then reads the pull request again.
  work(label, action, cx) { this.start(label, action, cx, (cx) => this.load(cx, true, true)); }

  // The same for an action on this computer: GitHub is not read.
  runs(label, action, cx) { this.start(label, action, cx); }

  // A question to GitHub about this pull request, for a feature.
  async graphql(query, strings, numbers) {
    if (!this.where) return { ok: false, message: "This branch has no pull request." };
    return await this.github.graphql(this.where, query, strings, numbers, { on: this.machine });
  }

  start(label, action, cx, after) {
    if (this.busy) return;
    this.busy = label;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let result;
      try {
        result = await action(cx) ?? { ok: true };
      } catch (error) {
        result = { ok: false, message: String(error?.message ?? error) };
      }
      this.busy = null;
      // The action, or the hook of a feature in it, can have said more than "Done".
      if (!result.ok) this.note = { text: result.message, error: true }; else this.note ??= { text: "Done: " + label };
      cx.notify();
      await after?.(cx);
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

  reply(cx, thread = this.thread(this.replying)) {
    const body = this.replyInput.value().trim(), pr = this.pr;
    if (!thread || this.replying !== thread.id) return; // A press on a button of a frame from before the thread went away.
    if (!body) { this.note = { text: "Write the reply first.", error: true }; return cx.notify(); }
    this.ask("Post this reply on " + thread.path + (thread.line == null ? "" : ":" + thread.line) + "? " + quote(body), "Reply", async () => {
      const result = await this.github.reply(pr, thread, body);
      if (!result.ok) return result;
      this.replies.delete(thread.id);
      if (this.replying !== thread.id) return result;
      this.replying = null;
      this.replyInput.set_value("");
      this.relayout();
      return result;
    }, cx);
  }

  resolve(cx, asked = this.current()) {
    const thread = asked && this.thread(asked.id);
    if (!thread) return; // See reply().
    const to = !thread.resolved;
    if (to ? !thread.canResolve : !thread.canUnresolve) { this.note = { text: "GitHub does not let you change this thread.", error: true }; return cx.notify(); }
    const pr = this.pr;
    this.work(to ? "Resolve the thread" : "Unresolve the thread", async () => {
      const result = await this.github.setResolved(pr, thread, to);
      if (result.ok) this.folds.delete(thread.id); // A thread that is resolved now hides, as on GitHub.
      return result;
    }, cx);
  }

  // A draft stays on this machine until the review is submitted.
  addDraft(cx) {
    if (this.sel?.kind !== "lines") return;
    const body = this.text();
    const [a, b] = this.range();
    const target = commentTarget(this.diff, this.layout.items, a, b);
    if (target.error || !body) { this.note = { text: target.error ?? "Write the comment first.", error: true }; return cx.notify(); }
    const draft = { id: Date.now().toString(36) + "-" + this.serial++ + "-" + Math.random().toString(36).slice(2, 6), ...target, body };
    this.changeDrafts((drafts) => [...drafts, draft], cx);
    this.input.set_value("");
    this.select({ kind: "draft", id: draft.id }, cx);
  }

  // The only way to write the drafts of this pull request: make gets the stored list, not the
  // one on screen, and there is no await between the read and the write.
  changeDrafts(make, cx) {
    this.drafts = this.store.change(this.draftKey, make);
    if (this.pr) this.relayout();
    cx.notify();
  }

  // The drafts that a review sends. A finding that the person did not accept is not one of them.
  ready() { return this.drafts.filter(isReady); }

  // key says which pull request the draft is of: a submit that ends after the pane
  // went to another pull request must not touch the drafts on screen.
  dropDraft(id, key = this.draftKey) {
    const kept = this.store.change(key, (drafts) => drafts.filter((draft) => draft.id !== id));
    if (key !== this.draftKey) return;
    this.drafts = kept;
    if (this.pr) this.relayout();
  }

  // The text in the box is the summary of the review when the box is not a comment on lines. A reply has its own box.
  typed() {
    return this.sel?.kind === "lines" ? "" : this.text();
  }

  // What the features add to the summary: { text } or { error } for each one.
  // sending: this text goes out now, so a feature can keep what it gave for submitted().
  additions(sending = false) {
    return features.map((feature) => {
      try { return { text: String(feature.summary?.(this, sending) ?? "").trim() }; } catch (error) { return { error: problem(feature, error) }; }
    });
  }

  summary(additions = this.additions()) {
    return [this.typed(), ...additions.map((added) => added.text)].filter(Boolean).join("\n\n");
  }

  // Why the review cannot be submitted with this event, or null.
  blocked(event) {
    const pr = this.pr;
    if (pr.local) return "This branch has no pull request.";
    if (pr.state !== "OPEN" && pr.state !== "DRAFT") return "The pull request is " + pr.state.toLowerCase() + ".";
    if (event !== "COMMENT" && pr.mine) return "GitHub does not let you review your own pull request this way.";
    const lost = this.layout.unplaced.filter(isReady).length, nothing = !this.ready().length && !pr.pendingReviewId && !this.summary();
    if (lost) return lost + (lost === 1 ? " draft comment does" : " draft comments do") + " not match the diff now. Delete " + (lost === 1 ? "it" : "them") + " first.";
    if (event === "COMMENT" && nothing) return "Add a comment to a line, or write a summary in the box.";
    if (event === "REQUEST_CHANGES" && nothing) return "Say what must change: add a comment to a line, or write a summary in the box.";
    return null;
  }

  submit(event, cx) {
    this.drafts = this.store.read(this.draftKey); // Another pane can have changed them.
    this.relayout();
    const why = this.blocked(event);
    if (why) { this.note = { text: why, error: true }; return cx.notify(); }
    const pr = this.pr, additions = this.additions(), typed = this.typed(), body = this.summary(additions), key = this.draftKey;
    const drafts = this.ready(), count = drafts.length, stay = this.drafts.length - count;
    const parts = [count ? count + (count === 1 ? " comment" : " comments") : "", typed ? "the summary in the box" : "",
      ...additions.filter((added) => added.text).map((added) => "this text in the summary: " + quote(printable(added.text))), pr.pendingReviewId ? "your pending review on GitHub" : ""].filter(Boolean);
    const notes = [stay ? stay + (stay === 1 ? " proposed finding stays here." : " proposed findings stay here.") : "", ...additions.filter((added) => added.error).map((added) => "Not in the summary: " + added.error)].filter(Boolean);
    this.ask([EVENTS[event] + " on " + pr.repo + "#" + pr.number + (parts.length ? " with " + parts.join(", ") : "") + "?", ...notes].join(" "), EVENTS[event], async (cx) => {
      // "Confirm" is for the pull request, the drafts and the text that the question showed.
      if (key !== this.draftKey) return { ok: false, message: "The pane shows another pull request. Press the button again." };
      if (JSON.stringify(this.store.read(key).filter(isReady)) !== JSON.stringify(drafts)) return { ok: false, message: "The draft comments changed. Press the button again." };
      if (this.typed() !== typed || JSON.stringify(this.additions(true)) !== JSON.stringify(additions)) return { ok: false, message: "The summary changed. Press the button again." };
      const result = await this.github.submitReview(pr, event, body, drafts, (draft) => this.dropDraft(draft.id, key));
      if (result.ok && typed) this.input.set_value("");
      if (result.ok && key === this.draftKey) this.each("submitted", cx, event); // Not when the pane went to another pull request.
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
      reply: () => this.startReply(this.current(), cx),
      post_reply: () => this.reply(cx),
      toggle_comments: () => this.toggleThreads(cx),
      older: () => { this.limit += MAX_CARDS; },
      next_filter: () => { const names = Object.keys(FILTERS); this.filter = names[(names.indexOf(this.filter) + 1) % names.length]; },
      expand: () => this.expandNear(cx),
      clear: () => this.select(null, cx),
      submit: () => this.submit("COMMENT", cx),
      approve: () => this.submit("APPROVE", cx),
      request_changes: () => this.submit("REQUEST_CHANGES", cx),
      confirm: () => this.runConfirmed(cx),
    };
    if (actions[command]) actions[command](); else this.runFeature(command, cx);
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
    if (this.featureKey(event, cx)) return cx.stop_propagation();
    const command = { j: mods.shift ? "extend_down" : "down", k: mods.shift ? "extend_up" : "up", down: mods.shift ? "extend_down" : "down", up: mods.shift ? "extend_up" : "up",
      n: mods.shift ? "prev_thread" : "next_thread", "]": "next_file", "[": "prev_file", s: "send", r: "refresh", 1: "conversation", 2: "files", enter: "toggle_file", e: "toggle_all", c: "toggle_comments", x: "expand", "/": "search" }[event.key];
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

  header(t, cx) {
    const pr = this.pr;
    this.aged = this.age();
    return h_flex().flex_none().min_h(36).py(5).px(10).gap(8).items_center().flex_wrap().border_b(1).border_color(t.border)
      .when(Boolean(pr), (el) => el
        .child(this.chip(t, pr.local ? ["Local", "accent"] : STATE[pr.state] ?? [pr.state, "muted"]))
        .child(div().flex_1().min_w(160).truncate().font_semibold().child(pr.local ? pr.title : "#" + pr.number + " " + pr.title))
        .child(div().flex_none().text_size(11).text_color(t.ansi2).child("+" + pr.additions))
        .child(div().flex_none().text_size(11).text_color(t.ansi1).child("−" + pr.deletions))
        .when(Boolean(DECISION[pr.decision]), (el) => el.child(this.chip(t, DECISION[pr.decision])))
        .when(Boolean(CHECKS[pr.checks]), (el) => el.child(this.chip(t, CHECKS[pr.checks]))))
      .when(!pr, (el) => el.child(div().flex_1().font_semibold().child("Pull request")))
      .when(this.loading, (el) => el.child(div().flex_none().text_color(t.dim).frames(SPIN, 90)))
      .when(Boolean(this.aged), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(this.aged)))
      .when(Boolean(this.linked), (el) => el.child(this.button(t, "pr-unlink", "Use folder", (cx) => this.unlink(cx), { off: this.loading })))
      .child(this.button(t, "pr-refresh", "Refresh", (cx) => this.refresh(cx), { off: this.loading }))
      .when(Boolean(pr) && !pr.local, (el) => el.child(this.button(t, "pr-open", "Open on GitHub", () => { exec("gh", ["pr", "view", String(pr.number), "--web", "-R", (pr.host === "github.com" ? "" : pr.host + "/") + pr.repo]).catch(() => {}); })))
      .children(pr ? features.flatMap((feature) => this.part(feature, t, () => feature.headerActions?.(this, t, cx))).filter(Boolean) : []);
  }

  tabs(t, more) {
    const pr = this.pr, fresh = (count) => (count ? " · " + count + " new" : "");
    const tab = (id, label) => div().id("pr-tab-" + id).flex_none().h(22).px(8).flex().items_center().rounded(5).text_size(12).cursor_pointer()
      .when(this.view === id, (el) => el.bg(t.selected).font_medium()).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.touch(cx); this.view = id; cx.notify(); }).child(label);
    return h_flex().flex_none().h(32).px(10).gap(4).items_center().border_b(1).border_color(t.border)
      .child(tab("conversation", pr.local ? "Overview" : "Conversation " + (this.entries.length + 1) + fresh(this.unseen.length)))
      .child(tab("files", "Files " + pr.changedFiles + fresh(this.unseen.filter((item) => this.full.at.has(item.key)).length)))
      .children(more.map(({ feature, tab: added, label, error }) => this.part(feature, t, () => { if (error) throw error; return tab(added.id, label); })))
      .when(pr.more, (el) => el.child(div().flex_none().pl(6).text_size(11).text_color(t.blocked).child("GitHub has more comments than this shows.")))
      .child(div().flex_1())
      .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(pr.head + " → " + pr.base + (pr.local ? "" : " · @" + pr.author)));
  }

  // What the last reads found that the person did not see yet.
  news(t) {
    const pr = this.pr, was = this.before;
    if (pr.local) return null;
    const label = (table, value) => table[value]?.[0];
    const changes = [pr.headOid !== was.headOid ? "New commit" : "", label(CHECKS, pr.checks) !== label(CHECKS, was.checks) ? label(CHECKS, pr.checks) ?? "No checks yet" : "", pr.state !== was.state ? "Now " + (label(STATE, pr.state) ?? pr.state).toLowerCase() : ""];
    const texts = [...countNews(this.unseen), ...changes].filter(Boolean);
    if (!texts.length) return null;
    return h_flex().id("pr-news").flex_none().min_h(34).px(10).py(5).gap(8).items_center().border_b(1).border_color(t.border).bg(t.accent + "18").text_size(12)
      .child(div().flex_1().min_w(0).font_semibold().child(texts.join(" · ")))
      .when(this.unseen.length > 0, (el) => el.child(this.button(t, "pr-next-new", "Next new", (cx) => this.nextNew(cx))))
      .child(this.button(t, "pr-read-all", "Mark all as read", (cx) => this.readAll(cx)));
  }

  emptyScreen(t) {
    const reason = this.phase === "empty" ? this.empty.reason : null;
    const seen = this.fixed ? null : this.seen;
    let [what, hint] = reason ? EMPTY[reason] : ["Reading the pull request…", ""];
    let detail = reason && this.empty.message ? this.empty.message : "";
    if (reason === "no-pr") {
      if (this.fixed || this.linked) [what, hint, detail] = [this.empty.message || what, "", ""];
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

  // A comment of the conversation. An image is a link, and the HTML of a bot goes.
  said(comment) { return this.markdown("c" + comment.id, tidy(comment.body)); }

  card(t, key, title, meta, chips, body, buttons = []) {
    const on = this.sel?.kind === "entry" && this.sel.id === key;
    return v_flex().flex_none().rounded(8).border_1().border_color(on ? t.accent : t.border).bg(t.surface)
      .child(h_flex().id("pr-card-" + key).h(30).px(10).gap(8).items_center().rounded_t(8).bg(on ? t.selected : t.raised).cursor_pointer()
        .on_click((_e, cx) => this.select(on && !this.isNew(key) ? null : { kind: "entry", id: key }, cx))
        .child(div().flex_none().max_w(260).truncate().font_semibold().text_size(12).child(title))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(meta))
        .children([...(this.isNew(key) ? [NEW] : []), ...chips].map((chip) => this.chip(t, chip)))
        .children(buttons))
      .when(Boolean(body), (el) => el.child(div().px(10).py(8).text_size(12.5).child(body)));
  }

  // A comment on the pull request itself. One that GitHub hides (spam, outdated) stays closed.
  commentCard(t, entry) {
    const comment = entry.comment, shown = this.folds.get(comment.id) ?? !comment.hidden;
    const meta = "commented · " + when(entry.at) + (comment.edited ? " · edited" : ""), chips = [comment.bot ? ["Bot", "muted"] : null, comment.hidden ? ["Hidden: " + comment.hidden, "muted"] : null].filter(Boolean);
    return this.card(t, entry.key, "@" + comment.author, meta, chips, shown ? this.said(comment) : null, [
      ...(comment.hidden ? [this.button(t, "pr-fold-" + comment.id, shown ? "Hide" : "Show", (cx) => { this.folds.set(comment.id, !shown); cx.notify(); })] : []),
      this.button(t, "pr-quote-" + comment.id, "Quote reply", (cx) => this.quoteReply(comment, cx)),
    ]);
  }

  // One line for a thing that happened: a commit, a push, a request, a label, a merge.
  eventRow(t, key, author, text, at, sha = null) {
    return h_flex().flex_none().min_h(20).px(10).gap(8).items_center().text_size(11.5).text_color(t.muted)
      .child(div().flex_none().w(5).h(5).rounded(3).bg(t.dim))
      .when(Boolean(sha), (el) => el.child(div().flex_none().font_family(settings().font_family ?? "JetBrains Mono").text_color(t.accent).child(sha)))
      .child(div().flex_1().min_w(0).truncate().child(printable("@" + author + (sha ? ": " : " ") + text)))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(when(at)));
  }

  entry(t, entry) {
    if (entry.kind === "comment") return this.commentCard(t, entry);
    if (entry.kind === "thread") return threadCard(this, t, entry);
    if (entry.kind === "review") return this.card(t, entry.key, "@" + entry.review.author, (REVIEW[entry.review.state] ?? "reviewed") + " · " + when(entry.at), entry.review.bot ? [["Bot", "muted"]] : [], entry.review.body ? this.said(entry.review) : null);
    if (entry.kind === "reviewed") return this.eventRow(t, entry.key, entry.review.author, "reviewed with " + entry.count + (entry.count === 1 ? " comment" : " comments"), entry.at);
    if (entry.kind === "event") return this.eventRow(t, entry.key, entry.event.author, entry.event.text, entry.at);
    const { commits, key } = entry, all = commits.length <= MAX_COMMITS || this.folds.get(key), shown = all ? commits : commits.slice(-MAX_COMMITS);
    return v_flex().flex_none().gap(2)
      .when(!all, (el) => el.child(h_flex().px(10).child(this.button(t, "pr-commits-" + key, "Show " + (commits.length - MAX_COMMITS) + " earlier commits", (cx) => { this.folds.set(key, true); cx.notify(); }))))
      .children(shown.map((commit) => this.eventRow(t, commit.id, commit.author, commit.text, commit.at, commit.commit)));
  }

  // Where the review stands: who must still answer, what is open, and if it can be merged.
  status(t) {
    const pr = this.pr, open = pr.threads.filter((thread) => !thread.resolved), old = open.filter((thread) => !this.full.at.has("t" + thread.id)).length, merge = mergeText(pr);
    const row = (label, ...parts) => h_flex().flex_none().gap(8).items_center().flex_wrap().child(div().flex_none().w(74).text_color(t.muted).child(label)).children(parts);
    const person = ({ name, state }) => this.chip(t, ["@" + name + " " + (REVIEWER[state] ?? REVIEWER.null)[0], (REVIEWER[state] ?? REVIEWER.null)[1]]);
    return v_flex().id("pr-status").flex_none().px(10).py(8).gap(6).rounded(8).border_1().border_color(t.border).bg(t.surface).text_size(12)
      .child(row("Reviewers", ...(pr.reviewers.length ? pr.reviewers.map(person) : [div().text_color(t.dim).child("Nobody was asked.")])))
      .child(row("Threads", div().text_color(open.length ? t.foreground : t.dim).child(open.length ? open.length + " of " + pr.threads.length + " open" + (old ? " · " + old + " on older code" : "") : pr.threads.length ? "All " + pr.threads.length + " are resolved." : "None."),
        ...(open.length ? [this.button(t, "pr-next-open", "Next open thread", (cx) => this.nextOpen(cx))] : [])))
      .when(Boolean(merge), (el) => el.child(row("Merge", div().flex_1().min_w(0).text_color(t[merge[1]]).child(merge[0]))));
  }

  // The next open thread of the conversation, also one with no line in the diff.
  nextOpen(cx) {
    const open = this.story.filter((entry) => passes(entry, "open")), here = open.findIndex((entry) => entry.key === this.sel?.id);
    if (open.length) this.showEntry(open[(here + 1) % open.length].key, cx);
  }

  filters(t) {
    return h_flex().flex_none().gap(4).items_center().children(Object.entries(FILTERS).map(([id, label]) => div().id("pr-filter-" + id).flex_none().h(22).px(8).flex().items_center().rounded(5).text_size(11.5).cursor_pointer()
      .when(this.filter === id, (el) => el.bg(t.selected).font_medium()).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.touch(cx); this.filter = id; cx.notify(); }).child(label)));
  }

  conversation(t) {
    const pr = this.pr, { cards, hidden } = this.cards();
    return div().flex_1().min_h(60).relative()
      // The order of the first children is known by showEntry().
      .child(v_flex().id("pr-conversation").absolute().inset_0().overflow_y_scroll().track_scroll(this.cardScroll).p(10).gap(8)
        .child(this.status(t))
        .child(this.filters(t))
        .when(this.filter !== "open", (el) => el.child(this.card(t, "body", "@" + pr.author, "opened this pull request", [], this.markdown("body", tidy(pr.body)))))
        .when(hidden > 0, (el) => el.child(h_flex().flex_none().child(this.button(t, "pr-older", "Show " + Math.min(hidden, MAX_CARDS) + " older of " + hidden, (cx) => { this.limit += MAX_CARDS; cx.notify(); }))))
        .children(cards.map((entry) => this.entry(t, entry)))
        .when(!cards.length && this.filter !== "all", (el) => el.child(div().flex_none().p(10).text_color(t.dim).child(this.filter === "open" ? "No open thread." : "Nothing here."))))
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

  // The room for the marks of the threads. A pull request with no thread does not need it.
  badges() { return this.full.beside.size ? BADGE : 0; }

  item(item, index, t, size, picked, box) {
    const height = rowHeight(size), gutter = this.gutter(size);
    if (isCard(item)) return cardRow(this, t, item, height, box);
    const on = picked && index >= picked[0] && index <= picked[1];
    const base = h_flex().w_full().h(height).flex_none().items_center();
    if (item.kind === "file") {
      const file = this.diff.files[item.file], color = t[(FILE_STATUS[file.status] ?? FILE_STATUS.M)[1]];
      const open = this.open.has(file.path), slash = file.path.lastIndexOf("/"), counts = this.full.counts.get(item.file), comments = counts ? counts.open + counts.resolved + counts.outdated + counts.drafts : 0;
      return base.pr(SCROLLBAR + 6).gap(8).bg(on ? t.selected : open ? t.raised : t.background).border_t(1).border_color(t.border)
        .child(div().flex_none().w(3).h(height).bg(color))
        .child(div().flex_none().w(10).text_color(t.muted).child(open ? "▾" : "▸"))
        .child(div().flex_none().w(height - 4).h(height - 4).text_size(size - 3).flex().items_center().justify_center().rounded(4).bg(color + "33").text_color(color).font_bold().child(file.status))
        .child(div().flex_none().font_semibold().when(file.status === "D", (el) => el.line_through().text_color(color)).child(file.path.slice(slash + 1)))
        .child(div().flex_none().text_color(t.ansi2).child("+" + file.add)).child(div().flex_none().text_color(t.ansi1).child("−" + file.del))
        // Before the folder: an open file can make the list wider than the pane.
        .when(comments > 0, (el) => el.child(div().flex_none().text_color(counts.open + counts.drafts ? t.accent : t.dim).child(comments + (comments === 1 ? " comment" : " comments") + (counts.open ? " · " + counts.open + " open" : ""))))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(slash >= 0 ? file.path.slice(0, slash) : ""));
    }
    if (item.kind === "hunk" || item.kind === "more") return gapRow(this, t, item, height, on);
    if (item.kind === "note") return base.px(10).when(on, (el) => el.bg(t.selected)).text_color(t.dim).child(div().min_w(0).truncate().child(item.text));
    if (item.kind === "draft") {
      const draft = item.draft, chosen = this.sel?.kind === "draft" && this.sel.id === draft.id;
      const label = (isReady(draft) ? "Draft: " : "Proposed" + (draft.severity ? " (" + printable(String(draft.severity)) + ")" : "") + ": ") + printable(firstLine(String(draft.title || draft.body)));
      return base.pl(this.badges() + gutter * 2 + 16).pr(10).gap(8).bg(chosen ? t.selected : t.surface)
        .child(div().flex_none().w(3).h(height - 6).bg(t.blocked))
        .child(div().min_w(0).truncate().text_color(t.foreground).child(label));
    }
    const text = item.text.length > MAX_LINE ? cut(item.text, MAX_LINE) + "…" : item.text;
    return base.gap(8)
      .when(item.kind === "add", (el) => el.bg(t.ansi2 + "24")).when(item.kind === "del", (el) => el.bg(t.ansi1 + "24")).when(on, (el) => el.bg(t.selection))
      .child(h_flex().flex_none().h(height).when(this.badges() > 0, (el) => el.child(badge(this, t, this.full.beside.get(item.n))))
        .child(div().w(gutter).flex_none().text_right().text_color(t.dim).child(item.old === undefined ? "" : String(item.old))))
      .child(div().w(gutter).flex_none().text_right().text_color(t.dim).child(item.new === undefined ? "" : String(item.new)))
      .child(div().w(8).flex_none().font_bold().text_color(item.kind === "add" ? t.ansi2 : t.ansi1).child(item.kind === "add" ? "+" : item.kind === "del" ? "−" : ""))
      .child(div().flex_1().min_w(0).whitespace_nowrap().child(printable(text) || " "));
  }

  files(t) {
    const size = codeSize(), items = this.layout.items;
    const picked = this.sel?.kind === "lines" ? this.range() : null;
    const width = Math.max(300, this.longest * charWidth(size) + this.badges() + 2 * this.gutter(size) + 52), box = cardBox(this, size);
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
        .children([measure(this, size)].filter(Boolean))
        .child(div().id("pr-diff-x").size_full().overflow_x_scrollbar().track_scroll(this.side)
          .on_mouse_down("left", (event, cx) => this.press(event, cx))
          .on_mouse_move((event, cx) => this.hover(event, cx))
          .on_hover((inside, cx) => { if (!inside) this.unpeek(cx); })
          .on_scroll_wheel((_e, cx) => { this.aim = null; this.unpeek(cx); })
          .on_window_mouse_move((event, cx) => this.dragTo(event, cx))
          .on_window_mouse_up("left", () => this.release())
          .child(div().w_full().min_w(width).h_full().child(
            v_virtual_list("pr-diff", items.length, this.sizes, (index) => itemKey(items[index]),
              (range) => items.slice(range.start, range.end).map((item, offset) => this.item(item, range.start + offset, t, size, picked, box)))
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
        .child(printable(draft.path + " " + targetLabel(draft) + ": " + firstLine(draft.body)))))
      .when(drafts.length > 8, (el) => el.child(div().text_color(t.dim).child((drafts.length - 8) + " more. Delete some to see them.")));
  }

  composer(t, placeholder) {
    return div().id("pr-composer").flex_none().px(8).py(4).rounded(6).border_1().border_color(this.typing ? t.accent : t.input).bg(t.background).cursor_text()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(Textarea.new(this.input).text_size(12.5).text_color(t.foreground))
      .when(!this.typing && !this.input.value(), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(placeholder)));
  }

  // What the selection is, the box, and what can be done with it.
  panel(t, cx) {
    if (this.sel?.kind === "draft") {
      const draft = this.drafts.find((draft) => draft.id === this.sel.id);
      for (const feature of features) {
        const own = this.part(feature, t, () => feature.draftPanel?.(this, t, draft, cx));
        if (own) return own;
      }
    }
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
        .child(this.composer(t, "A comment on these lines, for the agent or for the review."))
        .child(row().child(send).child(this.button(t, "pr-draft", "Add comment to the review", (cx) => this.addDraft(cx), { dim: Boolean(target.error) })).child(clear));
    }
    // A thread has its actions and its reply box on its own card, so the diff gets this room.
    if (sel?.kind === "thread" && this.view === "files" && !this.picked) return null;
    if (sel?.kind === "draft") {
      const draft = this.drafts.find((draft) => draft.id === sel.id);
      return box.child(title((isReady(draft) ? "Draft on " : "Proposed finding on ") + printable(draft.path) + " " + targetLabel(draft)))
        .child(div().flex_none().max_h(120).overflow_hidden().text_size(12.5).child(draft.body.split(/\r?\n/).map(printable).join("\n")))
        .child(row().child(send).child(this.button(t, "pr-draft-drop", "Delete the draft", (cx) => { this.dropDraft(draft.id); this.select(null, cx); })).child(clear));
    }
    const chosen = sel?.kind === "entry" || this.picked;
    return box
      .when(Boolean(chosen), (el) => el.child(title(this.picked ? "Selected text: " + firstLine(this.picked) : "Selected: " + (sel.id === "body" ? "the description" : "one entry of the conversation"))))
      .when(!chosen && this.view === "files", (el) => el.child(title("Click a file to open it. Click a line, or drag over lines. The mark beside a line hides or shows its comments.")))
      .child(this.composer(t, "A comment on the pull request, or the summary of your review."))
      .child(row().when(Boolean(chosen), (el) => el.child(send)).child(this.button(t, "pr-comment", "Comment", (cx) => this.comment(cx))).when(Boolean(chosen), (el) => el.child(clear)));
  }

  // The review, or the write that waits for "Confirm", or the write that runs.
  bar(t) {
    const pr = this.pr, base = h_flex().flex_none().min_h(38).px(8).py(6).gap(6).items_center().flex_wrap().border_t(1).border_color(t.border).text_size(12);
    if (this.busy) return base.child(div().flex_none().text_color(t.dim).frames(SPIN, 90)).child(div().min_w(0).truncate().text_color(t.muted).child(this.busy + "…"));
    if (this.confirm) return base.bg(t.blocked + "18")
      .child(div().flex_1().min_w(0).child(this.confirm.question))
      .child(this.button(t, "pr-confirm", "Confirm", (cx) => this.runConfirmed(cx), { primary: true }))
      .child(this.button(t, "pr-cancel", "Cancel", (cx) => { this.confirm = null; cx.notify(); }));
    const count = this.ready().length, stay = this.drafts.length - count;
    const state = (count ? count + (count === 1 ? " draft comment" : " draft comments") : "No draft comments") + (stay ? " · " + stay + " proposed" : "") + (pr.pendingReviewId ? " · pending review on GitHub" : "");
    const event = (id, event) => this.button(t, id, EVENTS[event], (cx) => this.submit(event, cx), { dim: Boolean(this.blocked(event)) });
    return base
      .child(div().flex_1().min_w(110).truncate().text_color(t.muted).child(state))
      .child(event("pr-submit", "COMMENT")).child(event("pr-approve", "APPROVE")).child(event("pr-changes", "REQUEST_CHANGES"));
  }

  render(cx) {
    const t = theme(), ready = this.phase === "ready" || (this.phase === "loading" && this.pr);
    if (this.pr && this.rowPx !== rowHeight(codeSize())) this.resize(); // Another font size.
    // Another pane on this pull request can have marked some as seen. A change of the shared storage draws each pane.
    if (this.unseen.length && this.where) this.setUnseen(unseenOf(idsOf(shared("pr.seen:" + prKey(this.where))), this.unseen));
    const more = ready ? this.featureTabs() : [], own = more.find(({ tab, error }) => !error && tab.id === this.view);
    const core = () => (this.view === "files" ? this.files(t) : this.pr.local ? this.overview(t) : this.conversation(t));
    return v_flex().id("pr-root").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12)
      .track_focus(this.focus).on_key_down((event, cx) => this.key(event, cx))
      .on_modifiers_changed((event) => { this.shift = Boolean(event.modifiers?.shift); })
      // The height in the px of the layout: a short pane gives the open thread less room.
      .on_size_change((size, cx) => {
        const zoom = settings().zoom ?? 1, height = size.height / zoom, width = size.width / zoom;
        if (height === this.height && width === this.width) return;
        this.height = height;
        this.width = width;
        this.input.set_rows(this.short() ? 2 : 3);
        if (this.pr) this.resize(); // The comments fit the new width.
        cx.notify();
      })
      .child(this.header(t, cx))
      .when(!ready, (el) => el.child(this.emptyScreen(t)))
      .when(Boolean(ready), (el) => el.child(this.tabs(t, more))
        .children([this.news(t), ...features.map((feature) => this.part(feature, t, () => feature.banner?.(this, t, cx)))].filter(Boolean))
        .children([own ? this.part(own.feature, t, () => own.tab.render(this, t, cx)) : core()].filter(Boolean))
        .when(!own && (!this.pr.local || this.view === "files"), (el) => el.children([this.panel(t, cx)].filter(Boolean)))
        // How the last action ended, on its own line: the pane can be narrow.
        .when(Boolean(this.note), (el) => el.child(div().flex_none().px(10).py(4).text_size(11.5).text_color(this.note.error ? t.ansi1 : t.ansi2).child(this.note.text)))
        .when(!this.pr.local || Boolean(this.busy || this.confirm), (el) => el.child(this.bar(t))));
  }
}
