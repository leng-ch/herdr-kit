// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane-id" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.
// A stopped agent with a brief (mods/briefing) shows its next step in place of the folder.
// The pointer on that line for 150 ms opens the full brief as a card over the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, focused, props, run, theme, home, layout, settings, shared, setShared, openOverlay, closeOverlay, watchFolder, nextCommand, checking } from "herdr";
import { briefsDir, loadBrief, age, ownerTag } from "./brief.js";

const GOAL_FROM_WIDTH = 900;
const OPEN_AFTER_MS = 150;

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export default class Pane extends View {
  init(_props, cx) {
    this.hovered = false;
    this.copies = 0;
    this.copied = false;
    this.brief = null;
    this.briefOf = null;
    this.onBrief = false;
    this.box = null;
    this.width = 0;
    this.card = null;
    cx.timer.every(60000, (cx) => { if (this.brief) cx.notify(); });
    cx.timer.every(5000, (cx) => {
      if ((this.me()?.terminal ?? null) !== this.briefOf) cx.spawn(async (cx) => this.reload(cx));
    });
    cx.spawn(async (cx) => {
      for (;;) {
        await this.reload(cx);
        if (checking()) return;
        await watchFolder(briefsDir());
      }
    });
    if (checking()) return;
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "brief") this.toggleCard();
        if (command === "pr") this.togglePr();
        if (command === "session") this.toggleSession();
      }
    });
  }

  async reload(cx) {
    const terminal = this.me()?.terminal ?? null;
    this.briefOf = terminal;
    this.brief = await loadBrief(terminal);
    cx.notify();
  }

  shownBrief(p) {
    const brief = this.brief;
    if (!brief || brief.terminal !== p.terminal) return null;
    // A working agent has its own news on screen; the brief is for coming back to a stopped one.
    if (!p.status || p.status === "working") return null;
    if (shared("briefing.hidden")?.[p.terminal] === brief.at) return null;
    return brief;
  }

  openCard(terminal, sticky) {
    if (!this.box) return null;
    this.closeCard(this.card);
    this.card = openOverlay({
      mod: "briefing", kind: "window", frame: "none",
      at: { x: this.box.x, y: this.box.y },
      props: { card: terminal, width: this.box.width, sticky },
    });
    return this.card;
  }

  closeCard(overlay) {
    if (!overlay) return;
    if (shared("briefing.card")?.overlay === overlay) setShared("briefing.card", null);
    try { closeOverlay(overlay); } catch { /* the card closed itself already */ }
  }

  // The key command pane-id:brief, for the focused pane.
  toggleCard() {
    const p = this.me();
    // A copy in a space that is not shown stays alive and its pane stays "focused" there.
    if (!p || focused()?.pane !== p.pane) return;
    // shared("briefing.card") outlives the app, and overlay IDs start again with it: only the
    // card this header opened counts as open. A card of another header closes itself (briefing).
    const open = shared("briefing.card");
    if (open && open.overlay === this.card) {
      this.closeCard(this.card);
      this.card = null;
      return;
    }
    if (!this.shownBrief(p)) return;
    const overlay = this.openCard(p.terminal, true);
    if (overlay) setShared("briefing.card", { overlay });
  }

  // The key command pane-id.pr, for the focused pane: a tab has one pull request pane
  // (mods/pr) at most. The command closes it when the tab has one, and opens it when not.
  togglePr() {
    const p = this.me();
    if (!p || focused()?.pane !== p.pane) return;
    const open = panes().filter((other) => other.tab === p.tab && other.mod === "pr");
    // The pane is told its terminal: a pane mod does not know which tab it is in.
    const here = panes().filter((other) => other.tab === p.tab && other.terminal);
    const terminal = p.terminal ?? (here.find((other) => other.status) ?? here[0])?.terminal;
    if (!open.length) return run("pane.split", { direction: "right", pane: p.pane, mod: "pr", props: terminal ? { terminal } : {} });
    for (const other of open) run("pane.close", { pane: other.pane });
  }

  // The key command pane-id.session, for the focused pane: shows the Session panel
  // (mods/session) in the panel stack of the layout, or hides the panel when it shows it.
  toggleSession() {
    const p = this.me();
    if (!p || focused()?.pane !== p.pane) return;
    const find = (node, id) => (!node ? null : node.id === id ? node : (node.children ?? []).reduce((hit, child) => hit ?? find(child, id), null));
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    if (!panel || !body?.children?.some((child) => child.id === "session")) return;
    // The tab bar remembers the panel of each space only for the panels named here.
    const known = shared("workspace.panels") ?? ["files", "changes"];
    if (!known.includes("session")) setShared("workspace.panels", [...known, "session"]);
    if (!panel.hidden && body.active === "session") return run("layout.hide", { id: "panel" });
    run("layout.select", { stack: "panel-body", child: "session" });
    run("layout.show", { id: "panel" });
  }

  briefLine(t, p, brief) {
    const label = (text) => div().flex_none().text_size(10.5).font_semibold().text_color(t.accent).child(text);
    return h_flex()
      .id(`ph-brief-${p.pane}`)
      .flex_1()
      .min_w(0)
      .h_full()
      .gap(7)
      .items_center()
      .on_hover((hovered, cx) => {
        this.onBrief = hovered;
        if (hovered) cx.timer.after(OPEN_AFTER_MS, () => { if (this.onBrief && focused()?.tab === p.tab) this.openCard(p.terminal, false); });
      })
      .when(this.width >= GOAL_FROM_WIDTH, (el) => el
        .child(label("Goal"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(brief.goal || p.title || ""))
        .child(div().flex_none().w(1).h(14).bg(t.border)))
      .child(label("Next"))
      .child(ownerTag(t, brief.owner))
      .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(brief.next || "No next step"))
      .child(div().flex_none().text_size(11).text_color(t.dim).font_family(settings().font_family).child(age(brief.at)));
  }

  // The terminal ID is the address other agents use with hc (hc send t6 ...),
  // so the click copies it, not the pane ID. The hc- prefix triggers the
  // hc-address skill in the agent that receives the pasted text.
  idChip(t, pane, id) {
    const copied = this.copied;
    const green = t.ansi2;
    return h_flex()
      .id(`ph-id-${pane}`)
      .flex_none()
      .items_center()
      .gap(5)
      .h(20)
      .px(6)
      .rounded(5)
      .border_1()
      .border_color(copied ? green + "73" : t.border)
      .bg(copied ? green + "29" : t.raised)
      .text_size(11)
      .font_family(settings().font_family)
      .text_color(copied ? green : t.muted)
      .cursor_pointer()
      .when(!copied, el => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip("Copy terminal ID")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        cx.write_to_clipboard(`hc-${id}`);
        const mine = ++this.copies;
        this.copied = true;
        cx.notify();
        cx.timer.after(1500, (cx) => {
          if (mine !== this.copies) return;
          this.copied = false;
          cx.notify();
        });
      })
      .child(copied ? "Copied" : id)
      .child(svg(`mods/pane-id/${copied ? "check" : "copy"}.svg`).size(11).flex_none());
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane-id/${icon}.svg`).size(14));
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const name = ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    const brief = this.shownBrief(p);
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 1) { this.width = size.width; cx.notify(); } })
      // The card opens at this header's place in the window; a pointer move anywhere reports it.
      .when(Boolean(brief), (el) => el.on_window_mouse_move((e) => { this.box = e.bounds; }))
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .when(Boolean(p.terminal), (el) => el.child(this.idChip(t, pane, p.terminal)))
      .when(!brief, (el) => el.child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd))))
      .when(Boolean(brief), (el) => el.child(this.briefLine(t, p, brief)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .child(h_flex().flex_none().gap(8).items_center()
        .when(!this.hovered, el => el.invisible())
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
