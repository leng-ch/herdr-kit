// The menu of a file in the pull request pane (mods/pr): a right click on a file opens it
// as a popup with props { path, cwd, on }. path is the file as the pull request names it,
// cwd is the folder of the terminal of the tab (null without one), on is its machine.

import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { props, closeOverlay, theme, exec, notify } from "herdr";

// The absolute path of the file in the repository of cwd: { text, problem }. problem says
// why the text is not the path of a file that is there.
export async function absolutePath(run, { path, cwd, on }) {
  const sh = async (command, args, options) => { try { return await run(command, args, options); } catch { return { code: -1, stdout: "" }; } };
  const top = cwd ? await sh("git", ["rev-parse", "--show-toplevel"], { cwd, on }) : null;
  const root = top?.code === 0 ? top.stdout.trim().split("\n")[0].replace(/\/+$/, "") : "";
  if (!root) return { text: path, problem: cwd ? "The folder of the terminal is not a git repository: this is the path in the repository." : "This tab has no terminal: this is the path in the repository." };
  const text = root + "/" + path;
  return { text, problem: (await sh("test", ["-e", text], { on })).code === 0 ? null : "This file is not in the folder of the terminal." };
}

const ITEMS = [["absolute", "Copy the absolute path"], ["relative", "Copy the path in the repository"]];

export default class FileMenu extends View {
  init() {
    this.busy = false;
  }

  async copy(kind, cx) {
    if (this.busy) return;
    this.busy = true;
    const given = props() ?? {};
    const found = kind === "absolute" ? await absolutePath(exec, given) : { text: String(given.path ?? ""), problem: null };
    cx.write_to_clipboard(found.text);
    notify({ title: "Copied the path", body: found.problem ? found.text + "\n" + found.problem : found.text, level: found.problem ? "warning" : "info", timeout: found.problem ? 6000 : 3000 });
    closeOverlay(given.overlay);
  }

  render() {
    const t = theme(), path = String(props()?.path ?? "");
    return v_flex().size_full().p(4).gap(1).text_size(12.5).text_color(t.foreground)
      .child(div().flex_none().h(22).px(8).flex().items_center().text_size(11).text_color(t.dim).child(div().min_w(0).truncate().child(path)))
      .children(ITEMS.map(([kind, label]) => div().id("pr-menu-" + kind).flex_none().h(28).px(8).flex().items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.spawn((cx) => this.copy(kind, cx)); })
        .child(label)));
  }
}
