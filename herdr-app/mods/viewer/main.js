// A read-only file viewer beside the pull request pane: files as tabs, a file by its name,
// a search in all files, and the definition and the references of a name.
//
// Opens as a pane ("pane.split" with mod "viewer"). Its props say which version it shows:
//   { target, host, repo, number, oid, clone, path, line, changed }
// With oid null it shows the files of the folder in clone. An open viewer gets other props
// from shared("viewer.goto") and the command "show". The logic is in source.js, search.js,
// paths.js and editor-line.js, which have tests.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, Scrollbar, InputState, Input, Editor, EditorState, VirtualListScrollHandle } from "gpui-base";
import { exec, readTextFile, pickFolder, theme, settings, props, panes, focused, run, shared, setShared, nextCommand, checking } from "herdr";
import { createSource, keyOf, MAX_PATHS } from "./source.js";
import { checkClone, withClone } from "./clones.js";
import { goToLine, selection, lineOf } from "./editor-line.js";
import { indexPaths, filterPaths } from "./paths.js";
import { languageOf, isTest, nameAt, nameIn, placeOf, textArgs, referenceArgs, definitionArgs, groupHits } from "./search.js";
import { printable, snippet } from "./text.js";

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
// The grammars of the Editor for the files that do not have the name of one (from the files mod).
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const ROW = 24;
// The Editor makes its colours in one step that stops the window: 1 MiB takes 3 to 7 seconds.
// At these sizes real code takes about 110 ms (Go) or 210 ms (JS), one time when the file
// opens. The first file of a language takes 180 or 350 ms. A larger file has no colours.
const COLOURS = { go: 64 * 1024, json: 64 * 1024 }, OTHER_COLOURS = 32 * 1024;

const baseOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const grammarOf = (path) => { const ext = baseOf(path).includes(".") ? path.split(".").pop() : "txt"; return LANG[ext] ?? ext; };
const counted = (count, one, many) => count.toLocaleString("en-US") + " " + (count === 1 ? one : many);

export default class Viewer extends View {
  init(_props, cx) {
    this.sources = new Map();     // key of source.js -> the source. A file tab keeps the key of its version.
    this.source = null;           // the version that the pull request pane asked for last
    this.tabs = [];               // { id, key, path, line, phase: "loading" | "ready" | "message", message, state, plain, asked, waits }
    this.active = null;
    this.places = [];             // { key, path, line }: where Back goes, the last one first
    this.panel = null;            // { kind: "files" | "search" | "results", ... }: the list below the code
    this.note = null;             // { text, error }
    this.typing = false;
    this.serial = 0;
    this.focus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.query = this.box("Part of a file name…", (cx) => this.filter(cx));
    this.words = this.box("Text to find in all files, then Enter…", () => {});
    // A goto that is older than this pane was for another viewer.
    this.went = shared("viewer.goto")?.n ?? null;
    if (checking()) return;
    const given = props();
    if (given?.target) this.take(given, cx);
    cx.spawn(async (cx) => { for (;;) { const command = await nextCommand(); this.act(command, cx); cx.notify(); } });
  }

  box(placeholder, change) {
    const input = InputState.new({ placeholder });
    input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    input.on("change", (_e, cx) => change(cx));
    input.on("submit", (_e, cx) => this.enter(cx));
    return input;
  }

  say(text, cx, error = true) {
    this.note = { text, error };
    cx.notify();
  }

  // ---- Files as tabs ------------------------------------------------------------

  // Shows what the pull request pane asks for. Back then goes to that pane.
  take(given, cx) {
    const key = keyOf(given), known = this.sources.get(key);
    if (known && known.clone === given.clone && !known.message) known.changed = given.changed;
    else this.sources.set(key, createSource(given, { run: exec, readText: readTextFile }));
    this.source = this.sources.get(key);
    this.places = [];
    if (given.path) this.open(key, given.path, given.line ?? 1, cx); else this.openFiles(cx);
  }

  // The version that the person looks at.
  here() { return this.active ? this.sources.get(this.active.key) : this.source; }

  // Opens a file at a line, or selects the tab that it has.
  open(key, path, line, cx) {
    let tab = this.tabs.find((tab) => tab.key === key && tab.path === path);
    if (!tab) this.tabs.push(tab = { id: "f" + this.serial++, key, path, phase: "loading", message: null, state: null, plain: false, asked: null, waits: false });
    this.active = tab;
    this.panel = this.note = null; // A search that still runs is for a panel that is gone.
    tab.line = line;
    this.focus.focus(); // A box of the panel must not keep the keyboard while the file is read.
    this.reach(tab);
    // A file of a folder can change, a file of a commit cannot.
    if (tab.phase === "message" || !tab.asked || (tab.phase === "ready" && this.sources.get(key).oid === null)) this.read(tab, cx);
    cx.notify();
  }

  read(tab, cx) {
    const asked = tab.asked = {};
    if (!tab.state) tab.phase = "loading";
    cx.spawn(async (cx) => {
      const result = await this.sources.get(tab.key).read(tab.path);
      if (tab.asked !== asked || !this.tabs.includes(tab)) return;
      if (result.ok) this.fill(tab, result.text);
      else {
        tab.state?.release();
        Object.assign(tab, { phase: "message", message: result.message, state: null });
      }
      cx.notify();
    });
  }

  fill(tab, text) {
    const grammar = grammarOf(tab.path), plain = text.length > (COLOURS[grammar] ?? OTHER_COLOURS);
    if (tab.state && tab.plain === plain) {
      if (tab.state.value() === text) return;
      tab.state.set_value(text);
    } else {
      const t = theme(), font = settings();
      tab.state?.release();
      tab.plain = plain;
      tab.state = EditorState.new({
        value: text, language: plain ? "txt" : grammar, readonly: true, line_numbers: true, font_family: font.font_family, font_size: font.font_size,
        syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
      });
    }
    tab.phase = "ready";
    tab.waits = true;
    if (this.active === tab && !this.panel) this.reach(tab); // Else the keyboard stays where the person is.
  }

  // Goes to the line of a tab. A file that is not read yet does it at the end of its read.
  reach(tab) {
    if (!tab.state) return;
    tab.waits = false;
    goToLine(tab.state, tab.line);
  }

  select(tab, cx) {
    this.active = tab;
    this.panel = this.note = null;
    if (tab.waits) this.reach(tab);
    cx.notify();
  }

  close_tab(tab, cx) {
    const at = this.tabs.indexOf(tab);
    if (at < 0) return;
    this.tabs.splice(at, 1);
    tab.state?.release();
    if (this.active === tab) {
      this.active = null;
      const next = this.tabs[Math.min(at, this.tabs.length - 1)];
      if (next) this.select(next, cx);
    }
    cx.notify();
  }

  // ---- Back -----------------------------------------------------------------------

  // Goes to a place and keeps the present one for Back.
  go(key, path, line, cx) {
    const tab = this.active;
    if (tab) {
      const from = { key: tab.key, path: tab.path, line: tab.state ? lineOf(tab.state) : tab.line };
      if (from.key !== key || from.path !== path || from.line !== line) this.places.push(from);
    }
    this.open(key, path, line, cx);
  }

  back(cx) {
    const place = this.places.pop();
    if (place) return this.open(place.key, place.path, place.line, cx);
    const tab = focused()?.tab, pane = panes().find((pane) => pane.mod === "pr" && (!tab || pane.tab === tab));
    if (!pane) return this.say("The pull request pane is not open in this tab.", cx);
    run("pane.focus", { pane: pane.pane });
  }

  // ---- Lists ----------------------------------------------------------------------

  // Each action makes a new panel object. An answer is for the panel that asked for it, so an
  // old answer finds another panel (or none) and is dropped.
  show(panel, cx) {
    this.panel = { items: [], picked: -1, busy: false, message: null, local: true, refer: null, total: "", ...panel };
    this.note = null;
    this.scroll.scroll_to_item(0, "top");
    cx.notify();
    return this.panel;
  }

  hide(cx) {
    this.panel = null;
    if (this.active?.waits) this.reach(this.active); else (this.active?.state ?? this.focus).focus();
    cx.notify();
  }

  openFiles(cx) {
    const source = this.here();
    if (!source) return;
    const panel = this.show({ kind: "files", source, entries: indexPaths([], []), busy: true }, cx);
    this.query.set_value("");
    this.query.focus();
    cx.spawn(async (cx) => {
      const result = await source.list();
      if (this.panel !== panel) return;
      panel.busy = false;
      if (result.ok) panel.entries = indexPaths(result.paths, source.changed ?? []);
      panel.local = !result.ok || result.all;
      panel.message = result.ok ? (result.cut ? "The list stops at " + MAX_PATHS.toLocaleString("en-US") + " files." : result.all ? null : "Only the changed files: the list of all files needs a local clone of " + source.repo + ".") : result.message;
      this.filter(cx);
    });
  }

  filter(cx) {
    const panel = this.panel;
    if (panel?.kind !== "files") return;
    const { rows, total } = filterPaths(panel.entries, this.query.value());
    panel.items = rows.map((entry) => ({ kind: "file", path: entry.path, line: 1, changed: entry.changed }));
    panel.picked = panel.items.length ? 0 : -1;
    panel.total = panel.busy ? "" : counted(total, "file", "files") + " of " + panel.entries.all.length.toLocaleString("en-US") + (total > rows.length ? ", the first " + rows.length + " are shown" : "");
    this.scroll.scroll_to_item(0, "top");
    cx.notify();
  }

  openSearch(cx) {
    const source = this.here();
    if (!source) return;
    this.show({ kind: "search", source, asked: null }, cx);
    this.words.focus();
  }

  search(cx) {
    const text = this.words.value();
    if (!text.trim()) return this.say("Write the text to find first.", cx);
    const panel = this.show({ kind: "search", source: this.panel.source, asked: text }, cx);
    this.find(panel, textArgs(text), null, text, placeOf, cx);
  }

  // Runs git grep for a panel and puts the hits in it. what is the marked text, place(hit, what)
  // says where it is in the line. done can take the answer itself.
  find(panel, args, beside, what, place, cx, done = () => false) {
    panel.busy = true;
    cx.spawn(async (cx) => {
      const result = await panel.source.grep(args);
      if (this.panel !== panel) return;
      panel.busy = false;
      if (!result.ok) Object.assign(panel, { message: result.message, local: result.local !== false });
      else if (!done(result.hits, cx)) {
        const { groups, count, more } = groupHits(result, beside);
        panel.items = groups.flatMap(({ path, hits }) => [{ kind: "head", path, test: isTest(path) }, ...hits.map((hit) => ({ kind: "hit", path, line: hit.line, ...snippet(hit.text, place(hit, what), what.length) }))]);
        panel.picked = count ? 1 : -1;
        panel.total = count ? counted(count, "result", "results") + (more ? ". There are more." : "") : "";
        if (!count) panel.message = "No result.";
      }
      cx.notify();
    });
  }

  // The name at the cursor of the shown file, with what its language needs, or null.
  name(cx) {
    const tab = this.active;
    if (!tab?.state) { this.say("Open a file first.", cx); return null; }
    const language = languageOf(tab.path);
    if (!language) { this.say("This works for .go, .ts and .tsx files.", cx); return null; }
    const { text, start, end } = selection(tab.state), name = nameAt(text, start, end);
    if (!name) { this.say("Put the cursor on a name in the code first.", cx); return null; }
    return { name, language, tab };
  }

  definition(cx) {
    const at = this.name(cx);
    if (!at) return;
    const { name, language, tab } = at, source = this.sources.get(tab.key);
    const panel = this.show({ kind: "results", source, title: "Definitions of " + name }, cx);
    this.focus.focus();
    this.find(panel, definitionArgs(name, language), tab.path, name, (hit) => nameIn(hit.text, name), cx, (hits, cx) => {
      if (hits.length > 1) return false;
      if (hits.length) this.go(tab.key, hits[0].path, hits[0].line, cx);
      else {
        panel.message = "No definition of " + name + " found. This search can miss some forms of a definition.";
        panel.refer = at;
      }
      return true;
    });
  }

  references(cx) {
    const at = this.name(cx);
    if (at) this.refer(at, cx);
  }

  refer({ name, language, tab }, cx) {
    const panel = this.show({ kind: "results", source: this.sources.get(tab.key), title: "References to " + name }, cx);
    this.focus.focus();
    this.find(panel, referenceArgs(name, language), tab.path, name, placeOf, cx);
  }

  step(by, cx) {
    const { items, picked } = this.panel;
    let to = picked + by;
    while (items[to]?.kind === "head") to += by;
    if (!items[to]) return;
    this.panel.picked = to;
    this.scroll.scroll_to_item(to, "center");
    cx.notify();
  }

  // Enter: a new text is searched, else the marked row opens.
  enter(cx) {
    const panel = this.panel;
    if (!panel) return;
    if (panel.kind === "search" && panel.asked !== this.words.value()) return this.search(cx);
    this.choose(panel.picked, cx);
  }

  choose(index, cx) {
    const panel = this.panel, item = panel?.items[index];
    if (item && item.kind !== "head") this.go(panel.source.key, item.path, item.line, cx);
  }

  // The person says where the clone is.
  pick(source, cx) {
    cx.spawn(async (cx) => {
      try {
        const folder = await pickFolder({ prompt: "Use this clone" });
        if (!folder) return;
        const [owner, name] = source.repo.split("/"), where = { host: source.host, owner, name, number: source.number };
        const found = await checkClone(where, folder, { run: exec });
        if (!found.ok) return this.say(found.reason, cx);
        setShared("pr.clones", withClone(shared("pr.clones"), where, found.dir));
        const { target, host, repo, number, oid } = source;
        const next = createSource({ target, host, repo, number, oid, clone: found.dir, changed: source.changed }, { run: exec, readText: readTextFile });
        if (this.sources.get(source.key) !== source) return; // The pull request pane gave a newer one.
        this.sources.set(source.key, next);
        if (this.source === source) this.source = next;
        const panel = this.panel;
        if (panel?.source === source && panel.kind === "files") this.openFiles(cx);
        else if (panel?.source === source && panel.kind === "search") this.openSearch(cx);
        else if (panel?.source === source) this.hide(cx);
        this.say("The local clone is " + found.dir + ".", cx, false);
      } catch (error) {
        this.say("The folder was not used: " + String(error?.message ?? error), cx);
      }
    });
  }

  // ---- Commands and keys ------------------------------------------------------------

  act(command, cx) {
    const actions = {
      show: () => {
        const given = shared("viewer.goto");
        if (!given?.target || given.n === this.went) return this.focus.focus();
        this.went = given.n;
        this.take(given, cx);
      },
      focus: () => (this.active?.state ?? this.focus).focus(),
      definition: () => this.definition(cx),
      references: () => this.references(cx),
      search: () => this.openSearch(cx),
      files: () => this.openFiles(cx),
      back: () => this.back(cx),
    };
    actions[command]?.();
  }

  key(event, cx) {
    if (!this.panel) return;
    const actions = { escape: () => this.hide(cx), down: () => this.step(1, cx), up: () => this.step(-1, cx) };
    if (!this.typing) actions.enter = () => this.enter(cx); // A box sends "submit" for Enter.
    if (!actions[event.key]) return;
    actions[event.key]();
    cx.stop_propagation();
  }

  // ---- Drawing ------------------------------------------------------------------------

  button(t, id, label, action, primary = false) {
    return div().id(id).flex_none().h(24).px(9).flex().items_center().rounded(6).border_1().text_size(11.5).cursor_pointer().hover((s) => s.opacity(0.85))
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .on_click((_e, cx) => action(cx)).child(label);
  }

  bar() { return h_flex().flex_none().min_h(34).px(8).py(4).gap(6).items_center(); }

  files(t) {
    return h_flex().id("viewer-tabs").flex_none().h(32).px(6).gap(4).items_center().border_b(1).border_color(t.border).overflow_x_scrollbar()
      .children(this.tabs.map((tab) => h_flex().flex_none().h(24).rounded(5).items_center().text_size(12).when(tab === this.active, (el) => el.bg(t.selected).font_medium())
        .child(div().id("viewer-tab-" + tab.id).h(24).pl(8).pr(4).flex().items_center().cursor_pointer().on_click((_e, cx) => this.select(tab, cx)).child(printable(baseOf(tab.path))))
        .child(div().id("viewer-close-" + tab.id).h(24).px(6).flex().items_center().rounded(5).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.close_tab(tab, cx)).child("×"))));
  }

  // The line is in the text too, because the Editor has no mark for it.
  place(t) {
    const tab = this.active, source = this.here();
    const version = !source ? "" : source.oid === null ? "Local folder" : "PR #" + source.number + " at " + String(source.oid).slice(0, 7);
    return this.bar().border_b(1).border_color(t.border)
      .child(this.button(t, "viewer-back", "← Back", (cx) => this.back(cx)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(tab ? printable(tab.path) + ":" + tab.line : "File viewer"))
      .when(Boolean(source), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(printable(version) + " · read only" + (tab?.state && tab.plain ? " · no colours: large file" : ""))));
  }

  code(t) {
    const tab = this.active, font = settings();
    if (tab?.state) return Editor.new(tab.state).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0);
    return div().flex_1().min_h(0).p(16).text_color(t.dim).child(!tab ? "No file is open. Press Go to file." : tab.phase === "loading" ? "Reading the file…" : printable(tab.message));
  }

  row(item, index, t) {
    const line = h_flex().h(ROW).px(10).gap(8).items_center().text_size(12).whitespace_nowrap().overflow_hidden();
    if (item.kind === "head") return line.text_color(t.muted).child(div().min_w(0).truncate().font_medium().child(printable(item.path)))
      .when(item.test, (el) => el.child(div().flex_none().px(5).rounded(4).bg(t.blocked + "26").text_size(10.5).text_color(t.blocked).child("test")));
    const picked = line.cursor_pointer().when(index === this.panel.picked, (el) => el.bg(t.selected));
    if (item.kind === "file") return picked.child(div().flex_none().child(printable(baseOf(item.path)))).child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(printable(folderOf(item.path))))
      .when(item.changed, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.ansi3).child("changed")));
    return picked.font_family(settings().font_family)
      .child(div().flex_none().w(48).text_right().text_color(t.dim).child(String(item.line)))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().child(div().flex_none().child(item.before)).child(div().flex_none().bg(t.accent + "40").child(item.match)).child(div().flex_none().child(item.after)));
  }

  list(t) {
    const panel = this.panel, input = panel.kind === "files" ? this.query : panel.kind === "search" ? this.words : null;
    return v_flex().flex_1().min_h(0).border_t(1).border_color(t.border).bg(t.chrome)
      .child(this.bar()
        .when(Boolean(input), (el) => el.child(div().flex_1().min_w(0).h(26).px(8).flex().items_center().rounded(6).border_1().border_color(this.typing ? t.accent : t.input).bg(t.background).child(Input.new(input))))
        .when(!input, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().child(panel.title ?? "")))
        .when(panel.kind === "search", (el) => el.child(this.button(t, "viewer-run", "Find", (cx) => this.search(cx), true)))
        .when(panel.busy, (el) => el.child(div().flex_none().text_color(t.dim).frames(SPIN, 90)))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(panel.total))
        .child(this.button(t, "viewer-hide", "Close", (cx) => this.hide(cx))))
      .when(Boolean(panel.message), (el) => el.child(this.bar()
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(printable(panel.message)))
        .when(Boolean(panel.refer), (el) => el.child(this.button(t, "viewer-refer", "Show references", (cx) => this.refer(panel.refer, cx))))
        .when(!panel.local, (el) => el.child(this.button(t, "viewer-pick", "Choose the folder of the clone", (cx) => this.pick(panel.source, cx))))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list("viewer-list", panel.items.length, ROW, (index) => "i" + index, (range) => panel.items.slice(range.start, range.end).map((item, offset) => this.row(item, range.start + offset, t)))
          .track_scroll(this.scroll).on_item_click((key, cx) => this.choose(+key.slice(1), cx)).size_full())
        .child(Scrollbar.vertical("viewer-list").viewport_from_layout().absolute().inset_0()));
  }

  render(_cx) {
    const t = theme(), warning = this.here()?.message;
    return v_flex().id("viewer-root").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.focus).on_key_down((event, cx) => this.key(event, cx))
      .child(this.files(t)).child(this.place(t))
      .when(Boolean(warning), (el) => el.child(div().flex_none().px(10).py(4).text_size(11.5).text_color(t.blocked).child(printable(warning))))
      .child(this.code(t))
      .when(Boolean(this.panel), (el) => el.child(this.list(t)))
      .when(Boolean(this.note), (el) => el.child(div().flex_none().px(10).py(4).text_size(11.5).text_color(this.note.error ? t.ansi1 : t.ansi2).child(printable(this.note.text))))
      .child(this.bar().border_t(1).border_color(t.border)
        .child(this.button(t, "viewer-definition", "Definition F12", (cx) => this.definition(cx)))
        .child(this.button(t, "viewer-references", "References ⇧F12", (cx) => this.references(cx)))
        .child(this.button(t, "viewer-files", "Go to file ⌘P", (cx) => this.openFiles(cx)))
        .child(this.button(t, "viewer-search", "Search ⇧⌘F", (cx) => this.openSearch(cx))));
  }
}
