// Run: node ~/.config/herdr-app/mods/spaces-id/sessions.test.mjs
// Checks the grouping against fixed cases, against the live window
// (`herdr-app ls`) and `hc ls`, and measures its cost on a large window.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { sessionsBySpace, sessionName, address } from "./sessions.js";

const ids = (map, space) => map.get(space).map((s) => s.terminal);

// 1. Fixed cases.
{
  const spaces = [
    { id: "a", tabs: [{ id: "a1", name: "one" }, { id: "a2", name: "two", named: true }] },
    { id: "b", tabs: [{ id: "b1", name: "1" }] },
    { id: "empty", tabs: [] },
  ];
  const panes = [
    { pane: "p4", terminal: "t4", tab: "b1" },
    { pane: "p3", terminal: "t3", tab: "a2" },
    { pane: "p1", terminal: "t1", tab: "a1" },
    { pane: "pm", terminal: null, mod: "files", tab: "a1" },
    { pane: "p2", terminal: "t2", tab: "a1" },
    { pane: "px", terminal: "t9", tab: "gone" },
  ];
  const got = sessionsBySpace(spaces, panes);
  assert.deepEqual(ids(got, "a"), ["t1", "t2", "t3"], "tab order, then pane order; the mod pane is left out");
  assert.deepEqual(ids(got, "b"), ["t4"]);
  assert.deepEqual(ids(got, "empty"), []);
  assert.equal(got.get("a")[2].tab, "two", "a session carries its tab name");
  assert.equal(got.get("b")[0].tab, "tab 1", "a tab nobody named shows its position");
  assert.equal([...got.values()].flat().some((s) => s.terminal === "t9"), false, "a pane of an unknown tab belongs to no space");
  assert.equal(address("t1c"), "hc-t1c");
  console.log("ok  fixed cases");
}

// 1b. The name a session row shows.
{
  const claude = { name: "Claude Code", key: "claude", agent: true };
  const named = sessionsBySpace([{ id: "a", tabs: [{ id: "a1", name: "1" }] }],
    [{ pane: "p1", terminal: "t1", tab: "a1", name: null }, { pane: "p2", terminal: "t2", tab: "a1", name: "my pane" }],
    new Map([["t1", "builder-a"], ["t2", "hc-name"]])).get("a");
  assert.equal(named[0].name, "builder-a", "the hc terminal name fills in when the pane has none");
  assert.equal(named[1].name, "my pane", "a pane name wins over the hc terminal name");
  assert.equal(sessionName({ name: "builder-a", title: "✳ Next steps", program: claude }), "builder-a");
  assert.equal(sessionName({ name: null, title: "✳ Next steps", program: claude }), "Next steps", "the status glyph goes");
  assert.equal(sessionName({ name: null, title: "⠋ [web] login", program: claude }), "[web] login");
  assert.equal(sessionName({ name: null, title: "✳ Claude Code", program: claude }), "Claude Code");
  assert.equal(sessionName({ name: null, title: "~/Downloads/aikan", program: claude }), "Claude Code", "a folder path is not a title");
  assert.equal(sessionName({ name: null, title: "me@mac: ~", program: { name: "zsh", shell: true } }), "zsh");
  assert.equal(sessionName({ name: null, title: "", program: null }), "shell");
  console.log("ok  session names");
}

// 2. The live window: every terminal appears once, under the space that holds it.
{
  const ls = JSON.parse(execFileSync("herdr-app", ["ls"], { encoding: "utf8" }));
  const spaces = ls.spaces.map((s) => ({ id: s.id, tabs: s.tabs.map((t) => ({ id: t.id, name: t.name })) }));
  const panes = ls.spaces.flatMap((s) => s.tabs.flatMap((t) => t.terminals.map((x) => ({ pane: x.pane, terminal: x.terminal, tab: t.id }))));
  const got = sessionsBySpace(spaces, panes);
  const shown = [...got.values()].flat().map((s) => s.terminal);
  assert.equal(new Set(shown).size, shown.length, "no terminal is listed twice");
  assert.equal(shown.length, panes.length, "no terminal is lost");
  for (const s of ls.spaces) {
    assert.deepEqual(ids(got, s.id), s.tabs.flatMap((t) => t.terminals.map((x) => x.terminal)), `space ${s.name}`);
  }
  // hc is a second, independent source: each ID must be a live terminal whose label names that space.
  const hc = JSON.parse(execFileSync("hc", ["ls"], { encoding: "utf8" })).terminals;
  for (const s of ls.spaces) {
    for (const id of ids(got, s.id)) {
      const term = hc.find((x) => x.address === id);
      assert.ok(term, `${id} is live in hc`);
      assert.ok((term.where ?? "").startsWith(`${s.name} / `), `${id} is in ${s.name} according to hc (${term.where})`);
    }
  }
  console.log(`ok  live window: ${ls.spaces.length} spaces, ${shown.length} terminals, all agree with hc ls`);
}

// 3. Cost: the mod calls this once per redraw of the sidebar.
{
  const spaces = Array.from({ length: 200 }, (_, i) => ({ id: `s${i}`, tabs: Array.from({ length: 3 }, (_, j) => ({ id: `s${i}t${j}`, name: `${j}` })) }));
  const panes = spaces.flatMap((s) => s.tabs.flatMap((t, j) => [0, 1].map((k) => ({ pane: `${t.id}p${k}`, terminal: `${t.id}x${k}`, tab: t.id }))));
  for (let i = 0; i < 200; i++) sessionsBySpace(spaces, panes);
  const runs = 2000, start = performance.now();
  for (let i = 0; i < runs; i++) sessionsBySpace(spaces, panes);
  const ms = (performance.now() - start) / runs;
  console.log(`ok  cost: ${ms.toFixed(3)} ms per call for ${spaces.length} spaces and ${panes.length} terminals`);
  assert.ok(ms < 2, "stays far below one 16 ms frame");
}
