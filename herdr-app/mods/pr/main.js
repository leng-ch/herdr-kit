// The pull request of the session, beside its agent: the description, the comments
// and the diff, with replies, a review, and "Send to agent" for a selected block.
//
// Opens as a pane ("pane.split" with mod "pr"). It finds the agent terminal in its
// tab, asks gh for the pull request of the branch in that folder, and shows it.
// The logic is in diff.js, review.js, context.js and github.js, which have tests.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, Scrollbar, TextView, TextareaState, Textarea, VirtualListScrollHandle } from "gpui-base";
import { exec, theme, settings, props, panes, focused, agents, run, notify, nextCommand, checking, window } from "herdr";
import { parseDiff, isLine } from "./diff.js";
import { layoutItems, itemKey, commentTarget, targetLabel, timeline } from "./review.js";
import { linesBlock, threadBlock, commentBlock, reviewBlock, descriptionBlock, draftBlock, textBlock } from "./context.js";
import { createGithub } from "./github.js";

const STALE_MS = 120000;   // A shown pull request is read again after this long.
const TICK_MS = 15000;
const MAX_CARDS = 100;     // The conversation shows the newest entries.
const MAX_LINE = 2000;     // A longer line of the diff is cut on screen.
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

// The screen when there is no pull request to show: reason -> [what, what to do].
const EMPTY = {
  "no-terminal": ["No terminal in this tab.", "Open this pane beside an agent or a shell."],
  "no-git": ["This folder is not a git repository.", "Go to a repository in the terminal, then press Refresh."],
  "no-pr": ["This branch has no pull request.", "Open one with: gh pr create"],
  "no-remote": ["This repository has no GitHub remote.", ""],
  "auth": ["The GitHub CLI is not signed in.", "Run in a terminal: gh auth login"],
  "no-gh": ["The GitHub CLI (gh) did not start.", "Install it from https://cli.github.com, then press Refresh."],
  "error": ["GitHub did not give the pull request.", ""],
};
const STATE = { OPEN: ["Open", "ansi2"], DRAFT: ["Draft", "muted"], MERGED: ["Merged", "ansi5"], CLOSED: ["Closed", "ansi1"] };
const DECISION = { APPROVED: ["Approved", "ansi2"], CHANGES_REQUESTED: ["Changes requested", "ansi1"], REVIEW_REQUIRED: ["Review required", "blocked"] };
const CHECKS = { SUCCESS: ["Checks pass", "ansi2"], FAILURE: ["Checks fail", "ansi1"], ERROR: ["Checks fail", "ansi1"], PENDING: ["Checks run", "blocked"], EXPECTED: ["Checks run", "blocked"] };
const REVIEW = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes", COMMENTED: "reviewed", DISMISSED: "review dismissed" };
const EVENTS = { COMMENT: "Submit the review", APPROVE: "Approve", REQUEST_CHANGES: "Request changes" };

const rowHeight = (size) => Math.ceil(size * 1.8);
const charWidth = (size) => size * 0.64;
// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));
const firstLine = (text) => text.trim().split("\n")[0].slice(0, 160);
const when = (iso) => (iso ? iso.slice(0, 10) + " " + iso.slice(11, 16) : "");
const machineOf = (terminal) => (terminal?.includes("/") ? terminal.split("/")[0] : null);

export default class PullRequest extends View {
  init(_props, cx) {
    this.github = createGithub((args, options) => exec("gh", args, options));
    this.phase = "loading";       // "loading" | "ready" | "empty"
    this.empty = null;            // { reason, message } in phase "empty"
    this.pr = null;
    this.diff = parseDiff("");
    this.diffText = null;
    this.layout = layoutItems(this.diff, [], []);
    this.entries = [];
    this.drafts = [];
    this.view = "conversation";   // "conversation" | "files"
    this.sel = null;              // { kind: "lines", a, b } | { kind: "thread" | "draft" | "entry", id }: item and entry keys
    this.picked = null;           // text selected with the pointer in a comment
    this.confirm = null;          // { label, action }: a public write that waits for "Confirm"
    this.busy = null;             // the label of the write that runs
    this.note = null;             // { text, error }
    this.loading = false;
    this.typing = false;
    this.serial = 0;
    this.focus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.input = TextareaState.new({ placeholder: "Write here…", rows: 3 });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    const given = props() ?? {};
    const [owner, name] = String(given.repo ?? "").split("/");
    this.fixed = owner && name && Number.isInteger(given.number) ? { host: given.host ?? "github.com", owner, name, number: given.number } : null;
    this.terminal = given.terminal ?? this.findTerminal();
    if (checking()) return;
    cx.spawn((cx) => this.load(cx));
    cx.spawn(async (cx) => { for (;;) { this.act(await nextCommand(), cx); cx.notify(); } });
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
  }

  // ---- The pull request -------------------------------------------------------

  // The agent of the tab, else its first terminal.
  findTerminal() {
    const tab = focused()?.tab;
    const here = panes().filter((pane) => pane.tab === tab && pane.terminal);
    return (here.find((pane) => pane.status) ?? here[0])?.terminal ?? null;
  }

  termPane() {
    return (this.terminal && panes().find((pane) => pane.terminal === this.terminal)) || null;
  }

  async load(cx, quiet = false) {
    if (this.loading) return;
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
        this.seen = { cwd: pane.cwd, branch: pane.branch };
        const found = await this.github.resolve(pane.cwd, on);
        if (!found.ok) return this.fail(found.reason, found.message, quiet);
        where = found.where;
      }
      const loaded = await this.github.load(where, { on });
      if (!loaded.ok) return this.fail(loaded.reason, loaded.message, quiet);
      this.show(loaded);
    } catch (error) {
      this.fail("error", String(error?.message ?? error), quiet);
    } finally {
      this.loading = false;
      this.loadedAt = Date.now();
      cx.notify();
    }
  }

  // From a click, a key or the timer: their cx ends with them, so the work gets its own.
  reload(cx, quiet = Boolean(this.pr)) {
    cx.spawn((cx) => this.load(cx, quiet));
  }

  // The person asked for it: the last message goes.
  refresh(cx) {
    this.note = null;
    this.reload(cx);
  }

  // A refresh in the background that fails keeps the pull request on screen.
  fail(reason, message, quiet) {
    const same = this.pr && this.fixed;
    if (quiet && this.pr && (same || reason === "error" || reason === "no-gh")) { this.note = { text: "Refresh failed: " + message, error: true }; return; }
    this.phase = "empty";
    this.empty = { reason: EMPTY[reason] ? reason : "error", message };
    this.pr = null;
    this.sel = this.picked = this.confirm = null;
  }

  show({ pr, diff, diffMessage }) {
    const key = "drafts:" + pr.host + "/" + pr.repo + "#" + pr.number;
    if (key !== this.draftKey) {
      this.draftKey = key;
      this.drafts = readDrafts(key);
      this.sel = this.picked = this.confirm = null;
      this.diffText = null;
      this.view = "conversation";
    }
    if (diff !== this.diffText) {
      this.diffText = diff;
      this.diff = parseDiff(diff ?? "");
      const size = (text) => { let n = 0, column = 0; for (const ch of text.slice(0, MAX_LINE)) { column = ch === "\t" ? column - column % 4 + 4 : column + 1; n = column; } return n; };
      this.longest = this.diff.rows.reduce((most, row) => (isLine(row) ? Math.max(most, size(row.text)) : most), 0);
      this.digits = Math.max(3, String(this.diff.rows.reduce((most, row) => Math.max(most, row.new ?? 0, row.old ?? 0), 0)).length);
      if (this.sel?.kind === "lines") this.sel = null;
    }
    this.pr = pr;
    this.diffMessage = diffMessage;
    this.entries = timeline(pr);
    this.phase = "ready";
    this.relayout();
  }

  relayout() {
    this.layout = layoutItems(this.diff, this.pr.threads, this.drafts);
    const sel = this.sel;
    const gone = sel && (sel.kind === "lines" ? !this.layout.at.has(sel.a) || !this.layout.at.has(sel.b)
      : sel.kind === "thread" ? !this.pr.threads.some((thread) => thread.id === sel.id)
      : sel.kind === "draft" ? !this.drafts.some((draft) => draft.id === sel.id)
      : sel.id !== "body" && !this.entries.some((entry) => entry.key === sel.id));
    if (gone) this.sel = null;
  }

  tick(cx) {
    const shown = window();
    if (shown?.visible === false || shown?.active === false) return;
    if (this.loading || this.busy || this.confirm || this.typing) return;
    const pane = this.termPane();
    const moved = !this.fixed && pane && this.seen && (pane.cwd !== this.seen.cwd || pane.branch !== this.seen.branch);
    if (moved || Date.now() - (this.loadedAt ?? 0) > STALE_MS) this.reload(cx);
  }

  // ---- Selection --------------------------------------------------------------

  // The indexes in layout.items of a "lines" selection, low to high.
  range() {
    const a = this.layout.at.get(this.sel.a), b = this.layout.at.get(this.sel.b);
    return a <= b ? [a, b] : [b, a];
  }

  thread(id) { return this.pr.threads.find((thread) => thread.id === id); }

  select(sel, cx) {
    this.sel = sel;
    this.picked = this.confirm = this.note = null;
    cx.notify();
  }

  // A click on an item of the diff. A second click on another line makes a range.
  clickItem(key, cx) {
    const item = this.layout.items[this.layout.at.get(key)];
    if (!item) return;
    if (item.kind === "thread") return this.select({ kind: "thread", id: item.thread.id }, cx);
    if (item.kind === "draft") return this.select({ kind: "draft", id: item.draft.id }, cx);
    const sel = this.sel;
    if (sel?.kind === "lines" && sel.a === sel.b && sel.a !== key) return this.select({ kind: "lines", a: sel.a, b: key }, cx);
    this.select({ kind: "lines", a: key, b: key }, cx);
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

  // A public write: it runs after "Confirm".
  ask(label, action, cx) {
    this.confirm = { label, action };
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
      await this.load(cx, true);
    });
  }

  comment(cx) {
    const body = this.text(), pr = this.pr;
    if (!body) { this.note = { text: "Write the comment first.", error: true }; return cx.notify(); }
    this.ask("Post this comment on " + pr.repo + "#" + pr.number + "?", async () => {
      const result = await this.github.comment(pr, body);
      if (result.ok) this.input.set_value("");
      return result;
    }, cx);
  }

  reply(cx) {
    const body = this.text(), pr = this.pr, thread = this.thread(this.sel.id);
    if (!body) { this.note = { text: "Write the reply first.", error: true }; return cx.notify(); }
    this.ask("Post this reply on " + thread.path + (thread.line == null ? "" : ":" + thread.line) + "?", async () => {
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
    const body = this.text();
    const [a, b] = this.range();
    const target = commentTarget(this.diff, this.layout.items, a, b);
    if (target.error || !body) { this.note = { text: target.error ?? "Write the comment first.", error: true }; return cx.notify(); }
    const draft = { id: Date.now().toString(36) + "-" + this.serial++, ...target, body };
    this.drafts.push(draft);
    writeDrafts(this.draftKey, this.drafts);
    this.input.set_value("");
    this.relayout();
    this.select({ kind: "draft", id: draft.id }, cx);
  }

  dropDraft(id) {
    this.drafts = this.drafts.filter((draft) => draft.id !== id);
    writeDrafts(this.draftKey, this.drafts);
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
    if (event === "COMMENT" && !this.drafts.length && !pr.pendingReviewId && !this.summary()) return "Add a comment to a line, or write a summary in the box.";
    if (event === "REQUEST_CHANGES" && !this.drafts.length && !pr.pendingReviewId && !this.summary()) return "Say what must change: add a comment to a line, or write a summary in the box.";
    return null;
  }

  submit(event, cx) {
    const why = this.blocked(event);
    if (why) { this.note = { text: why, error: true }; return cx.notify(); }
    const pr = this.pr, body = this.summary(), count = this.drafts.length;
    const parts = [count ? count + (count === 1 ? " comment" : " comments") : "", body ? "the summary in the box" : "", pr.pendingReviewId ? "your pending review on GitHub" : ""].filter(Boolean);
    this.ask(EVENTS[event] + " on " + pr.repo + "#" + pr.number + (parts.length ? " with " + parts.join(", ") : "") + "?", async () => {
      const result = await this.github.submitReview(pr, event, body, this.drafts.slice(), (draft) => this.dropDraft(draft.id));
      if (result.ok && body) this.input.set_value("");
      return result;
    }, cx);
  }

  // ---- Commands and keys ------------------------------------------------------

  act(command, cx) {
    if (command === "focus") return this.focus.focus();
    if (command === "refresh") return this.refresh(cx);
    if (!this.pr) return;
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
    if (event.key === "escape") {
      if (this.typing) this.focus.focus(); else this.select(null, cx);
      return cx.stop_propagation();
    }
    const mods = event.modifiers;
    if (this.typing || mods.control || mods.alt || mods.platform) return;
    const command = { j: mods.shift ? "extend_down" : "down", k: mods.shift ? "extend_up" : "up", down: mods.shift ? "extend_down" : "down", up: mods.shift ? "extend_up" : "up",
      n: mods.shift ? "prev_thread" : "next_thread", "]": "next_file", "[": "prev_file", s: "send", r: "refresh", 1: "conversation", 2: "files" }[event.key];
    if (!command) return;
    this.act(command, cx);
    cx.stop_propagation();
    cx.notify();
  }

  // ---- Drawing ----------------------------------------------------------------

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
      .on_click((_e, cx) => { if (!off) action(cx); })
      .child(label);
  }

  header(t) {
    const pr = this.pr;
    return h_flex().flex_none().h(36).px(10).gap(8).items_center().border_b(1).border_color(t.border)
      .when(Boolean(pr), (el) => el
        .child(this.chip(t, STATE[pr.state] ?? [pr.state, "muted"]))
        .child(div().flex_1().min_w(0).truncate().font_semibold().child("#" + pr.number + " " + pr.title))
        .child(div().flex_none().text_size(11).text_color(t.ansi2).child("+" + pr.additions))
        .child(div().flex_none().text_size(11).text_color(t.ansi1).child("−" + pr.deletions))
        .when(Boolean(DECISION[pr.decision]), (el) => el.child(this.chip(t, DECISION[pr.decision])))
        .when(Boolean(CHECKS[pr.checks]), (el) => el.child(this.chip(t, CHECKS[pr.checks]))))
      .when(!pr, (el) => el.child(div().flex_1().font_semibold().child("Pull request")))
      .when(this.loading, (el) => el.child(div().flex_none().text_color(t.dim).frames(SPIN, 90)))
      .child(this.button(t, "pr-refresh", "Refresh", (cx) => this.refresh(cx), { off: this.loading }))
      .when(Boolean(pr), (el) => el.child(this.button(t, "pr-open", "Open on GitHub", () => { exec("gh", ["pr", "view", String(pr.number), "--web", "-R", (pr.host === "github.com" ? "" : pr.host + "/") + pr.repo]).catch(() => {}); })));
  }

  tabs(t) {
    const pr = this.pr;
    const tab = (id, label) => div().id("pr-tab-" + id).flex_none().h(22).px(8).flex().items_center().rounded(5).text_size(12).cursor_pointer()
      .when(this.view === id, (el) => el.bg(t.selected).font_medium()).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.view = id; cx.notify(); }).child(label);
    return h_flex().flex_none().h(32).px(10).gap(4).items_center().border_b(1).border_color(t.border)
      .child(tab("conversation", "Conversation " + (this.entries.length + 1)))
      .child(tab("files", "Files " + pr.changedFiles))
      .when(pr.more, (el) => el.child(div().flex_none().pl(6).text_size(11).text_color(t.blocked).child("GitHub has more comments than this shows.")))
      .child(div().flex_1())
      .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(pr.head + " → " + pr.base + " · @" + pr.author));
  }

  emptyScreen(t) {
    const [what, hint] = this.phase === "loading" ? ["Reading the pull request…", ""] : EMPTY[this.empty.reason];
    const detail = this.phase === "empty" && this.empty.message && this.empty.reason !== "no-pr" ? this.empty.message : "";
    return v_flex().flex_1().min_h(0).p(24).gap(8).items_center().justify_center().text_size(13)
      .child(div().font_semibold().child(what))
      .when(Boolean(hint), (el) => el.child(div().text_color(t.muted).child(hint)))
      .when(Boolean(detail), (el) => el.child(div().max_w(520).text_size(11.5).text_color(t.dim).child(firstLine(detail))));
  }

  markdown(key, text) {
    return TextView.markdown("pr-md-" + key, text || "*(empty)*").selectable(true).on_selection_change((picked, cx) => {
      if (picked) this.picked = picked.text; else this.picked = null;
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
      .child(div().px(10).py(8).text_size(12.5).child(body));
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
      if (entry.kind === "review") return this.card(t, entry.key, "@" + entry.review.author, (REVIEW[entry.review.state] ?? "reviewed") + " · " + when(entry.at), [], this.markdown(entry.key, entry.review.body));
      const thread = entry.thread;
      return this.card(t, entry.key, thread.path + (thread.line == null ? "" : ":" + thread.line), thread.comments.length + (thread.comments.length === 1 ? " comment" : " comments"), this.threadChips(thread), this.markdown(entry.key, this.threadText(thread)));
    });
    return div().flex_1().min_h(0).relative()
      .child(v_flex().id("pr-conversation").absolute().inset_0().overflow_y_scroll().p(10).gap(8)
        .child(this.card(t, "body", "@" + pr.author, "opened this pull request", [], this.markdown("body", pr.body)))
        .when(hidden > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(hidden + " older entries are on GitHub only.")))
        .children(cards))
      .child(Scrollbar.vertical("pr-conversation").absolute().inset_0());
  }

  item(item, index, t, size, picked) {
    const height = rowHeight(size), gutter = Math.ceil(this.digits * charWidth(size)) + 4;
    const on = picked && index >= picked[0] && index <= picked[1];
    const base = h_flex().w_full().h(height).flex_none().items_center();
    if (item.kind === "file") {
      const file = this.diff.files[item.file];
      return base.px(10).gap(8).bg(on ? t.selected : t.raised).border_t(1).border_color(t.border)
        .child(div().flex_none().w(12).text_color(file.status === "A" ? t.ansi2 : file.status === "D" ? t.ansi1 : t.blocked).child(file.status))
        .child(div().min_w(0).truncate().font_semibold().child(file.path))
        .child(div().flex_none().text_color(t.ansi2).child("+" + file.add)).child(div().flex_none().text_color(t.ansi1).child("−" + file.del));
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
    const text = item.text.length > MAX_LINE ? item.text.slice(0, MAX_LINE) + "…" : item.text;
    return base.gap(8)
      .when(item.kind === "add", (el) => el.bg(t.ansi2 + "18")).when(item.kind === "del", (el) => el.bg(t.ansi1 + "18")).when(on, (el) => el.bg(t.selection))
      .child(div().w(gutter).flex_none().text_right().text_color(t.dim).child(item.old === undefined ? "" : String(item.old)))
      .child(div().w(gutter).flex_none().text_right().text_color(t.dim).child(item.new === undefined ? "" : String(item.new)))
      .child(div().w(8).flex_none().text_color(t.dim).child(item.kind === "add" ? "+" : item.kind === "del" ? "−" : ""))
      .child(div().flex_1().min_w(0).child(untab(text) || " "));
  }

  files(t) {
    const size = settings().font_size, items = this.layout.items;
    const picked = this.sel?.kind === "lines" ? this.range() : null;
    const width = Math.max(300, this.longest * charWidth(size) + 2 * Math.ceil(this.digits * charWidth(size)) + 60);
    const jump = (file) => div().id("pr-file-" + file.index).flex_none().h(22).px(8).flex().items_center().gap(6).rounded(5).text_size(11.5).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.goTo(this.layout.fileAt[file.index], cx))
      .child(div().flex_none().w(10).text_color(file.status === "A" ? t.ansi2 : file.status === "D" ? t.ansi1 : t.blocked).child(file.status))
      .child(div().min_w(0).truncate().child(file.path));
    const strip = Math.min(this.diff.files.length, 5) * 22 + 8;
    return v_flex().flex_1().min_h(0)
      .when(this.diff.files.length > 1, (el) => el.child(div().flex_none().h(strip).relative().border_b(1).border_color(t.border)
        .child(v_flex().id("pr-files").absolute().inset_0().overflow_y_scroll().p(4).children(this.diff.files.map(jump)))
        .child(Scrollbar.vertical("pr-files").absolute().inset_0())))
      .when(Boolean(this.diffMessage), (el) => el.child(div().flex_none().px(10).py(6).text_size(11.5).text_color(t.blocked).child("GitHub gave no diff: " + firstLine(this.diffMessage))))
      .when(this.diff.truncated, (el) => el.child(div().flex_none().px(10).py(4).text_size(11).text_color(t.blocked).child("The diff is long: this shows its first " + this.diff.rows.length + " lines.")))
      .when(!items.length && !this.diffMessage, (el) => el.child(div().p(16).text_color(t.dim).child("This pull request changes no files.")))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("pr-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(width).h_full().child(
            v_virtual_list("pr-diff", items.length, rowHeight(size), (index) => itemKey(items[index]),
              (range) => items.slice(range.start, range.end).map((item, offset) => this.item(item, range.start + offset, t, size, picked)))
              .track_scroll(this.scroll).on_item_click((key, cx) => this.clickItem(key, cx)).size_full())))
        .child(Scrollbar.vertical("pr-diff").viewport_from_layout().absolute().inset_0()));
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
        .child(div().flex_none().h(Math.min(220, 60 + thread.comments.length * 70)).relative()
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
      .when(!chosen && this.view === "files", (el) => el.child(title("Click a line. Click a second line to select the range. Click a comment to open its thread.")))
      .child(this.composer(t, "A comment on the pull request, or the summary of your review."))
      .child(row().when(Boolean(chosen), (el) => el.child(send)).child(this.button(t, "pr-comment", "Comment", (cx) => this.comment(cx))).when(Boolean(chosen), (el) => el.child(clear)));
  }

  // The review, or the write that waits for "Confirm", or the write that runs.
  bar(t) {
    const pr = this.pr, base = h_flex().flex_none().min_h(38).px(8).py(6).gap(6).items_center().border_t(1).border_color(t.border).text_size(12);
    if (this.busy) return base.child(div().flex_none().text_color(t.dim).frames(SPIN, 90)).child(div().min_w(0).truncate().text_color(t.muted).child(this.busy + "…"));
    if (this.confirm) return base.bg(t.blocked + "18")
      .child(div().flex_1().min_w(0).child(this.confirm.label))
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
      .child(this.header(t))
      .when(!ready, (el) => el.child(this.emptyScreen(t)))
      .when(Boolean(ready), (el) => el.child(this.tabs(t)).child(this.view === "files" ? this.files(t) : this.conversation(t)).child(this.panel(t))
        // How the last action ended, on its own line: the pane can be narrow.
        .when(Boolean(this.note), (el) => el.child(div().flex_none().px(10).py(4).text_size(11.5).text_color(this.note.error ? t.ansi1 : t.ansi2).child(this.note.text)))
        .child(this.bar(t)));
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
