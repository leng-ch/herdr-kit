// Run: node main.test.mjs
// Drives the view (main.js) with a stand-in for Herdr (harness.mjs) and a git that answers from this file.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const harness = new URL("./harness.mjs", import.meta.url).href;
registerHooks({ resolve: (specifier, context, next) => (["gpui-kit", "gpui-base", "herdr"].includes(specifier) ? { url: harness, shortCircuit: true } : next(specifier, context)) });
const { world, reset, mount, settle } = await import("./harness.mjs");
const { default: Viewer } = await import("./main.js");

const A = "a".repeat(40), B = "b".repeat(40);
const FILES = {
  "pay/service.go": "package pay\n\ntype Service struct {\n\tsender Sender\n}\n\nfunc (s *Service) Retry() error {\n\treturn s.sender.Send()\n}\n",
  "pay/sender.go": "package pay\n\ntype Sender interface {\n\tSend() error\n}\n\nfunc (b *Bank) Send() error { return nil }\n",
  "pay/sender_test.go": "package pay\n",
  "web/a b.ts": "const x = 1;\n",
  "notes.md": "# Notes\n",
};
const out = (stdout) => ({ code: 0, stdout, stderr: "" });
const hit = (path, line, column, text) => A + ":" + [path, line, column, text].join("\0") + "\n";
const GREP = {
  "Sender": hit("pay/sender.go", 3, 1, "type Sender interface {"),
  "Send": hit("notify/mail.go", 9, 1, "func (m *Mail) Send() error {") + hit("pay/sender.go", 4, 1, "\tSend() error") + hit("pay/sender.go", 7, 1, "func (b *Bank) Send() error { return nil }"),
  "ref:Send": hit("pay/sender.go", 4, 2, "\tSend() error") + hit("pay/sender_test.go", 1, 1, "Send()"),
  "ref:Sender": hit("pay/service.go", 4, 9, "\tsender Sender"),
};

// A git for one test. hold(word) keeps back the next call with that word until its release.
function git(state = {}) {
  const s = { size: {}, missing: false, held: [], grep: GREP, ...state };
  s.hold = (word) => { const held = { word }; held.wait = new Promise((resolve) => { held.release = resolve; }); s.held.push(held); return held; };
  const answer = (command, args) => {
    const text = args.join(" ");
    if (command === "gh") return s.gh ? s.gh(args) : out("HTTP/2.0 200 OK\nContent-Type: application/vnd.github.raw; charset=utf-8\r\n\r\nfrom GitHub\n");
    if (command === "sh") {
      const pattern = args[args.indexOf("-e") + 1];
      const name = args.includes("-E") ? /\(b \*Bank\)/.test(pattern) ? "" : /type (\w+)\[/.exec(pattern)?.[1] : args.includes("-w") ? "ref:" + pattern : pattern;
      return out((s.grep[name] ?? "").replaceAll(A + ":", (args.find((arg) => /^[ab]{40}$/.test(arg)) ?? "") + ":"));
    }
    if (text.includes("rev-parse")) return out("/clone\n");
    if (text.includes("remote -v")) return out("origin\thttps://github.com/acme/pay.git (fetch)\n");
    if (text.includes("cat-file")) return { code: s.missing ? 1 : 0, stdout: "", stderr: "" };
    if (text.includes("--name-only") || text.includes("ls-files")) return out((s.list ?? Object.keys(FILES)).join("\0") + "\0");
    const path = args.at(-1).replace(/^[ab]{40}:/, "");
    if (text.includes("ls-tree")) return out(path in FILES ? "100644 blob abc " + (s.size[path] ?? FILES[path].length) + "\t" + path + "\0" : "");
    if (text.includes(" show ")) return out(args.at(-1).startsWith(B) ? "// version B\n" + FILES[path] : FILES[path]);
    return out("");
  };
  world.run = async (command, args) => {
    const held = s.held.findIndex((held) => args.join(" ").includes(held.word));
    if (held >= 0) await s.held.splice(held, 1)[0].wait;
    return answer(command, args);
  };
  return s;
}
const PROPS = { target: "github.com/acme/pay#7", host: "github.com", repo: "acme/pay", number: 7, oid: A, clone: "/clone", path: "pay/service.go", line: 8, changed: ["pay/service.go", "web/a b.ts"] };
const PANES = [{ pane: "far", mod: "pr", tab: "other" }, { pane: "p1", mod: "pr", tab: "tab" }, { pane: "v1", mod: "viewer", tab: "tab" }];
async function open(props = {}, state = {}, extra = {}) {
  reset({ panes: PANES, props: { ...PROPS, ...props }, ...extra });
  const repo = git(state), ui = mount(Viewer);
  await settle();
  return { ui, repo, view: ui.view };
}
const line = (view) => view.active.state.value().slice(0, view.active.state.selected_range().start).split("\n").length;
const names = (view) => view.tabs.map((tab) => tab.path);
const tab = (view, path) => view.tabs.find((tab) => tab.path === path).id;
const goTo = async (ui, change) => { world.shared["viewer.goto"] = { ...PROPS, ...change, n: (world.shared["viewer.goto"]?.n ?? 0) + 1 }; await ui.command("show"); };

{ // The file opens at the line, read only, with its grammar, and the header has path:line.
  const { ui, view } = await open();
  const text = ui.draw();
  for (const part of ["pay/service.go:8", "PR #7 at aaaaaaa · read only", "<code>go", "service.go"]) assert.ok(text.includes(part), part);
  assert.equal(line(view), 8);
  assert.equal(world.focusedOn, view.active.state);
  assert.deepEqual([view.active.state.options.readonly, view.active.state.options.line_numbers], [true, true]);
  // Every action has a button.
  for (const id of ["viewer-back", "viewer-definition", "viewer-references", "viewer-files", "viewer-search"]) assert.ok(ui.has(id), id);
}
{ // Tabs: another file, the same file again, a switch, a close.
  const { ui, view } = await open();
  await goTo(ui, { path: "web/a b.ts", line: 1 });
  assert.deepEqual(names(view), ["pay/service.go", "web/a b.ts"]);
  assert.equal(view.active.state.options.language, "js");
  await goTo(ui, { path: "pay/service.go", line: 3 });
  assert.deepEqual([names(view).length, view.active.path, line(view)], [2, "pay/service.go", 3], "the same file selects its tab and goes to the new line");
  assert.ok((await ui.click("viewer-tab-" + tab(view, "web/a b.ts"))).includes("web/a b.ts:1"));
  await ui.click("viewer-close-" + tab(view, "web/a b.ts"));
  assert.deepEqual([names(view), view.active.path, world.released], [["pay/service.go"], "pay/service.go", 1]);
  assert.ok((await ui.click("viewer-close-" + tab(view, "pay/service.go"))).includes("No file is open."));
  for (const id of ["viewer-definition", "viewer-references"]) assert.ok((await ui.click(id)).includes("Open a file first."));
}
{ // A goto with a new commit: a new tab, and the old tab keeps its commit. Then another pull request.
  const { ui, view } = await open();
  await goTo(ui, { oid: B, line: 2 });
  assert.deepEqual([names(view), view.active.state.value().startsWith("// version B")], [["pay/service.go", "pay/service.go"], true]);
  assert.ok(ui.draw().includes("PR #7 at bbbbbbb"));
  await ui.click("viewer-tab-" + view.tabs[0].id);
  assert.ok(ui.draw().includes("PR #7 at aaaaaaa"));
  assert.equal(view.active.state.value().startsWith("// version B"), false);
  world.calls = [];
  await ui.click("viewer-files"); await ui.item(0);
  assert.ok(world.calls.some((call) => call.args.includes(A)) && !world.calls.some((call) => call.args.includes(B)), "a tab of the old commit lists the files of that commit");
  await goTo(ui, { target: "github.com/acme/other#9", repo: "acme/other", number: 9, clone: null, path: "x.go", line: 1 });
  assert.ok(ui.draw().includes("PR #9 at aaaaaaa"));
  assert.equal(view.active.state.value(), "from GitHub\n");
  // "show" with no new goto only takes the keyboard.
  const before = view.tabs.length;
  view.select(view.tabs[0], { notify() {} });
  await ui.command("show");
  assert.deepEqual([view.tabs.length, view.active], [before, view.tabs[0]]);
}
{ // A goto from before this pane is not for it.
  const { ui, view } = await open({}, {}, { shared: { "viewer.goto": { ...PROPS, path: "notes.md", n: 5 } } });
  await ui.command("show");
  assert.deepEqual(names(view), ["pay/service.go"]);
}
{ // Files that cannot be shown.
  const { ui, repo } = await open({ path: "notes.md" }, { size: { "notes.md": 1024 * 1024 + 1 } });
  assert.ok(ui.draw().includes("larger than 1 MiB"));
  assert.equal(world.calls.some((call) => call.args.includes("show")), false);
  repo.size = {};
  await goTo(ui, { path: "notes.md", line: 1 });
  assert.ok(ui.draw().includes("<code>md"), "a second try reads it again");
  await goTo(ui, { path: "gone.go" });
  assert.ok(ui.draw().includes("does not exist in this version"));
}
{ // Definition: one opens at once, Back returns, and the last Back goes to the pull request pane.
  const { ui, view } = await open();
  ui.cursor("Sender\n", 2);
  await ui.click("viewer-definition");
  assert.deepEqual([view.active.path, line(view), view.panel], ["pay/sender.go", 3, null]);
  await ui.click("viewer-back");
  assert.deepEqual([view.active.path, line(view)], ["pay/service.go", 4], "the line of the cursor, not the line of the goto");
  assert.deepEqual(world.runs, []);
  await ui.click("viewer-back");
  assert.deepEqual(world.runs, [["pane.focus", { pane: "p1" }]]);
  world.panes = [];
  assert.ok((await ui.click("viewer-back")).includes("The pull request pane is not open"));
}
{ // Definition: several show a list, the folder of the file first. The keys and Enter select one.
  const { ui, view } = await open();
  ui.cursor("Send()");
  const text = await ui.command("definition");
  assert.ok(text.includes("Definitions of Send") && text.includes("3 results"));
  assert.ok(text.indexOf("pay/sender.go") < text.indexOf("notify/mail.go"));
  assert.equal(view.panel.items[view.panel.picked].line, 4);
  await ui.key("up");
  assert.equal(view.panel.picked, 1, "the header of a file is not a result");
  await ui.key("down"); await ui.key("enter");
  assert.deepEqual([view.active.path, line(view), view.panel], ["pay/sender.go", 7, null]);
  await ui.command("back");
  assert.deepEqual([view.active.path, line(view)], ["pay/service.go", 8]);
  // None, no name, and another language.
  ui.cursor("Retry");
  const none = await ui.command("definition");
  assert.ok(none.includes("No definition of Retry found. This search can miss some forms") && none.includes("Show references"), none);
  ui.cursor("sender");
  assert.ok((await ui.click("viewer-refer")).includes("References to Retry"), "the name of the message, not the name at the cursor now");
  await ui.click("viewer-hide");
  ui.cursor("\n\ntype", 1);
  assert.ok((await ui.command("definition")).includes("Put the cursor on a name"));
  await goTo(ui, { path: "notes.md", line: 1 });
  assert.ok((await ui.command("references")).includes("works for .go, .ts and .tsx"));
}
{ // References have a label for tests. A click opens one, a click on the header of a file does not.
  const { ui, view } = await open();
  ui.cursor("Send()");
  const text = await ui.click("viewer-references");
  assert.ok(text.includes("References to Send") && text.split("\n").filter((part) => part === "test").length === 1);
  await ui.item(2);
  assert.ok(view.panel, "still open");
  await ui.item(3);
  assert.equal(view.active.path, "pay/sender_test.go");
}
{ // Go to file: changed files first, a filter, Enter, Escape.
  const { ui, view } = await open();
  let text = await ui.click("viewer-files");
  assert.ok(text.includes("5 files of 5"));
  assert.equal(world.focusedOn, view.query);
  assert.deepEqual(view.panel.items.slice(0, 2).map((item) => item.path), ["pay/service.go", "web/a b.ts"]);
  text = ui.type(view.query, "send");
  assert.ok(text.includes("2 files of 5"));
  await ui.key("down");
  await ui.submit(view.query);
  assert.deepEqual([view.active.path, view.panel], ["pay/sender_test.go", null]);
  await ui.command("files");
  await ui.key("escape");
  assert.deepEqual([view.panel, world.focusedOn], [null, view.active.state]);
}
{ // A list that is too long for Herdr stops, and the viewer says it.
  const { ui } = await open({}, { list: Array.from({ length: 50001 }, (_x, n) => "f" + n) });
  const text = await ui.click("viewer-files");
  assert.ok(text.includes("50,000 files of 50,000, the first 200 are shown") && text.includes("The list stops at 50,000 files."));
  assert.equal(ui.has("viewer-pick"), false);
}
{ // Search in files: Enter runs it, the next Enter opens the marked result.
  const { ui, view } = await open({}, { grep: { "-x (": hit("web/a b.ts", 1, 7, "const -x ( = 1;") } });
  await ui.click("viewer-search");
  assert.equal(world.focusedOn, view.words);
  assert.ok((await ui.click("viewer-run")).includes("Write the text to find first."));
  ui.type(view.words, "-x (");
  const text = await ui.submit(view.words);
  for (const part of ["1 result", "web/a b.ts", "const \n-x (\n = 1;"]) assert.ok(text.includes(part), part);
  await ui.submit(view.words);
  assert.deepEqual([view.active.path, view.panel], ["web/a b.ts", null]);
  await ui.command("search");
  ui.type(view.words, "nothing");
  assert.ok((await ui.click("viewer-run")).includes("No result."));
  assert.ok(!(await ui.click("viewer-hide")).includes("No result."));
}
{ // No clone: the file comes from GitHub, the lists say what they need, and a folder can be chosen.
  const { ui, view } = await open({ clone: null }, {}, { picks: [null, "/clone/sub", "/clone"] });
  assert.equal(view.active.state.value(), "from GitHub\n");
  const text = await ui.click("viewer-files");
  assert.ok(text.includes("2 files of 2") && text.includes("needs a local clone of acme/pay"));
  await ui.click("viewer-pick");
  assert.ok(ui.has("viewer-pick"), "the person closed the picker");
  assert.equal(world.shared["pr.clones"], undefined);
  assert.ok((await ui.click("viewer-pick")).includes("5 files of 5"));
  assert.deepEqual(world.shared["pr.clones"], { "github.com/acme/pay": "/clone" });
  assert.equal(ui.has("viewer-pick"), false);
  view.active.state.set_value("Send Sender\n");
  ui.cursor("Sender");
  await ui.click("viewer-definition");
  assert.equal(view.active.path, "pay/sender.go", "the open tab uses the clone too");
}
{ // Search and navigation with no clone offer the folder too. A wrong folder says why.
  const { ui, view } = await open({ clone: null, repo: "acme/other" }, {}, { picks: ["/clone"] });
  await ui.click("viewer-search");
  ui.type(view.words, "x");
  assert.ok((await ui.click("viewer-run")).includes("This needs a local clone of acme/other."));
  assert.ok((await ui.click("viewer-pick")).includes("no remote for acme/other"));
  assert.equal(world.shared["pr.clones"], undefined);
  view.active.state.set_value("Send\n");
  ui.cursor("Send");
  assert.ok((await ui.command("definition")).includes("This needs a local clone"));
  assert.ok(ui.has("viewer-pick"));
}
{ // The commit is not in the clone after a fetch: the file comes from GitHub and the viewer says it.
  const { ui, view } = await open({}, { missing: true });
  assert.ok(ui.draw().includes("The pull request has a newer commit. Press Refresh"));
  assert.equal(view.active.state.value(), "from GitHub\n");
}
{ // A folder: no commit, and a file that changed is read again.
  const files = { "/work/a.go": "one\n" };
  const { ui, view } = await open({ target: "local:/work", clone: "/work", oid: null, path: "a.go", line: 1 }, {}, { files });
  assert.ok(ui.draw().includes("Local folder · read only"));
  files["/work/a.go"] = "one\ntwo\nthree\n";
  world.shared["viewer.goto"] = { target: "local:/work", clone: "/work", oid: null, path: "a.go", line: 3, changed: [], n: 1 };
  await ui.command("show");
  assert.deepEqual([view.active.state.value(), line(view), view.tabs.length], ["one\ntwo\nthree\n", 3, 1]);
}
{ // R11: a slow file does not take the place of a newer one, and it is at its line when the person goes to it.
  const { ui, view, repo } = await open();
  const slow = repo.hold("pay/sender.go");
  world.shared["viewer.goto"] = { ...PROPS, path: "pay/sender.go", line: 7, n: 1 };
  await ui.send("show");
  assert.ok(ui.draw().includes("Reading the file…"));
  world.shared["viewer.goto"] = { ...PROPS, path: "web/a b.ts", line: 1, n: 2 };
  await ui.send("show");
  slow.release();
  await settle();
  assert.equal(view.active.path, "web/a b.ts");
  assert.equal(world.focusedOn, view.active.state);
  await ui.click("viewer-tab-" + tab(view, "pay/sender.go"));
  assert.equal(line(view), 7);
}
{ // R11: two reads of one tab, and the old one ends last.
  const files = { "/work/a.go": "one\n" }, given = { target: "local:/work", clone: "/work", oid: null, path: "a.go", line: 1, changed: [] };
  const { ui, view } = await open(given, {}, { files });
  let end;
  files["/work/a.go"] = new Promise((resolve) => { end = resolve; });
  world.shared["viewer.goto"] = { ...given, n: 1 };
  await ui.send("show");
  files["/work/a.go"] = "new\n";
  world.shared["viewer.goto"] = { ...given, n: 2 };
  await ui.send("show");
  end("old\n");
  await settle();
  assert.equal(view.active.state.value(), "new\n");
}
{ // The colours of the Editor are slow: a large file has none, and the header says it.
  const go = (size) => "/".repeat(size), files = { "/work/a.go": go(64 * 1024), "/work/b.go": go(64 * 1024 + 1), "/work/c.ts": go(64 * 1024) };
  const { ui, view } = await open({ target: "local:/work", clone: "/work", oid: null, path: "a.go", line: 1 }, {}, { files });
  assert.deepEqual([view.active.state.options.language, ui.draw().includes("no colours")], ["go", false]);
  for (const path of ["b.go", "c.ts"]) {
    world.shared["viewer.goto"] = { target: "local:/work", clone: "/work", oid: null, path, line: 1, changed: [], n: path };
    await ui.command("show");
    assert.deepEqual([view.active.state.options.language, ui.draw().includes("no colours")], ["txt", true], path);
  }
  files["/work/a.go"] = go(64 * 1024 + 1); // The file grows while it is open.
  world.shared["viewer.goto"] = { target: "local:/work", clone: "/work", oid: null, path: "a.go", line: 1, changed: [], n: "grown" };
  await ui.command("show");
  assert.deepEqual([view.active.state.options.language, view.active.state.value().length, world.released], ["txt", 64 * 1024 + 1, 1]);
}
{ // R11: the answer of an old search, an old definition, or an old list is dropped.
  const { ui, view, repo } = await open({}, { grep: { ...GREP, old: hit("old.go", 1, 1, "old"), fresh: hit("fresh.go", 1, 1, "fresh") } });
  await ui.click("viewer-search");
  const slow = repo.hold("-e old");
  ui.type(view.words, "old"); ui.start("viewer-run");
  ui.type(view.words, "fresh"); ui.start("viewer-run");
  await new Promise((resolve) => setTimeout(resolve));
  slow.release();
  await settle();
  assert.deepEqual(view.panel.items.map((item) => item.path), ["fresh.go", "fresh.go"]);
  await ui.click("viewer-hide");
  ui.cursor("Sender\n");
  const definition = repo.hold("Sender");
  ui.start("viewer-definition");
  world.shared["viewer.goto"] = { ...PROPS, path: "web/a b.ts", line: 1, n: 1 };
  await ui.send("show");
  definition.release();
  await settle();
  assert.equal(view.active.path, "web/a b.ts", "a definition that comes late does not move the person");
  const list = repo.hold("--name-only");
  ui.start("viewer-files"); ui.start("viewer-search");
  list.release();
  await settle();
  assert.deepEqual([view.panel.kind, view.panel.items], ["search", []]);
}
{ // A read that ends while a list is open does not take the keyboard from its box.
  const { ui, view, repo } = await open();
  const slow = repo.hold("show");
  world.shared["viewer.goto"] = { ...PROPS, path: "pay/sender.go", line: 7, n: 1 };
  await ui.send("show");
  ui.start("viewer-files");
  slow.release();
  await settle();
  assert.equal(world.focusedOn, view.query);
  await ui.key("escape");
  assert.equal(line(view), 7);
}
console.log("main ok");
