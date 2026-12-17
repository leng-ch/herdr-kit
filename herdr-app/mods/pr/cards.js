// The review threads as cards: in the code (rows of the virtual list of the diff) and in the
// conversation. Herdr allows no handler inside a row of a virtual list. So a row has no real
// buttons: buttonsOf() says where each button of a row is, item() draws them there, and
// press() in main.js finds the one under the pointer with buttonAt().

import { div } from "gpui-kit";
import { v_flex, h_flex, TextView, Textarea } from "gpui-base";
import { settings } from "herdr";
import { tidy, estimate } from "./body.js";
import { placeText } from "./story.js";
import { STEP, MAX_AT_ONCE } from "./expand.js";
import { repliesText } from "./review.js";

export const BADGE = 22;          // The column on the left with the mark of the threads of a line.
const HEAD = 30, WHO = 24, EARLIER = 26, ACTIONS = 46, REPLIES = 28, BAR = 34;
const GAP = 8;                    // Below a card.
const MAX_WIDTH = 860, PAD = 10;
const INDENT = 24, RULE = 2, SPACE = 12; // The block of the replies: left of its line, the line, and up to the text.
const REPLY_TOP = 6;              // Above the name in a reply.
const DATE = 18, NAME_AND_DATE = 264; // A reply with less width than this has its date below the name.
const MAX_IN_CODE = 8000;         // The characters of one comment in the code. The conversation shows all.
const BATCH = 12;                 // The comments that are measured in one frame.
const HUNK_LINES = 6;             // The lines of old code that the conversation shows for a thread.
const TEXT = 12.5;

const uiFont = () => settings().ui_font_family ?? settings().ui_font ?? ".SystemUIFont";
const codeFont = () => settings().font_family ?? "JetBrains Mono";
const printable = (text) => text.replace(/\t/g, "    ").replace(/[\p{Cc}\p{Cs}]/gu, "·");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (number) => String(number).padStart(2, "0");

// A time of GitHub in the time zone of this computer: "17-Dec-2026 09:05:00+0800".
export function when(iso) {
  const date = new Date(iso || NaN);
  if (Number.isNaN(date.getTime())) return "";
  const east = -date.getTimezoneOffset(), off = Math.abs(east);
  return two(date.getDate()) + "-" + MONTHS[date.getMonth()] + "-" + date.getFullYear()
    + " " + [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(":")
    + (east < 0 ? "-" : "+") + two(Math.floor(off / 60)) + two(off % 60);
}

// ---- The place and the height of a card in the code ---------------------------

// left is the start of the card, width its width, body the width of the text in it, and under the
// width of the text of a reply. The list can
// be wider than the pane, because code does not wrap: a card always fits the pane.
export function cardBox(view, size) {
  const pane = view.width ?? 700, left = pane < 520 ? 8 : BADGE + 2 * view.gutter(size) + 16;
  const width = Math.floor(Math.max(200, Math.min(MAX_WIDTH, pane - left - 22)));
  return { left, width, body: width - 2 * PAD - 2, under: width - 2 - INDENT - RULE - SPACE - PAD };
}

// The text of a comment in the code, with a number that is new for each new text.
const texts = new WeakMap();
let serial = 0;
function textOf(comment) {
  if (!texts.has(comment)) texts.set(comment, { n: serial++, text: comment.hidden ? "*Hidden on GitHub as " + comment.hidden + ". The conversation can show it.*" : tidy(comment.body, MAX_IN_CODE) || "*(empty)*" });
  return texts.get(comment);
}

const known = (view, comment, width) => {
  const height = view.heights.get(comment.id);
  return height && height.text === textOf(comment).text && height.width === width ? height.height : null;
};

function bodyHeight(view, comment, width) {
  return known(view, comment, width) ?? estimate(textOf(comment).text, width / (TEXT * 0.52));
}

const widthOf = (item, box) => (item.under ? box.under : box.body);

// The height of a row of the list. row is the height of a line of code.
export function heightOf(view, item, row, box) {
  if (item.kind === "comment") return (item.under ? REPLY_TOP + (box.under < NAME_AND_DATE ? DATE : 0) : 0) + WHO + Math.ceil(bodyHeight(view, item.comment, widthOf(item, box))) + 8;
  if (item.kind === "reply") return Math.max(...buttonsOf(view, item, box).map((button) => button.y + button.h)) + 10 + GAP;
  return { bar: BAR, thread: HEAD, replies: REPLIES, earlier: EARLIER, actions: ACTIONS }[item.kind] ?? row;
}

// The comments whose height is not known yet, each with the width of its text.
const toMeasure = (view, box) => {
  const texts = [];
  for (const item of view.layout.items) {
    if (item.kind === "comment" && known(view, item.comment, widthOf(item, box)) === null) texts.push({ comment: item.comment, width: widthOf(item, box) });
    if (texts.length === BATCH) break;
  }
  return texts;
};

export const isMeasured = (view, size) => !toMeasure(view, cardBox(view, size)).length;

// Only the layout knows how high a Markdown text is, and a virtual list wants to know it before.
// So a copy of each text is drawn one time where nobody sees it, and its height is kept.
export function measure(view, size) {
  const box = cardBox(view, size), batch = toMeasure(view, box);
  if (!batch.length) return null;
  return div().absolute().top(0).left(0).h(0).w(box.body).overflow_hidden().font_family(uiFont()).text_size(TEXT)
    .children(batch.map(({ comment, width }) => {
      const { n, text } = textOf(comment), id = "pr-measure-" + n + "-" + width;
      return div().id(id).w(width).on_size_change((got, cx) => {
        view.heights.set(comment.id, { text, width, height: got.height / (settings().zoom ?? 1) });
        if (batch.some((one) => known(view, one.comment, one.width) === null)) return; // One new layout for all of them.
        view.resize();
        cx.notify();
      }).child(TextView.markdown(id + "-text", text));
    }));
}

// ---- The buttons of a row -----------------------------------------------------

// right: where the room ends. A button that does not fit goes to the next line.
function line(left, y, specs, right = Infinity) {
  let x = left;
  return specs.filter(Boolean).map(([id, label, w, run, extra]) => {
    if (x > left && x + w > right) { x = left; y += 30; }
    const button = { id, label, x, y, w, h: 24, run, ...extra };
    x += w + 6;
    return button;
  });
}

// { id, label, x, y, w, h, run(view, cx), primary, off } for each button, from the left top of the row.
export function buttonsOf(view, item, box) {
  const thread = item.thread, x = box.left + PAD, agent = box.width < 300 ? ["To agent", 72] : ["Send to agent", 104];
  if (item.kind === "hunk" || item.kind === "more") {
    const left = view.hiddenAt(item), show = (how) => (view, cx) => cx.spawn((cx) => view.expand(item, how, cx));
    if (left === 0 || view.isReading(item)) return [];
    const few = left !== null && left <= STEP, count = left === null ? "the rest" : left > MAX_AT_ONCE ? MAX_AT_ONCE + " of " + left + " lines" : (few ? "" : "all ") + left + (left === 1 ? " line" : " lines");
    return line(8, 1, [
      !few && item.kind === "hunk" && ["up", "↑ " + STEP, 46, show("up")],
      !few && (item.kind === "more" || view.isBetween(item)) && ["down", "↓ " + STEP, 46, show("down")],
      ["all", "Show " + count, 60 + 7 * count.length, show("all")],
    ]).map((button) => ({ ...button, h: view.rowPx - 2 }));
  }
  if (item.kind === "bar") return line(10, 5, [
    item.shown > 0 && ["hide", "Hide comments", 108, (view, cx) => view.showThreads(item.file, false, cx)],
    item.hidden > 0 && ["show", "Show " + item.hidden + " hidden", 104, (view, cx) => view.showThreads(item.file, true, cx)],
    item.counts.outdated > 0 && ["outdated", item.counts.outdated + " on older code", 118, (view, cx) => view.showOutdated(item.file, cx)],
  ]);
  if (item.kind === "thread") return line(box.left + box.width - 56, 3, [["hide", "Hide", 48, (view, cx) => view.fold([thread], false, cx)]]);
  if (item.kind === "actions") return line(x, 5, [
    ["reply", "Reply", 54, (view, cx) => view.startReply(thread, cx), { primary: true, off: !thread.canReply }],
    ["resolve", thread.resolved ? "Unresolve" : "Resolve", thread.resolved ? 80 : 68, (view, cx) => view.resolve(cx, thread), { off: thread.resolved ? !thread.canUnresolve : !thread.canResolve }],
    ["send", ...agent, (view, cx) => view.sendThread(thread, cx)],
  ]);
  if (item.kind === "reply") return line(box.left + 1 + INDENT + RULE + SPACE, 98, [
    ["post", "Post reply", 80, (view, cx) => view.reply(cx, thread), { primary: true }],
    ["send", ...agent, (view, cx) => view.sendThread(thread, cx)],
    ["cancel", "Cancel", 60, (view, cx) => view.endReply(cx)],
  ], box.left + box.width - PAD);
  return [];
}

export const buttonAt = (view, item, box, { x, y }) => buttonsOf(view, item, box).find((button) => x >= button.x && x <= button.x + button.w && y >= button.y && y <= button.y + button.h) ?? null;

function drawButton(t, { label, x, y, w, h, primary, off }) {
  return div().absolute().left(x).top(y).w(w).h(h).flex().items_center().justify_center().rounded(6).border_1().text_size(11.5).whitespace_nowrap().cursor_pointer()
    .border_color(primary && !off ? t.solid : t.input).bg(primary && !off ? t.solid : t.raised).text_color(off ? t.dim : primary ? t.solid_foreground : t.foreground).child(label);
}

// The row of a hunk, or the one below the last line: what is hidden there, and the buttons that show it.
export function gapRow(view, t, item, row, on) {
  const buttons = buttonsOf(view, item, {}), end = buttons.reduce((most, button) => Math.max(most, button.x + button.w), 0);
  const text = view.isReading(item) ? "Reading the file…" : item.text ?? "";
  return div().relative().w_full().h(row).flex_none().bg(on ? t.selected : buttons.length ? t.raised : t.background).when(buttons.length > 0, (el) => el.cursor_pointer())
    .child(div().absolute().left(end + 10).right(0).top(0).h(row).flex().items_center().overflow_hidden().text_color(t.dim).child(div().min_w(0).truncate().child(printable(text))))
    .child(div().absolute().left(0).top(0).h(row).font_family(uiFont()).children(buttons.map((button) => drawButton(t, button))));
}

// ---- Parts that the code and the conversation share ---------------------------

const colourOf = (t, thread) => (thread.resolved ? t.dim : t.accent);
// The first letter of a name, or of the emoji that it starts with.
const initial = (name) => (Array.from(name)[0] ?? "?").toUpperCase();

function avatar(t, name, colour) {
  return div().flex_none().w(16).h(16).rounded(8).flex().items_center().justify_center().bg(colour + "40").text_color(t.foreground).text_size(9.5).font_bold().child(initial(name));
}

export function chipsOf(thread) {
  return [thread.resolved ? ["Resolved", "ansi2"] : ["Open", "accent"], thread.line == null && !thread.onFile ? ["Older code", "muted"] : null].filter(Boolean);
}

// low: the date is on its own line below the name.
export function who(view, t, comment, low = false) {
  const date = div().flex_none().text_size(11).text_color(t.dim).child(when(comment.at) + (comment.edited ? " · edited" : ""));
  const name = h_flex().h(WHO).gap(6).items_center().min_w(0).text_size(12)
    .child(avatar(t, comment.author, comment.bot ? t.dim : t.accent))
    .child(div().min_w(0).truncate().font_semibold().child("@" + printable(comment.author)))
    .when(Boolean(comment.bot), (el) => el.child(view.chip(t, ["Bot", "muted"])))
    .when(Boolean(comment.pending), (el) => el.child(view.chip(t, ["Pending", "blocked"])));
  return low ? v_flex().flex_none().child(name).child(h_flex().h(DATE).items_center().child(date)) : name.child(date);
}

const countText = ({ open, resolved, outdated }) => [open ? open + " open" : "", resolved ? resolved + " resolved" : "", outdated && !open && !resolved ? "The code of " + (outdated === 1 ? "this thread" : "these threads") + " changed" : ""].filter(Boolean).join(" · ");

// ---- In the code --------------------------------------------------------------

// The mark beside a line with threads. Filled: the threads are hidden. A click shows or hides them.
export function badge(view, t, threads) {
  const column = div().flex_none().w(BADGE).h_full().flex().items_center().justify_center();
  if (!threads) return column;
  const open = threads.filter((thread) => !thread.resolved), colour = open.length ? t.accent : t.ansi2, hidden = threads.some((thread) => !view.shows(thread));
  return column.cursor_pointer().child(div().w(16).h(16).rounded(8).border_1().border_color(colour).flex().items_center().justify_center().font_family(uiFont()).text_size(9.5).font_bold()
    .bg(hidden ? colour : colour + "26").text_color(hidden ? t.solid_foreground : t.foreground)
    .child(threads.length > 1 ? String(threads.length) : open.length ? initial(threads[0].comments[0].author) : "✓"));
}

export const isCard = (item) => ["bar", "thread", "comment", "replies", "earlier", "actions", "reply"].includes(item.kind);

export function cardRow(view, t, item, row, box) {
  const height = heightOf(view, item, row, box), buttons = buttonsOf(view, item, box).map((button) => drawButton(t, button));
  const base = div().relative().w_full().h(height).flex_none().font_family(uiFont()).text_size(TEXT);
  if (item.kind === "bar") {
    const end = buttonsOf(view, item, box).reduce((most, button) => Math.max(most, button.x + button.w), 0);
    return base.bg(t.raised).children(buttons).child(div().absolute().left(end + 10).top(0).h(height).flex().items_center().whitespace_nowrap().text_size(11.5).text_color(t.muted).child(countText(item.counts)));
  }
  const thread = item.thread, colour = colourOf(t, thread), chosen = view.sel?.kind === "thread" && view.sel.id === thread.id;
  const edge = chosen ? t.accent : thread.resolved ? t.border : t.accent + "80";
  const last = item.kind === "actions" || item.kind === "reply", under = item.under || item.kind === "replies";
  const card = v_flex().absolute().left(box.left).top(0).w(box.width).h(last ? height - GAP : height).px(under ? 0 : PAD).bg(under ? t.raised : t.surface).border_l(1).border_r(1).border_color(edge).overflow_hidden()
    .when(last, (el) => el.border_b(1).rounded_b(8));
  if (item.kind === "thread") {
    return base.child(card.border_t(1).rounded_t(8).bg(chosen ? t.selected : t.raised).child(h_flex().h(HEAD - 1).pr(56).gap(8).items_center().min_w(0)
      .child(div().flex_none().w(3).h(14).rounded(2).bg(colour))
      .child(div().min_w(0).truncate().font_semibold().text_size(11.5).child(placeText(thread) + (item.place === "away" ? " · not in this diff" : "")))
      .when(view.isNew("t" + thread.id), (el) => el.child(view.chip(t, ["New", "accent"])))
      .children(chipsOf(thread).map((chip) => view.chip(t, chip)))
      .when(Boolean(thread.resolvedBy), (el) => el.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child("by @" + printable(thread.resolvedBy)))))).children(buttons);
  }
  // Each row of the block draws its part of the vertical line, from its top to its bottom.
  // (Herdr does not draw a child that is added to an element after that element has its parent.)
  const inBlock = (...parts) => card.child(div().absolute().left(INDENT).top(0).w(RULE).h_full().bg(t.dim))
    .child(v_flex().absolute().left(INDENT + RULE + SPACE).top(0).w(box.under).h_full().when(!item.first, (el) => el.border_t(1).border_color(t.border)).children(parts));
  if (item.kind === "replies") return base.child(card.child(repliesRow(t, thread, item.closed)));
  if (item.kind === "comment") {
    const text = div().w(widthOf(item, box)).flex_none().child(TextView.markdown("pr-code-" + item.comment.id, textOf(item.comment).text).selectable(true));
    if (item.under) return base.child(inBlock(div().flex_none().h(REPLY_TOP - (item.first ? 0 : 1)), who(view, t, item.comment, box.under < NAME_AND_DATE), text));
    return base.child(card.child(who(view, t, item.comment)).child(text).child(div().absolute().left(0).right(0).bottom(0).h(1).bg(t.border)));
  }
  if (item.kind === "earlier") return base.child(inBlock(div().h_full().flex().items_center().child(div().text_size(11.5).text_color(t.accent).cursor_pointer().child("Show " + item.count + " more " + (item.count === 1 ? "reply" : "replies")))));
  return base.child(item.kind === "reply" ? inBlock(replyBox(view, t).mt(6).h(86)) : card).children(buttons);
}

// The row that closes and opens the replies of a thread.
function repliesRow(t, thread, closed) {
  return h_flex().h(REPLIES).px(PAD).items_center().text_size(11.5).text_color(t.muted).cursor_pointer()
    .child(div().min_w(0).truncate().child(closed ? "▸ " + printable(repliesText(thread)) : "▾ Collapse replies"));
}

function replyBox(view, t) {
  return div().flex_none().px(8).py(4).rounded(6).border_1().border_color(view.typing && view.typingIn === view.replyInput ? t.accent : t.input).bg(t.background).cursor_text().overflow_hidden()
    .child(Textarea.new(view.replyInput).text_size(TEXT).text_color(t.foreground));
}

// ---- In the conversation ------------------------------------------------------

// A thread as GitHub shows it: where it is, the code it was written on, every comment, the actions.
export function threadCard(view, t, entry) {
  const thread = entry.thread, shown = view.shows(thread), count = thread.comments.length, id = thread.id, on = view.sel?.kind === "entry" && view.sel.id === entry.key;
  const [main, ...replies] = thread.comments, shut = replies.length > 0 && view.closed.has(id), box = view.replying === id && !shut;
  const low = (view.width ?? 700) - 22 - INDENT - RULE - SPACE - PAD < NAME_AND_DATE; // The list has 10 px on each side.
  const said = (comment) => v_flex().flex_none().child(who(view, t, comment, low && comment !== main)).child(div().text_size(TEXT).child(view.said(comment)));
  const code = thread.hunk.split("\n").slice(1).slice(-HUNK_LINES);
  const tone = (text) => (text[0] === "+" ? t.ansi2 + "24" : text[0] === "-" ? t.ansi1 + "24" : "#00000000");
  return v_flex().flex_none().rounded(8).border_1().border_color(on ? t.accent : t.border).bg(t.surface)
    .child(h_flex().id("pr-card-" + entry.key).min_h(30).px(10).gap(8).items_center().rounded_t(8).bg(on ? t.selected : t.raised).cursor_pointer()
      .on_click((_e, cx) => { const fresh = view.isNew(entry.key); view.select({ kind: "entry", id: entry.key }, cx); view.fold([thread], fresh || !shown, cx); })
      .child(div().flex_none().w(10).text_color(t.muted).child(shown ? "▾" : "▸"))
      .child(div().min_w(0).truncate().font_semibold().text_size(12).child(printable(thread.path) + (thread.line == null ? "" : ":" + thread.line)))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(shown ? placeText(thread) : "@" + printable(thread.comments[0].author) + " · " + count + (count === 1 ? " comment" : " comments")))
      .children([...(view.isNew(entry.key) ? [["New", "accent"]] : []), ...chipsOf(thread)].map((chip) => view.chip(t, chip))))
    .when(shown && code.some((text) => text.trim()), (el) => el.child(v_flex().flex_none().py(4).border_b(1).border_color(t.border).overflow_hidden().font_family(codeFont()).text_size(11.5)
      .children(code.map((text) => div().h(17).px(10).whitespace_nowrap().bg(tone(text)).child(printable(text.slice(0, 400).replace(/\p{Cs}$/u, "")) || " ")))))
    .when(shown && Boolean(main), (el) => el.child(said(main).px(PAD).pb(8).border_b(1).border_color(t.border)))
    .when(shown && (replies.length > 0 || box), (el) => el.child(v_flex().flex_none().bg(t.raised).when(box, (el) => el.rounded_b(8))
      .when(replies.length > 0, (el) => el.child(div().id("pr-replies-" + id).on_click((_e, cx) => view.toggleReplies(thread, cx)).child(repliesRow(t, thread, shut))))
      .when(!shut, (el) => el.child(v_flex().ml(INDENT).mb(box ? 8 : 0).pl(SPACE).pr(PAD).border_l(RULE).border_color(t.dim)
        .children(replies.map((comment, index) => said(comment).pt(REPLY_TOP).pb(8).when(index > 0, (el) => el.border_t(1).border_color(t.border))))
        .when(box, (el) => el.child(v_flex().flex_none().py(8).gap(6).when(replies.length > 0, (el) => el.border_t(1).border_color(t.border)).child(replyBox(view, t)).child(h_flex().gap(6).flex_wrap()
          .child(view.button(t, "pr-post-" + id, "Post reply", (cx) => view.reply(cx, thread), { primary: true }))
          .child(view.button(t, "pr-agent-" + id, "Send to agent", (cx) => view.sendThread(thread, cx)))
          .child(view.button(t, "pr-unreply-" + id, "Cancel", (cx) => view.endReply(cx))))))))))
    .when(shown && !box, (el) => el.child(h_flex().px(PAD).py(8).gap(6).flex_wrap()
        .child(view.button(t, "pr-reply-" + id, "Reply", (cx) => view.startReply(thread, cx), { primary: true, off: !thread.canReply }))
        .child(view.button(t, "pr-resolve-" + id, thread.resolved ? "Unresolve" : "Resolve", (cx) => view.resolve(cx, thread), { off: thread.resolved ? !thread.canUnresolve : !thread.canResolve }))
        .when(view.full.at.has(entry.key), (el) => el.child(view.button(t, "pr-goto-" + id, "Show in the code", (cx) => view.showInCode(thread, cx))))
        .child(view.button(t, "pr-agent-" + id, "Send to agent", (cx) => view.sendThread(thread, cx)))));
}
