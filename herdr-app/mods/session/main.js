// The Session panel: what the agent of the focused pane made. One session at a time: the
// files that it wrote, its background tasks, and the state of its folder. It is a child of
// the panel stack of the layout ({ "id": "session", "content": { "mod": "session" } }).
// The key command pane-id.session shows and hides it.
//
// The files and the tasks come from the transcript of the session (scan.py). The hook of
// mods/briefing says which transcript a terminal has: briefs/<terminal>.json.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { panes, focused, terminals, exec, readTextFile, appHome, home, theme, settings, window, layout, run, checking } from "herdr";

const TICK_MS = 4000;       // How often a shown panel looks for news.
const GIT_MS = 15000;       // How often it counts the changed files of the folder.
const MAX_ROWS = 200;       // Rows of one list on screen.
const FIRST = 5;            // Files of a category before "See more".
const MAX_TEXT = 400000;    // Bytes of a file or an output that the viewer shows.
const TASK = { running: ["running", "working"], completed: ["done", "ansi2"], failed: ["failed", "ansi1"], killed: ["stopped", "ansi1"], unknown: ["no end reported", "dim"] };

const find = (node, id) => (!node ? null : node.id === id ? node : (node.children ?? []).reduce((hit, child) => hit ?? find(child, id), null));
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);
const short = (path) => { const h = home(); return path === h ? "~" : path.startsWith(h + "/") ? "~" + path.slice(h.length) : path; };
const folderOf = (path) => short(path.slice(0, Math.max(1, path.lastIndexOf("/"))));
const sh = async (command, args, options) => { try { return await exec(command, args, options); } catch (error) { return { code: -1, stdout: "", stderr: String(error?.message ?? error) }; } };

// The terminal whose session the panel shows: the terminal of the focused pane. With the
// focus on a pane that has none (the pull request pane), the agent of the same tab.
export function sessionTerminal(now, all) {
  if (!now) return null;
  if (now.terminal) return now.terminal;
  const here = all.filter((pane) => pane.tab === now.tab && pane.terminal);
  return (here.find((pane) => pane.status) ?? here[0])?.terminal ?? null;
}

// The categories of the files, in the order of the panel. A file goes to the first one
// whose rule it meets. A file in a git repository is code; the others are what the
// session made for people, sorted by their name.
const CATEGORIES = [
  ["handoffs", "Handoffs", (file, name) => !file.repo && name.startsWith("handoff")],
  ["briefs", "Briefs", (file, name) => !file.repo && name.startsWith("brief")],
  ["plans", "Plans and specs", (file, name) => !file.repo && /plan|spec|design/.test(name)],
  ["pr", "Pull request texts", (file, name) => !file.repo && /^(pr-|commit)/.test(name)],
  ["pages", "Pages", (file, name) => !file.repo && /\.html?$/.test(name)],
  ["memory", "Memory", (file) => !file.repo && file.path.startsWith(home() + "/.claude/")],
  ["other", "Other files", (file) => !file.repo],
  ["code", "Code", () => true],
];

// [{ id, title, files }] for the categories that have files. The order of files stays:
// scan.py gives the one that changed last first.
export function categorize(files) {
  const groups = CATEGORIES.map(([id, title]) => ({ id, title, files: [] }));
  for (const file of files) {
    const name = baseName(file.path).toLowerCase();
    groups[CATEGORIES.findIndex(([, , rule]) => rule(file, name))].files.push(file);
  }
  return groups.filter((group) => group.files.length);
}

// "5m", "2h", "3d": how long ago, from seconds since 1970.
export function age(seconds, now = Date.now() / 1000) {
  const past = Math.max(0, now - seconds);
  return past < 60 ? "now" : past < 3600 ? Math.floor(past / 60) + "m" : past < 86400 ? Math.floor(past / 3600) + "h" : Math.floor(past / 86400) + "d";
}

export default class Session extends View {
  init(_props, cx) {
    this.terminal = null;     // the terminal that the panel shows
    this.brief = null;        // { session, transcript, cwd, branch, pr } of that terminal
    this.state = "none";      // "none" | "loading" | "ready" | "no-session" | "remote" | "error"
    this.error = "";
    this.found = null;        // { size, files, tasks } from scan.py
    this.changes = null;      // the number of changed files of the folder, null when not known
    this.changesAt = 0;
    this.viewing = null;      // { title, path }: the file in the viewer
    this.code = null;
    this.viewError = "";
    this.note = null;         // { text, error }
    this.open = new Set();    // the categories that show all their files
    this.serial = 0;
    this.loading = null;      // the serial of the load that runs
    if (checking()) return;
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
  }

  // The panel is on screen: its stack shows it. In a layout with no such stack, it is.
  shown() {
    const root = layout(), body = find(root, "panel-body");
    if (!body?.children?.some((child) => child.id === "session")) return true;
    return !find(root, "panel")?.hidden && body.active === "session";
  }

  tick(cx) {
    const win = window();
    if (!this.shown() || win?.visible === false || win?.active === false) return;
    cx.spawn((cx) => this.load(cx));
  }

  // Another terminal has the focus: nothing of the last session stays on screen.
  follow(terminal, cx) {
    this.terminal = terminal;
    this.serial++;
    this.brief = this.found = this.changes = this.viewing = this.note = null;
    this.open = new Set();
    this.code?.release(); this.code = null;
    this.changesAt = 0;
    this.state = terminal ? "loading" : "none";
    if (terminal) cx.spawn((cx) => this.load(cx));
  }

  async load(cx) {
    const terminal = this.terminal, serial = this.serial;
    // One load at a time for one terminal. A load for the terminal that had the focus
    // before does not hold back the load for this one.
    if (!terminal || this.loading === serial) return;
    const current = () => this.serial === serial;
    this.loading = serial;
    try {
      if (terminal.includes("/")) { this.state = "remote"; return; } // Each machine keeps its own transcripts.
      let brief = null;
      try { brief = JSON.parse(await readTextFile(appHome() + "/briefs/" + terminal + ".json") ?? "null"); } catch {}
      if (!current()) return;
      if (!brief?.transcript) { this.brief = null; this.found = null; this.state = "no-session"; return; }
      const same = this.brief?.transcript === brief.transcript && this.found;
      this.brief = brief;
      const out = await sh("python3", [appHome() + "/mods/session/scan.py", brief.transcript, ...(same ? [String(this.found.size)] : [])]);
      if (!current()) return;
      let found = null;
      try { found = JSON.parse(out.stdout); } catch {}
      if (!found || found.error) { this.state = "error"; this.error = found?.error ?? (out.stderr || "The transcript scan gave no answer.").trim().split("\n")[0]; return; }
      if (!found.same) this.found = found;
      this.state = "ready";
      const folder = this.folder();
      if (folder && Date.now() - this.changesAt >= GIT_MS) {
        this.changesAt = Date.now();
        const status = await sh("git", ["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=normal"], { cwd: folder });
        if (!current()) return;
        this.changes = status.code === 0 ? status.stdout.split("\n").filter(Boolean).length : null;
      }
    } finally {
      if (this.loading === serial) this.loading = null;
      cx.notify();
    }
  }

  pane() { return panes().find((pane) => pane.terminal === this.terminal) ?? null; }
  // Where the agent is now, else where it was at its last turn.
  folder() { return this.pane()?.cwd ?? this.brief?.cwd ?? null; }

  copy(text, cx) {
    cx.write_to_clipboard(text);
    this.note = { text: "Copied " + text };
    cx.notify();
  }

  // Shows the start of a file, or the end of an output, in the viewer.
  view(title, path, end, cx) {
    const serial = this.serial;
    this.code?.release(); this.code = null;
    this.viewing = { title, path };
    this.viewError = "";
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const out = await sh(end ? "tail" : "head", ["-c", String(MAX_TEXT), path]);
      if (this.serial !== serial || this.viewing?.path !== path) return;
      if (out.code !== 0) this.viewError = "This file is not there now.";
      else if (out.stdout.includes("\0")) this.viewError = "This is not a text file.";
      else {
        const t = theme(), name = baseName(path), ext = name.includes(".") ? name.split(".").pop() : "txt";
        const cut = out.stdout.length >= MAX_TEXT ? (end ? "… (the end of a long output)\n" : "") : "";
        this.code = EditorState.new({ language: end ? "txt" : ext, readonly: true, value: cut + out.stdout + (out.stdout.length >= MAX_TEXT && !end ? "\n… (the start of a long file)" : ""),
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      }
      cx.notify();
    });
  }

  back(cx) {
    this.code?.release(); this.code = null;
    this.viewing = null;
    cx.notify();
  }

  // ---- What it draws ------------------------------------------------------------

  chip(t, id, label, act) {
    return div().id(id).flex_none().h(20).px(6).flex().items_center().rounded(5).border_1().border_color(t.border).bg(t.raised).text_size(11).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); act(cx); }).child(label);
  }

  heading(t, text, count) {
    return h_flex().flex_none().h(26).px(8).gap(6).items_center().text_size(11).font_semibold().text_color(t.muted)
      .child(text.toUpperCase()).when(count !== undefined, (el) => el.child(div().font_medium().text_color(t.dim).child(String(count))));
  }

  fact(t, id, label, value, copyable) {
    return h_flex().id(id).flex_none().h(24).px(8).gap(8).items_center().text_size(12)
      .child(div().flex_none().w(64).text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).truncate().child(value))
      .when(Boolean(copyable), (el) => el.child(this.chip(t, id + "-copy", "Copy", (cx) => this.copy(copyable, cx))));
  }

  fileRow(t, id, file) {
    return h_flex().id(id).flex_none().h(40).px(8).gap(8).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.view(baseName(file.path), file.path, false, cx))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.copy(file.path, cx); })
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(12.5).text_color(file.exists ? t.foreground : t.dim).child(baseName(file.path) + (file.exists ? "" : " (deleted)")))
        .child(div().truncate().text_size(11).text_color(t.dim).child(folderOf(file.path))))
      .child(div().flex_none().text_size(11).text_color(t.dim).child((file.count > 1 ? file.count + " edits · " : "") + age(file.modified)))
      .child(this.chip(t, id + "-copy", "Copy path", (cx) => this.copy(file.path, cx)));
  }

  // One category: its heading, its newest files, and a row that shows the others.
  category(t, group, more) {
    const all = this.open.has(group.id), shown = group.files.slice(0, all ? MAX_ROWS : FIRST), rest = group.files.length - FIRST;
    const toggle = () => div().id("ses-more-" + group.id).flex_none().h(24).px(8).flex().items_center().rounded(7).text_size(11.5).text_color(t.accent).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { if (all) this.open.delete(group.id); else this.open.add(group.id); cx.notify(); })
      .child(all ? "See less" : "See more (" + rest + ")");
    return [this.heading(t, group.title, group.files.length), ...shown.map((file, index) => this.fileRow(t, "ses-" + group.id + "-" + index, file)), ...(all ? more(group.files) : []), ...(rest > 0 ? [toggle()] : [])];
  }

  taskRow(t, id, task) {
    const [word, color] = TASK[task.status] ?? [task.status, "dim"];
    return h_flex().id(id).flex_none().h(32).px(8).gap(8).items_center().rounded(7).text_size(12.5)
      .when(Boolean(task.output), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.view(task.label, task.output, true, cx)))
      .child(div().flex_none().size(7).rounded(4).bg(t[color]))
      .child(div().flex_1().min_w(0).truncate().child(task.label))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(word));
  }

  helperRow(t, id, helper) {
    return h_flex().id(id).flex_none().h(32).px(8).gap(8).items_center().rounded(7).text_size(12.5).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click(() => run("agent.focus", { terminal: helper.address }))
      .child(div().flex_none().size(7).rounded(4).bg(helper.status === "working" ? t.working : helper.status === "blocked" ? t.blocked : t.dim))
      .child(div().flex_1().min_w(0).truncate().child(helper.name || helper.title || helper.address))
      .child(div().flex_none().text_size(11).text_color(t.dim).child("agent " + helper.address + (helper.status ? " · " + helper.status : "")));
  }

  lists(t) {
    const brief = this.brief, pane = this.pane(), folder = this.folder();
    const groups = categorize(this.found?.files ?? []);
    const helpers = terminals().filter((other) => other.parent === this.terminal && other.state !== "finished");
    const tasks = this.found?.tasks ?? [];
    const more = (list) => (list.length > MAX_ROWS ? [div().px(8).py(4).text_size(11).text_color(t.dim).child("The " + MAX_ROWS + " newest of " + list.length + ".")] : []);
    const empty = (text) => div().flex_none().px(8).py(4).text_size(12).text_color(t.dim).child(text);
    const branch = pane?.branch ?? brief?.branch;
    return v_flex().id("session-lists").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(1)
      .child(this.heading(t, "Environment"))
      .when(Boolean(folder), (el) => el.child(this.fact(t, "ses-folder", "Folder", short(folder), folder)))
      .when(Boolean(branch), (el) => el.child(this.fact(t, "ses-branch", "Branch", branch, branch)))
      .when(Boolean(brief?.pr), (el) => el.child(this.fact(t, "ses-pr", "Pull req.", "#" + brief.pr)))
      .children(groups.flatMap((group) => this.category(t, group, more)))
      .when(!groups.length, (el) => el.child(this.heading(t, "Files", 0)).child(empty("The agent wrote no file with a file tool yet.")))
      .child(this.heading(t, "Changes"))
      .child(h_flex().flex_none().h(28).px(8).gap(8).items_center().text_size(12)
        .child(div().flex_1().min_w(0).truncate().text_color(this.changes ? t.foreground : t.dim)
          .child(this.changes === null ? "Not a git repository, or not read yet." : this.changes === 0 ? "No uncommitted change in the folder." : this.changes + (this.changes === 1 ? " uncommitted file" : " uncommitted files") + " in the folder."))
        .when(Boolean(find(layout(), "changes")), (el) => el.child(this.chip(t, "ses-changes", "Open Changes", () => run("layout.select", { stack: "panel-body", child: "changes" })))))
      .child(this.heading(t, "Background tasks", helpers.length + tasks.length))
      .children(helpers.map((helper, index) => this.helperRow(t, "ses-h-" + index, helper)))
      .children(tasks.slice(0, MAX_ROWS).map((task, index) => this.taskRow(t, "ses-t-" + index, task)))
      .when(!helpers.length && !tasks.length, (el) => el.child(empty("No background command or helper agent.")));
  }

  message(t, what, hint) {
    return v_flex().flex_1().min_h(0).p(20).gap(6).items_center().justify_center().text_size(12.5)
      .child(div().font_semibold().child(what))
      .when(Boolean(hint), (el) => el.child(div().max_w(300).text_color(t.muted).child(hint)));
  }

  render(cx) {
    const target = sessionTerminal(focused(), panes());
    // A pane of a tab with no terminal (a board) keeps the last session on screen.
    if (target && target !== this.terminal && this.shown()) this.follow(target, cx);
    const t = theme(), font = settings(), viewing = this.viewing;
    const body = viewing
      ? (this.code ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0) : div().p(12).text_size(12).text_color(t.dim).child(this.viewError || "Reading…"))
      : this.state === "ready" ? this.lists(t)
      : this.state === "loading" ? this.message(t, "Reading the session…", "")
      : this.state === "no-session" ? this.message(t, "No Claude Code session is known for " + this.terminal + ".", "The Briefing hook records the session when the agent ends a turn. A shell, or an agent of another kind, has none.")
      : this.state === "remote" ? this.message(t, "This terminal is on another machine.", "The panel reads the transcripts of this machine only.")
      : this.state === "error" ? this.message(t, "The session could not be read.", this.error)
      : this.message(t, "No terminal has the focus.", "");
    return v_flex().id("session").size_full().min_h(0).overflow_hidden().rounded(10).bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(viewing), (el) => el.child(div().id("session-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => this.back(cx)).child("←")))
        .child(div().flex_none().font_semibold().child(viewing ? viewing.title : "Session"))
        .when(Boolean(viewing), (el) => el.child(div().flex_1()).child(this.chip(t, "session-view-copy", "Copy path", (cx) => this.copy(viewing.path, cx))))
        .when(!viewing, (el) => el.child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(this.terminal ?? ""))))
      .child(body)
      .when(Boolean(this.note), (el) => el.child(div().flex_none().px(10).py(4).border_t(1).border_color(t.border).text_size(11.5).truncate().text_color(this.note.error ? t.ansi1 : t.ansi2).child(this.note.text)));
  }
}
