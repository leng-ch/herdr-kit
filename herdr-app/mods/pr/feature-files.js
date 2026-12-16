// Opens a file of the pull request, or of the folder in a local view, in the viewer mod:
// the key o and the button "Open file" on the selected line of the diff.

import { exec, panes, run, shared, setShared } from "herdr";
import { findClone, withClone } from "./clones.js";

// The line in the new version of the file for a row of the diff. A deleted line has none:
// the nearest line of its hunk that the new file has, or where the hunk is.
export function newLine(rows, row) {
  if (row.new !== undefined) return row.new;
  let first = row.n, last = row.n;
  while (rows[first].kind !== "hunk" && rows[first].kind !== "file") first--; // A file row has no text: line 1.
  while (rows[last + 1] && rows[last + 1].kind !== "hunk" && rows[last + 1].kind !== "file") last++;
  for (let by = 1; row.n + by <= last || row.n - by > first; by++) {
    for (const index of [row.n + by, row.n - by]) if (index > first && index <= last && rows[index].new !== undefined) return rows[index].new;
  }
  return Math.max(1, +(/^@@ -\S+ \+(\d+)/.exec(rows[first].text)?.[1] ?? 1));
}

// { path, line } of the selected line or file, or null.
export function target(view) {
  if (!view.pr || view.sel?.kind !== "lines") return null;
  const row = view.layout.items[view.layout.at.get(view.sel.b)];
  return row ? { path: view.diff.files[row.file].path, line: newLine(view.diff.rows, row) } : null;
}

const say = (view, text, cx) => { view.note = { text, error: true }; cx.notify(); };

// The folders of the terminals on this computer, those of the tab of the view first.
function folders(view) {
  const local = panes().filter((pane) => pane.terminal && !pane.terminal.includes("/") && pane.cwd);
  return [...local.filter((pane) => pane.tab === view.tab), ...local.filter((pane) => pane.tab !== view.tab)].map((pane) => pane.cwd);
}

function show(view, props) {
  const open = panes().find((pane) => pane.mod === "viewer" && pane.tab === view.tab);
  if (open) {
    setShared("viewer.goto", { ...props, n: Date.now() });
    run("viewer.show");
    run("pane.focus", { pane: open.pane });
    return;
  }
  // The person can be in another pane by now: the viewer goes beside this one.
  const mine = panes().find((pane) => pane.mod === "pr" && pane.tab === view.tab);
  run("pane.split", { direction: "right", ...(mine ? { pane: mine.pane } : {}), mod: "viewer", props });
}

export function openFile(view, { path, line }, cx) {
  if (!view.pr) return;
  if (view.machine) return say(view, "The file viewer works on this computer only. This terminal is on " + view.machine + ".", cx);
  if (view.diff.files.some((file) => file.path === path && file.status === "D")) return say(view, path + " does not exist in this version: the change deletes it.", cx);
  const changed = view.diff.files.filter((file) => file.status !== "D").map((file) => file.path);
  const pr = view.pr, state = (view.ext.files ??= { asked: 0 }), asked = ++state.asked;
  if (pr.local) return show(view, { target: "local:" + pr.cwd, clone: pr.cwd, oid: null, path, line, changed });
  const where = view.where;
  cx.spawn(async (cx) => {
    try {
      const known = shared("pr.clones");
      const clone = await findClone(where, { run: exec, folders: folders(view), known });
      if (asked !== state.asked) return; // The person asked for another file while git worked.
      if (clone) {
        const next = withClone(shared("pr.clones"), where, clone);
        if (JSON.stringify(next) !== JSON.stringify(known)) setShared("pr.clones", next);
      }
      const { host, owner, name, number } = where;
      show(view, { target: (host + "/" + owner + "/" + name).toLowerCase() + "#" + number, host, repo: owner + "/" + name, number, oid: pr.headOid, clone, path, line, changed });
    } catch (error) {
      say(view, "The file did not open: " + String(error?.message ?? error), cx);
    }
  });
}

function openSelected(view, cx) {
  const at = target(view);
  if (!at) return say(view, "Select a line or a file of the diff first.", cx);
  openFile(view, at, cx);
}

export default {
  id: "files",
  commands: { open_file: openSelected },
  keys: { o: "open_file" },
  when: (view) => Boolean(view.pr),
  headerActions: (view, t) => (view.view === "files" && target(view) ? [view.button(t, "pr-open-file", "Open file", (cx) => openSelected(view, cx))] : []),
};
