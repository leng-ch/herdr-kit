// The review queue: the pull requests that wait for the review of the person.
//
// A block of the layout draws one row with the count. A click on it, or the key of
// "mod.open:queue", opens the same mod as a dialog (props().overlay) with the list.
// GitHub is read when the block starts, on Refresh, on the command queue.refresh and one
// time after a review was sent (shared "queue.stale"). No timer reads it.
// The calls to GitHub and the meaning of the text in the box are in queue.js, which has tests.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { exec, theme, props, spaces, panes, layout, window, run, shared, setShared, closeOverlay, nextCommand, checking } from "herdr";
import { createQueue, keep, find, prKey, tabName, age } from "./queue.js";

const TICK_MS = 15000;     // How often a copy looks at queue.stale and draws the ages again.
const LOST_MS = 60000;     // gh has 30 s for an answer. A read that is older ended with its copy.
const SAME_MS = 250;       // A command goes to each copy on screen: in this time it is the same one.
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

// Why there is no list: reason -> [what, what to do].
const EMPTY = {
  "auth": ["The GitHub CLI is not signed in.", "Run in a terminal: gh auth login"],
  "no-gh": ["The GitHub CLI (gh) did not start.", "Install it from https://cli.github.com, then try again."],
  "no-network": ["GitHub did not answer.", "Look at your network connection, then try again."],
  "error": ["GitHub did not give an answer that Herdr can use.", "Try again."],
};
const CHECKS = { SUCCESS: ["Checks pass", "ansi2"], FAILURE: ["Checks fail", "ansi1"], ERROR: ["Checks fail", "ansi1"], PENDING: ["Checks run", "blocked"], EXPECTED: ["Checks run", "blocked"] };
const STATE = { MERGED: ["Merged", "ansi5"], CLOSED: ["Closed", "ansi1"] };

// Herdr runs this module one time for all copies of the mod, so one read is for all of them.
const reading = { copy: null, at: 0, again: false };
const heard = { copy: null, at: 0 };
const busy = () => reading.copy !== null && Date.now() - reading.at < LOST_MS;

// The block with this mod is in a part of the layout that is not hidden.
const inLayout = (node) => Boolean(node) && !node.hidden && (node.content?.mod === "queue" || (node.children ?? []).some(inLayout));

export default class Queue extends View {
  init(_props, cx) {
    this.github = createQueue((args) => exec("gh", args));
    this.overlay = props()?.overlay ?? null;
    this.sel = null;          // the key of the selected row; null is the first one
    this.looked = null;       // { key, pr | reason, message }: the last pull request that was read by its name
    this.looking = null;      // the key of the one that is read now
    if (this.overlay) {
      this.scroll = ScrollHandle.new();
      this.focus = cx.focus_handle();
      this.input = InputState.new({ placeholder: "Filter, or type owner/name number, or paste a URL…" });
      this.input.on("change", (_e, cx) => { this.sel = null; cx.notify(); });
      this.input.on("submit", (_e, cx) => this.enter(cx));
      this.input.focus();
    }
    if (checking()) return;
    // The dialog takes the keyboard after it is on screen.
    if (this.overlay) cx.timer.after(250, () => this.input.focus());
    // The block reads when the app starts it. The dialog shows what the block read.
    if (!busy() && (!this.overlay || !shared("queue.data") || this.due())) this.reload(cx);
    cx.spawn(async (cx) => { for (;;) { const command = await nextCommand(); if (command === "refresh") this.hear(cx); } });
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
  }

  // The dialog can close while it reads. Its work ends with it, so another copy does the read.
  async close() {
    if (reading.copy !== this) return;
    reading.copy = null;
    reading.again = true;
  }

  // ---- Reading GitHub -----------------------------------------------------------

  // A review was sent after the last read started, or a read was lost.
  // The same queue.stale counts one time, also when the clock moved back after it.
  due() {
    const stale = shared("queue.stale") ?? 0, data = shared("queue.data");
    return reading.again || (stale > (data?.tried ?? 0) && stale !== data?.stale);
  }

  shown() {
    return window()?.visible !== false && (Boolean(this.overlay) || inLayout(layout()));
  }

  tick(cx) {
    if (!this.shown()) return;
    if (!busy() && this.due()) this.reload(cx);
    if (this.overlay) cx.notify();
  }

  hear(cx) {
    if (heard.copy !== this && Date.now() - heard.at < SAME_MS) return;
    heard.copy = this;
    heard.at = Date.now();
    this.reload(cx);
  }

  // From a click, a key or the timer: their cx ends with them, so the work gets its own.
  reload(cx, after) {
    cx.spawn((cx) => this.read(cx, after));
  }

  // after: the cursor of the next page. Without it, the list is read from its start.
  async read(cx, after = null) {
    if (busy()) { if (!after) reading.again = true; return; }
    reading.copy = this;
    try {
      do {
        const started = reading.at = Date.now(), stale = shared("queue.stale");
        reading.again = false;
        cx.notify();
        const answer = await this.github.list(after);
        if (reading.copy !== this) return;
        setShared("queue.data", keep(shared("queue.data"), answer, { started, now: Date.now(), more: Boolean(after), stale }));
        after = null;
      } while (reading.again);
    } finally {
      if (reading.copy === this) reading.copy = null;
      cx.notify();
    }
  }

  // Reads the one pull request that the text names.
  async look(where, cx) {
    const key = prKey(where);
    if (this.looking === key) return;
    this.looking = key;
    cx.notify();
    const answer = await this.github.one(where);
    if (this.looking !== key) return; // The person asked for another one since then.
    this.looking = null;
    this.looked = answer.ok ? { key, pr: answer.pr } : { key, reason: answer.reason, message: answer.message };
    cx.notify();
  }

  // ---- What the person does -----------------------------------------------------

  // What the text in the box gives: { rows, where, reason }.
  found() {
    const found = find(this.input.value(), shared("queue.data")?.prs ?? []);
    if (found.where && !found.rows.length && this.looked?.pr && this.looked.key === prKey(found.where)) return { ...found, rows: [this.looked.pr] };
    return found;
  }

  at(rows) {
    return Math.max(0, rows.findIndex((pr) => prKey(pr) === this.sel));
  }

  enter(cx) {
    const { rows, where } = this.found();
    if (rows.length) this.open(rows[this.at(rows)]);
    else if (where) cx.spawn((cx) => this.look(where, cx));
  }

  // Herdr does not tell which pull request a pane shows, so the name of the tab finds it.
  open(pr) {
    const name = tabName(pr), withPr = new Set(panes().filter((pane) => pane.mod === "pr").map((pane) => pane.tab));
    const tab = spaces().flatMap((space) => space.tabs).find((tab) => tab.name === name && withPr.has(tab.id));
    closeOverlay(this.overlay);
    if (tab) run("tab.select", { id: tab.id });
    else run("tab.new", { name, mod: "pr", props: { repo: pr.owner + "/" + pr.name, number: pr.number, host: pr.host } });
  }

  key(event, cx) {
    if (event.key === "escape") { closeOverlay(this.overlay); return cx.stop_propagation(); }
    const step = { down: 1, up: -1 }[event.key];
    if (!step) return;
    cx.stop_propagation();
    const { rows } = this.found();
    if (!rows.length) return;
    const at = (this.at(rows) + step + rows.length) % rows.length;
    this.sel = prKey(rows[at]);
    this.scroll.scroll_to_item(at);
    cx.notify();
  }

  clear(cx) {
    this.input.set_value("");
    this.sel = null;
    this.input.focus();
    cx.notify();
  }

  // ---- Drawing ------------------------------------------------------------------

  chip(t, [label, color]) {
    return div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t[color] + "26").text_size(10.5).font_semibold().text_color(t[color]).child(label);
  }

  button(t, id, label, action, off = false) {
    return div().id(id).flex_none().h(24).px(9).flex().items_center().rounded(6).border_1().text_size(11.5).border_color(t.input).bg(t.raised).text_color(off ? t.dim : t.foreground)
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)))
      .on_click((_e, cx) => { if (!off) action(cx); })
      .child(label);
  }

  // The row in the sidebar.
  block(t) {
    const data = shared("queue.data"), known = Array.isArray(data?.prs);
    return v_flex().size_full().px(8).justify_center().bg(t.chrome).text_size(13)
      .child(h_flex().id("queue-open").h(30).px(8).gap(8).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => run("mod.open", { name: "queue" }))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child("Review queue"))
        .child(this.chip(t, [known ? String(data.total) : data?.error ? "!" : "…", data?.error ? "ansi1" : known && data.total ? "accent" : "muted"])));
  }

  message(t, what, hint, detail, action) {
    return v_flex().flex_1().min_h(0).p(24).gap(8).items_center().justify_center().text_size(13)
      .child(div().font_semibold().child(what))
      .when(Boolean(hint), (el) => el.child(div().text_color(t.muted).child(hint)))
      .when(Boolean(detail), (el) => el.child(div().max_w(520).truncate().text_size(11.5).text_color(t.dim).child(detail)))
      .when(Boolean(action), (el) => el.child(action));
  }

  row(t, pr, on, now) {
    const cell = (width) => div().flex_none().w(width).truncate().text_size(12).text_color(t.dim);
    return h_flex().id("queue-row-" + prKey(pr)).flex_none().h(36).px(16).gap(10).items_center().cursor_pointer()
      .when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click(() => this.open(pr))
      .child(cell(170).text_color(t.muted).child(pr.owner + "/" + pr.name))
      .child(cell(52).text_color(t.muted).child("#" + pr.number))
      .child(div().flex_1().min_w(0).truncate().font_medium().child(pr.title))
      .when(Boolean(STATE[pr.state]), (el) => el.child(this.chip(t, STATE[pr.state])))
      .when(pr.draft, (el) => el.child(this.chip(t, ["Draft", "muted"])))
      .child(cell(90).child("@" + pr.author))
      .child(cell(46).child(age(pr.createdAt, now)))
      .child(h_flex().flex_none().w(84).child(CHECKS[pr.checks] ? this.chip(t, CHECKS[pr.checks]) : cell(84).child("No checks")))
      .child(h_flex().flex_none().w(96).gap(6).text_size(12).child(div().text_color(t.ansi2).child("+" + pr.additions)).child(div().text_color(t.ansi1).child("−" + pr.deletions)));
  }

  // The rows, or why there are none.
  body(t, data, { rows, where, reason }, now) {
    if (rows.length) {
      const at = this.at(rows);
      return v_flex().id("queue-rows").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).children(rows.map((pr, index) => this.row(t, pr, index === at, now)));
    }
    const back = () => this.button(t, "queue-back", "Back to the queue", (cx) => this.clear(cx));
    if (where) {
      const key = prKey(where), name = where.owner + "/" + where.name + " #" + where.number;
      if (this.looking === key) return this.message(t, "Reading " + name + "…");
      const looked = this.looked?.key === key ? this.looked : null;
      if (!looked) return this.message(t, name + " is not in your queue.", "Press Enter to read it from GitHub.");
      if (looked.reason === "no-pr") return this.message(t, "No pull request " + name + ".", "The number is wrong, or your GitHub account cannot see this repository.", "", back());
      const [what, hint] = EMPTY[looked.reason];
      return this.message(t, what, looked.reason === "auth" && where.host !== "github.com" ? hint + " --hostname " + where.host : hint, looked.message, back());
    }
    if (reason) return this.message(t, reason, "", "", back());
    if (data?.prs) return this.message(t, "No pull request waits for your review.", "To open another one, type owner/name number, or paste its URL.");
    if (!data?.error) return this.message(t, "Reading the review queue…");
    return this.message(t, ...(EMPTY[data.error.reason] ?? EMPTY.error), data.error.message);
  }

  dialog(t) {
    const data = shared("queue.data"), now = Date.now(), reads = busy(), found = this.found();
    const past = data?.at ? age(data.at, now) : null;
    const count = !data?.prs ? "" : data.prs.length < data.total ? "Shows " + data.prs.length + " of " + data.total : data.total === 1 ? "1 waits for you" : data.total + " wait for you";
    return v_flex().id("queue-root").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.focus).on_key_down((event, cx) => this.key(event, cx))
      .child(h_flex().flex_none().h(46).px(16).gap(10).items_center()
        .child(div().flex_1().text_size(15).font_semibold().child("Review queue"))
        .when(reads, (el) => el.child(div().flex_none().text_color(t.dim).frames(SPIN, 90)))
        .when(Boolean(past), (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child(past === "now" ? "Read just now" : "Read " + past + " ago")))
        .child(this.button(t, "queue-refresh", "Refresh", (cx) => this.reload(cx))))
      .child(div().flex_none().px(16).pb(12)
        .child(Input.new(this.input).h(34).px(10).rounded(7).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground)))
      // The last good list stays below the reason.
      .when(Boolean(data?.prs && data.error), (el) => el.child(div().flex_none().px(16).py(6).text_size(12).text_color(t.ansi1).child(data.error.reason === "part" ? "GitHub did not give the full list. " + data.error.message : "The last read failed. " + (EMPTY[data.error.reason] ?? EMPTY.error).join(" "))))
      .child(this.body(t, data, found, now))
      .child(h_flex().flex_none().h(38).px(16).gap(16).items_center().border_t(1).border_color(t.border).text_size(11.5).text_color(t.dim)
        .child("↑↓ select").child("Enter open").child(div().flex_1()).child(count)
        .when(Boolean(data?.next), (el) => el.child(this.button(t, "queue-more", "Next page", (cx) => this.reload(cx, data.next), reads))));
  }

  render() {
    return this.overlay ? this.dialog(theme()) : this.block(theme());
  }
}
