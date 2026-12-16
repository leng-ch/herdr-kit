// Briefing: every agent's goal, state and next step on one board, so nobody has to open
// each space to remember where it stopped. brief.py (a Claude Code Stop hook) writes one
// brief per terminal into ~/.config/herdr-app/briefs/; this mod only reads them.
//
// Two shapes, by props:
//   {}                        the board, an overlay (mod.open:briefing, cmd-shift-b)
//   { card, width, sticky }   the full brief of terminal `card`, a window the pane header
//                             (mods/pane-id) opens over its pane while the pointer is on it

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, focused, run, theme, shared, setShared, props, openOverlay, closeOverlay, readTextFile, watchFolder, exec, hc, appHome, home, checking, notify, settings } from "herdr";
import { promptText } from "./prompt.js";

const DIR = () => `${appHome()}/briefs`;
const SCRIPT = () => `${appHome()}/mods/briefing/brief.py`;
// The avatar colors the spaces sidebar uses, so a card and its space look alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const WORD = { blocked: "Needs you", done: "Not read", working: "Working", idle: "Read" };
const OWNER = { you: "You", agent: "Agent", close: "Close" };
const FILTERS = [
  { id: "all", label: "All", test: () => true },
  { id: "done", label: "Not read", test: (a) => a.status === "done" },
  { id: "blocked", label: "Needs you", test: (a) => a.status === "blocked" },
  { id: "working", label: "Working", test: (a) => a.status === "working" },
];
const CARD_H = 264;
const CARD_MIN = 330;
const GAP = 10;
const CARD_CLOSE_AFTER_MS = 200;

function age(ms) {
  if (!ms) return "";
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function where(brief) {
  if (!brief?.cwd) return "";
  const h = home();
  const folder = brief.cwd === h ? "~" : brief.cwd.startsWith(h + "/") ? brief.cwd.slice(h.length + 1).replace(/^Projects\//, "") : brief.cwd;
  return [folder, brief.branch, brief.pr ? `PR ${brief.pr}` : null].filter(Boolean).join(" · ");
}

async function loadBriefs(addresses) {
  const out = {};
  await Promise.all(addresses.map(async (address) => {
    try {
      const text = await readTextFile(`${DIR()}/${address}.json`);
      if (text) out[address] = JSON.parse(text);
    } catch { /* half-written or gone: the next watch event reads it again */ }
  }));
  return out;
}

export default class Briefing extends View {
  init(_props, cx) {
    this.card = props()?.card ?? null;
    this.briefs = {};
    this.loaded = "";
    this.busy = new Set(); // addresses being summarized again
    cx.timer.every(60000, (cx) => cx.notify()); // ages
    // Tasks start from init and timers only: one started inside render() never runs.
    cx.spawn(async (cx) => {
      for (;;) {
        await this.reload(cx);
        if (checking()) return;
        await watchFolder(DIR());
      }
    });
    // Agents come and go: read the briefs again when the set changes.
    cx.timer.every(5000, (cx) => {
      if (this.addresses().join(",") !== this.loaded) cx.spawn(async (cx) => this.reload(cx));
    });
    if (this.card) {
      this.inside = false;
      this.entered = false;
      this.leaves = 0;
      // The card lies over one pane: it goes when the person shows another tab or space.
      cx.timer.every(400, () => { if (!this.onShownTab() || this.replaced()) this.closeCard(); });
      return;
    }
    this.at = 0;
    // The board opens on the agent the person was in, not on the first card.
    this.openOn = focused()?.terminal ?? focused()?.agent ?? agents().find((a) => a.focused)?.address ?? null;
    this.filter = "all";
    this.query = "";
    this.composing = false;
    this.width = 1200;
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(250, () => { if (!this.composing && !this.searching) this.handle.focus(); });
    this.search = InputState.new({ placeholder: "space, ticket, or PR" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value(); this.at = 0; cx.notify(); });
    this.search.on("focus", (_e, cx) => { this.searching = true; cx.notify(); });
    this.search.on("blur", (_e, cx) => { this.searching = false; cx.notify(); });
    this.search.on("submit", () => this.handle.focus());
    this.message = InputState.new({ placeholder: "Tell the agent what to do next" });
    this.message.on("submit", (_e, cx) => this.send(cx));
  }

  addresses() {
    return this.card ? [this.card] : agents().map((a) => a.address);
  }

  async reload(cx) {
    const addresses = this.addresses();
    this.loaded = addresses.join(",");
    this.briefs = await loadBriefs(addresses);
    this.ready = true;
    cx.notify();
  }

  resummarize(address, cx) {
    if (this.busy.has(address)) return;
    this.busy.add(address);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", [SCRIPT(), "backfill", address], { timeout: 200000 });
        if (r.code !== 0) notify({ title: "Briefing", body: (r.stderr || r.stdout).trim().slice(0, 200), level: "error" });
      } catch (e) {
        notify({ title: "Briefing", body: String(e).slice(0, 200), level: "error" });
      }
      this.busy.delete(address);
      await this.reload(cx);
    });
  }

  // ---- the card ----

  ownsStickyState() {
    return shared("briefing.card")?.overlay === props()?.overlay;
  }

  closeCard() {
    if (props()?.sticky && this.ownsStickyState()) setShared("briefing.card", null);
    closeOverlay(props()?.overlay);
  }

  // A card a key opened goes when another card took its place, or when its state was cleared.
  // The header writes that state in the same step that opens the card, before the first timer.
  replaced() {
    return Boolean(props()?.sticky) && !this.ownsStickyState();
  }

  onShownTab() {
    const agent = agents().find((a) => a.address === this.card);
    return Boolean(agent) && agent.tab === focused()?.tab;
  }

  // A card the pointer opened closes when the pointer leaves it. A card a key opened (sticky)
  // waits until the pointer was on it one time.
  pointer(e, cx) {
    const at = e.local_position;
    const box = e.bounds;
    if (!at || !box) return;
    const inside = at.x >= 0 && at.y >= 0 && at.x <= box.width && at.y <= box.height;
    if (inside) {
      this.inside = true;
      this.entered = true;
      return;
    }
    if (!this.inside && this.leaves) return;
    this.inside = false;
    if (props()?.sticky && !this.entered) return;
    const mine = ++this.leaves;
    cx.timer.after(CARD_CLOSE_AFTER_MS, () => { if (mine === this.leaves && !this.inside) this.closeCard(); });
  }

  hide(brief) {
    setShared("briefing.hidden", { ...(shared("briefing.hidden") ?? {}), [this.card]: brief.at });
    this.closeCard();
  }

  putInInput(text, cx) {
    const address = this.card;
    const agent = agents().find((a) => a.address === address);
    const kept = !agent || !this.onShownTab() ? "its pane is not shown" : agent.status === "blocked" ? "the agent waits for your answer" : null;
    cx.write_to_clipboard(text);
    this.closeCard();
    if (kept) {
      notify({ title: `Copied the next step of ${address}`, body: `Not put in the input: ${kept}.`, level: "warning", timeout: 5000 });
      return;
    }
    // terminal.paste has no target: it goes to the focused terminal, so pane.focus comes first.
    run("pane.focus", { terminal: address });
    run("terminal.paste");
  }

  renderCard(cx) {
    const t = theme();
    const address = this.card;
    const brief = this.briefs[address];
    const agent = agents().find((a) => a.address === address);
    const busy = this.busy.has(address);
    const next = promptText(brief?.next);
    const mono = settings().font_family;
    const row = (label, body) => h_flex().items_start().gap(10)
      .child(div().flex_none().w(38).pt(2).text_size(10.5).font_semibold().text_color(t.accent).child(label))
      .child(body);
    const button = (id, label, action) => div().id(id).flex_none().h(24).px(9).flex().items_center().rounded(6).border_1().border_color(t.input).bg(t.raised)
      .text_size(11.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(action).child(label);
    // frame "none": this is the whole card. The canvas color is darker than a pane, so the card stands out.
    return v_flex().id("briefing-card").w(props()?.width || 520).bg(t.canvas).border_1().border_color(t.accent).rounded(10).shadow_lg().overflow_hidden()
      .text_size(12.5).text_color(t.foreground)
      .on_window_mouse_move((e, cx) => this.pointer(e, cx))
      // A press Herdr gets from a window drags it; the card stays on its pane.
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().flex_none().h(30).px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().px(6).rounded(5).bg(t.raised).text_size(11).text_color(t.muted).font_family(mono).child(address))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).font_family(mono).child(where(brief) || agent?.title || ""))
        .when(Boolean(brief), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${age(brief.at)} ago`))))
      .when(!brief, (el) => el.child(div().px(12).py(12).text_color(t.dim).child(this.ready ? "No summary yet. It comes when the agent's next turn ends." : "")))
      .when(Boolean(brief), (el) => el
        .child(v_flex().px(12).pt(10).pb(8).gap(8)
          .child(row("Goal", div().flex_1().min_w(0).child(brief.goal || agent?.title || "")))
          .child(row("State", div().flex_1().min_w(0).text_color(t.muted).child(busy ? "Summarizing again…" : brief.state || "")))
          .child(row("Next", h_flex().flex_1().min_w(0).items_start().gap(6)
            .child(div().pt(1).child(this.ownerTag(t, brief.owner)))
            .child(next
              ? div().id("bc-next").flex_1().min_w(0).mx_neg_1().px_1().rounded(4).font_medium().cursor_pointer()
                .hover((s) => s.bg(t.hover)).tooltip("Put in the input")
                .on_click((_e, cx) => this.putInInput(next, cx)).child(next)
              : div().flex_1().min_w(0).font_medium().text_color(t.dim).child("No next step")))))
        .child(h_flex().pl(60).pr(12).pb(10).gap(6).items_center()
          .child(button("bc-again", "Summarize again", (_e, cx) => this.resummarize(address, cx)))
          .child(button("bc-board", "Board", () => { this.closeCard(); run("mod.open", { name: "briefing" }); }))
          .child(button("bc-hide", "Hide until the next summary", () => this.hide(brief)))));
  }

  // ---- the board ----

  list() {
    const q = this.query.trim().toLowerCase();
    const test = FILTERS.find((f) => f.id === this.filter).test;
    return agents()
      .filter(test)
      .map((agent) => ({ agent, brief: this.briefs[agent.address] }))
      .filter(({ agent, brief }) => !q || [agent.space_name, agent.title, agent.address, brief?.goal, brief?.state, brief?.next, brief?.branch, brief?.cwd, brief?.pr && `pr ${brief.pr}`]
        .some((s) => s && String(s).toLowerCase().includes(q)))
      .sort((a, b) => (RANK[b.agent.status] ?? 0) - (RANK[a.agent.status] ?? 0) || (b.brief?.at ?? 0) - (a.brief?.at ?? 0) || b.agent.seq - a.agent.seq);
  }

  close() {
    closeOverlay(props()?.overlay);
  }

  goTo(agent) {
    this.close();
    run("space.select", { id: agent.space });
    run("pane.focus", { terminal: agent.address });
  }

  peek(agent) {
    const terminal = agent.address;
    this.close();
    openOverlay({
      kind: "dialog", width: 0.8, height: 0.8,
      layout: { type: "column", children: [
        { type: "block", size: { px: 30 }, content: { mod: "peek", props: { terminal } } },
        { type: "block", content: { terminal } },
      ] },
    });
  }

  compose(cx) {
    this.composing = true;
    this.message.set_value("");
    this.message.focus();
    cx.notify();
  }

  send(cx) {
    const item = this.list()[this.at];
    const text = this.message.value().trim();
    if (!item || !text) return;
    const address = item.agent.address;
    this.composing = false;
    this.handle.focus();
    cx.notify();
    cx.spawn(async () => {
      try {
        const r = await hc(["send", address, text]);
        if (r.code === 0) notify({ title: `Sent to ${address}`, body: text.slice(0, 120), level: "success", timeout: 2500 });
        else notify({ title: `Not sent to ${address}`, body: (r.stderr || r.stdout).trim().slice(0, 200), level: "error" });
      } catch (e) {
        notify({ title: `Not sent to ${address}`, body: String(e).slice(0, 200), level: "error" });
      }
    });
  }

  key(e, cx, items, cols) {
    const k = e.key;
    if (this.composing) {
      if (k === "escape") { this.composing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      return;
    }
    if (this.searching) {
      if (k === "escape" || k === "down") { this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      return;
    }
    const item = items[this.at];
    const last = items.length - 1;
    if (k === "right") this.at = Math.min(last, this.at + 1);
    else if (k === "left") this.at = Math.max(0, this.at - 1);
    else if (k === "down") this.at = Math.min(last, this.at + cols);
    else if (k === "up") this.at = Math.max(0, this.at - cols);
    else if (k === "tab") { this.filter = FILTERS[(FILTERS.findIndex((f) => f.id === this.filter) + 1) % FILTERS.length].id; this.at = 0; }
    else if (k === "/") this.search.focus();
    else if (!item) return;
    else if (k === "enter") this.goTo(item.agent);
    else if (k === "space" || k === " ") this.peek(item.agent);
    else if (k === "c") this.compose(cx);
    else if (k === "r") this.resummarize(item.agent.address, cx);
    else if (k === "x") openOverlay({ mod: "confirm", kind: "dialog", props: { title: `Close agent ${item.agent.address}?`, detail: `${item.agent.space_name}: its program ends. This cannot be undone.`, command: { name: "terminal.kill", args: { terminal: item.agent.address } } } });
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  ownerTag(t, owner) {
    const o = OWNER[owner] ? owner : "you";
    const [bg, fg] = o === "you" ? [t.accent, t.accent_foreground] : o === "agent" ? [t.working + "30", t.working] : [t.raised, t.muted];
    return div().flex_none().px(6).rounded(4).bg(bg).text_color(fg).text_size(10.5).font_semibold().child(OWNER[o]);
  }

  keycap(t, label) {
    return div().flex_none().px(5).rounded(4).border_1().border_color(t.input).bg(t.raised).text_size(10.5).text_color(t.muted).font_family(settings().font_family).child(label);
  }

  button(t, id, label, cap, primary, action) {
    return h_flex().id(id).flex_none().h(26).px(10).gap(6).items_center().rounded(6).border_1()
      .border_color(primary ? t.accent : t.input).bg(primary ? t.accent : t.raised)
      .text_color(primary ? t.accent_foreground : t.foreground).text_size(12).cursor_pointer()
      .hover((s) => s.opacity(0.85)).on_click(action)
      .child(div().when(primary, (el) => el.font_semibold()).child(label))
      .when(Boolean(cap) && !primary, (el) => el.child(this.keycap(t, cap)))
      .when(Boolean(cap) && primary, (el) => el.child(div().text_size(11).child(cap)));
  }

  boardCard(t, { agent, brief }, index, width) {
    const selected = index === this.at;
    const st = agent.status;
    const unread = st === "done" || st === "blocked";
    const colors = shared("space.colors") ?? {};
    const color = colors[agent.space] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const busy = this.busy.has(agent.address);
    const row = (label, body) => h_flex().items_start().gap(8)
      .child(div().flex_none().w(36).pt(1).text_size(11.5).text_color(t.dim).child(label))
      .child(body);
    // Two lines at most: a card keeps its height whatever the text.
    const two = (el) => el.flex_1().min_w(0).max_h(44).overflow_hidden();
    return v_flex().id(`brief-${agent.address}`).flex_none().w(width).h(CARD_H).p(12).gap(7).rounded(10)
      .border_1().border_color(selected ? t.accent : t.border).bg(selected ? t.raised : t.surface)
      .overflow_hidden().cursor_pointer()
      .on_click((_e, cx) => { if (this.at !== index) { this.at = index; this.composing = false; this.handle.focus(); cx.notify(); } })
      .child(h_flex().gap(7).items_center()
        .child(h_flex().flex_none().size(18).rounded(5).bg(fill).items_center().justify_center().text_size(10).font_bold().text_color(t.chrome).child([...(agent.space_name || "?")][0].toUpperCase()))
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).when(unread, (el) => el.font_bold()).when(!unread, (el) => el.font_medium()).child(agent.space_name))
        .child(div().flex_none().px(6).rounded(5).bg(t.raised).text_size(11).text_color(t.muted).font_family(settings().font_family).child(agent.address))
        .child(h_flex().flex_none().gap(5).items_center().text_size(11).text_color(st === "idle" ? t.muted : t[st] ?? t.muted)
          .child(div().flex_none().size(7).rounded(4).when(st !== "idle", (el) => el.bg(t[st] ?? t.dim)).when(st === "idle", (el) => el.border_1().border_color(t.dim)))
          .child(WORD[st] ?? st))
        .child(div().flex_none().text_size(11).text_color(t.dim).font_family(settings().font_family).child(age(brief?.at))))
      .child(div().truncate().text_size(11).text_color(t.muted).font_family(settings().font_family).child(where(brief) || agent.title || ""))
      .when(Boolean(brief), (el) => el
        .child(row("Goal", two(div()).child(brief.goal || "")))
        .child(row("State", two(div()).text_color(t.muted).child(busy ? "Summarizing again…" : brief.state || "")))
        .child(row("Next", h_flex().flex_1().min_w(0).items_start().gap(6)
          .child(div().pt(1).child(this.ownerTag(t, brief.owner)))
          .child(two(div()).font_medium().child(brief.next || "No next step")))))
      .when(!brief, (el) => el
        .child(row("Goal", two(div()).child(agent.title || "")))
        .child(row("State", two(div()).text_color(t.dim).child(busy ? "Summarizing…" : "No summary yet. It comes when the agent's next turn ends, or press R."))))
      .child(div().flex_1())
      .when(selected && !this.composing, (el) => el.child(h_flex().gap(6)
        .child(this.button(t, "bf-go", "Go to", "↵", true, () => this.goTo(agent)))
        .child(this.button(t, "bf-peek", "Peek", "Space", false, () => this.peek(agent)))
        .child(this.button(t, "bf-continue", "Continue", "C", false, (_e, cx) => this.compose(cx)))))
      .when(selected && this.composing, (el) => el.child(h_flex().gap(6).items_center()
        .child(Input.new(this.message).flex_1().min_w(0).h(28).px(8).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(12.5).text_color(t.foreground))
        .child(this.button(t, "bf-send", "Send", "↵", true, (_e, cx) => this.send(cx)))));
  }

  renderBoard(cx) {
    const t = theme();
    const all = agents();
    const items = this.list();
    if (this.openOn) {
      // Waits for the briefs: they decide the order of the cards.
      const index = items.findIndex((item) => item.agent.address === this.openOn);
      if (index >= 0) this.at = index;
      if (this.ready) this.openOn = null;
    }
    if (this.at > items.length - 1) this.at = Math.max(0, items.length - 1);
    const inner = this.width - 36;
    const cols = Math.max(1, Math.min(4, Math.floor((inner + GAP) / (CARD_MIN + GAP))));
    const cardWidth = Math.floor((inner - GAP * (cols - 1)) / cols);
    const rows = [];
    for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols));
    const count = (id) => all.filter(FILTERS.find((f) => f.id === id).test).length;
    const hint = (cap, text) => h_flex().flex_none().gap(6).items_center().child(this.keycap(t, cap)).child(text);
    return v_flex().id("briefing").track_focus(this.handle).size_full().bg(t.background).text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => { const w = size.width / (settings().zoom || 1); if (Math.abs(w - this.width) > 1) { this.width = w; cx.notify(); } })
      .on_key_down((e, cx) => this.key(e, cx, items, cols))
      .child(h_flex().flex_none().h(54).px(18).gap(12).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(15).font_semibold().child("Briefing"))
        .child(div().text_size(12).text_color(t.muted).child(`All ${all.length} agents · ${count("done")} not read · ${count("working")} working`))
        .child(div().flex_1())
        .child(Input.new(this.search).w(230).h(28).px(10).rounded(6).border_1().border_color(this.searching ? t.accent : t.input).bg(t.chrome).text_size(12.5).text_color(t.foreground))
        .child(h_flex().flex_none().gap(6).items_center().text_size(12).text_color(t.muted).child("Open or close").child(this.keycap(t, "⌘⇧B")))
        .child(this.button(t, "bf-close", "Close", "Esc", false, () => this.close())))
      .child(h_flex().flex_none().px(18).pt(10).gap(4).items_center()
        .children(FILTERS.map((f) => {
          const on = f.id === this.filter;
          return h_flex().id(`bf-filter-${f.id}`).flex_none().h(26).px(10).gap(6).items_center().rounded(6).border_1()
            .border_color(on ? t.input : t.background).bg(on ? t.raised : t.background).text_size(12).text_color(on ? t.foreground : t.muted)
            .cursor_pointer().hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => { this.filter = f.id; this.at = 0; cx.notify(); })
            .child(f.label).child(div().text_color(t.dim).child(String(count(f.id))));
        }))
        .child(div().flex_1())
        .child(div().text_size(11.5).text_color(t.dim).child("Sorted by urgency · a summary updates when a turn ends")))
      .child(v_flex().id("briefing-cards").flex_1().min_h(0).px(18).py(12).gap(GAP).overflow_y_scrollbar()
        .when(items.length === 0, (el) => el.child(div().pt(40).text_color(t.dim).child(all.length ? "No agent matches." : "No agents yet. An agent shows here when it reports its status.")))
        .children(rows.map((row, r) => h_flex().flex_none().gap(GAP)
          .children(row.map((item, i) => this.boardCard(t, item, r * cols + i, cardWidth))))))
      .child(h_flex().flex_none().h(38).px(18).gap(16).items_center().border_t(1).border_color(t.border).text_size(11.5).text_color(t.muted)
        .child(hint("←↑↓→", "move"))
        .child(hint("↵", "go to the pane"))
        .child(hint("Space", "peek the terminal"))
        .child(hint("C", "continue with a message"))
        .child(hint("R", "summarize again"))
        .child(hint("X", "close the agent"))
        .child(hint("/", "filter"))
        .child(hint("Tab", "next view"))
        .child(div().flex_1()));
  }

  render(cx) {
    return this.card ? this.renderCard(cx) : this.renderBoard(cx);
  }
}
