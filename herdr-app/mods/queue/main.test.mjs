// Run: node ~/.config/herdr-app/mods/queue/main.test.mjs
// Drives the block and the dialog (main.js) with the stand-in for Herdr of mods/pr and a gh
// that answers from this file.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const harness = new URL("../pr/harness.mjs", import.meta.url).href;
// What the stand-in of mods/pr does not have. shared() gives a copy, and null for no value.
const EXTRA = {
  "gpui-base": 'export * from "' + harness + '"; export const ScrollHandle = { new: () => ({ scrolled: [], scroll_to_item(index) { this.scrolled.push(index); } }) };',
  "herdr": 'import { world } from "' + harness + '"; export * from "' + harness + '"; export const spaces = () => world.spaces ?? [];'
    + ' export const shared = (key) => structuredClone(world.shared[key] ?? null); export const setShared = (key, value) => { world.shared[key] = structuredClone(value); world.writes.push(key); return null; };',
};
registerHooks({
  resolve: (specifier, context, next) => (specifier === "gpui-kit" ? { url: harness, shortCircuit: true } : EXTRA[specifier] ? { url: "extra:" + specifier, shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) => (url.startsWith("extra:") ? { format: "module", source: EXTRA[url.slice(6)], shortCircuit: true } : next(url, context)),
});
const { world, reset, collect, cx } = await import("../pr/harness.mjs");

const node = (number, extra = {}) => ({ number, title: "Fix " + number, state: "OPEN", isDraft: false, createdAt: new Date(Date.now() - 7200000).toISOString(), additions: 3, deletions: 1, author: { login: "ann" }, repository: { nameWithOwner: "acme/ledger" }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] }, ...extra });
const ok = (data) => ({ code: 0, stdout: JSON.stringify({ data }), stderr: "" });
const queue = (nodes, extra = {}) => ok({ search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes, ...extra } });
const LAYOUT = { id: "root", children: [{ id: "sidebar", children: [{ id: "queue", content: { mod: "queue" } }] }] };
const settle = async () => { for (let round = 0; round < 8; round++) await new Promise((resolve) => setTimeout(resolve)); };

// One start of the app: a new module, so no copy of the last test holds its read.
let starts = 0;
async function app({ answer = queue([node(1), node(2), node(3)]), shared = {}, ...extra } = {}) {
  reset({ shared, writes: [], spaces: [], layout: LAYOUT, gh: async () => { if (app.answer instanceof Error) throw app.answer; return app.answer; }, ...extra });
  app.answer = answer;
  const { default: Queue } = await import("./main.js?start=" + ++starts);
  return async (props) => {
    world.props = props ?? null;
    const view = new Queue(), timers = world.timers.length;
    view.init(world.props, cx);
    await settle();
    const ui = {
      view,
      draw() { collect(view.render(cx)); return world.texts.join("\n"); },
      has(id) { ui.draw(); return world.clicks.has(id); },
      async click(id) { ui.draw(); const handler = world.clicks.get(id); if (!handler) throw new Error("no button " + id); handler({}, cx); await settle(); return ui.draw(); },
      async type(text) { view.input.set_value(text); view.input.emit("change", cx); return ui.draw(); },
      async enter() { view.input.emit("submit", cx); await settle(); return ui.draw(); },
      key(key) { ui.draw(); world.keys({ key, modifiers: {} }, cx); return ui.draw(); },
      async tick(times = 1) { for (let time = 0; time < times; time++) { for (const tick of world.timers.slice(timers, timers + 1)) tick(cx); await settle(); } },
    };
    return ui;
  };
}
const command = async (name) => { for (const waiter of world.waiters.splice(0)) waiter(name); await settle(); };
const DIALOG = { overlay: "o9" };
const tabNew = (number, extra = {}) => ["tab.new", { name: "ledger#" + number + " Fix " + number, mod: "pr", props: { repo: "acme/ledger", number, host: "github.com" }, ...extra }];
// A gh that answers when the test says so.
function held() {
  const waits = [];
  world.gh = () => new Promise((resolve) => waits.push(resolve));
  return { async answer(result) { waits.shift()(result); await settle(); } };
}

{ // The block: one row with the count, and a click opens the dialog.
  const start = await app(), block = await start();
  assert.deepEqual(world.calls.map((call) => [call.command, call.args.slice(0, 3)]), [["gh", ["api", "graphql", "-f"]]]);
  assert.equal(block.draw(), "Review queue\n3");
  await block.click("queue-open");
  assert.deepEqual(world.runs, [["mod.open", { name: "queue" }]]);
}
{ // No tick reads GitHub or writes shared data.
  const start = await app(), block = await start(), dialog = await start(DIALOG);
  await block.tick(50); await dialog.tick(50);
  assert.deepEqual([world.calls.length, world.writes], [1, ["queue.data"]], "one read for two copies, and none on a tick");
}
{ // Both copies show the one result of Refresh and of the command, which both of them get.
  const start = await app(), block = await start(), dialog = await start(DIALOG);
  app.answer = queue([node(4)]);
  assert.ok((await dialog.click("queue-refresh")).includes("Fix 4"));
  assert.equal(block.draw(), "Review queue\n1");
  assert.equal(world.calls.length, 2);
  app.answer = queue([]);
  await command("refresh");
  assert.deepEqual([world.calls.length, block.draw()], [3, "Review queue\n0"], "the command goes to two copies and reads one time");
  assert.ok(dialog.draw().includes("No pull request waits for your review."));
  await command("other");
  assert.equal(world.calls.length, 3);
}
{ // One read at a time: what is asked for during a read runs once after it.
  const start = await app(), block = await start(), dialog = await start(DIALOG), gh = held();
  await dialog.click("queue-refresh"); await dialog.click("queue-refresh"); await dialog.click("queue-refresh");
  assert.equal(world.calls.length, 2);
  await gh.answer(queue([node(5)]));
  assert.equal(world.calls.length, 3, "once, not two times");
  await gh.answer(queue([node(6)]));
  assert.deepEqual([world.calls.length, block.view.due()], [3, false]);
  assert.ok(dialog.draw().includes("Fix 6"));
}
{ // The dialog opens while the block reads: it does not read too. The dialog closes while it reads: the block does it.
  const start = await app({ answer: new Promise(() => {}) }), block = await start(), dialog = await start(DIALOG);
  assert.equal(world.calls.length, 1);
  assert.ok(dialog.draw().includes("Reading the review queue…"));
  await block.view.close(); // Its read is lost. The dialog is the copy that is left.
  app.answer = queue([node(1)]);
  await dialog.tick();
  assert.deepEqual([world.calls.length, dialog.draw().includes("Fix 1")], [2, true]);
}
{ // A submitted review (queue.stale) allows one read: on a tick, and at the start of a copy.
  const start = await app(), block = await start();
  world.shared["queue.stale"] = Date.now() + 1;
  await new Promise((resolve) => setTimeout(resolve, 5));
  app.answer = { code: 1, stdout: "", stderr: "error connecting to api.github.com" };
  await block.tick(20);
  assert.equal(world.calls.length, 2, "one read, also when it fails");
  world.shared["queue.stale"] = Date.now() + 1;
  await new Promise((resolve) => setTimeout(resolve, 5));
  const dialog = await start(DIALOG);
  assert.equal(world.calls.length, 3);
  await dialog.tick(20); await block.tick(20);
  assert.equal(world.calls.length, 3);
}
{ // A queue.stale that is later than the clock (the clock moved back) allows one read too, and a new one allows the next.
  const start = await app(), block = await start();
  world.shared["queue.stale"] = Date.now() + 3600000;
  await block.tick(8);
  assert.equal(world.calls.length, 2);
  await start(DIALOG);
  assert.equal(world.calls.length, 2);
  world.shared["queue.stale"] += 1;
  await block.tick(8);
  assert.equal(world.calls.length, 3);
}
{ // A list that is not full: the rows show, and the reason.
  const answer = { ...queue([node(1)]), code: 1 };
  answer.stdout = JSON.stringify({ ...JSON.parse(answer.stdout), errors: [{ message: "Resource protected by SAML" }] });
  const start = await app({ answer }), block = await start(), text = (await start(DIALOG)).draw();
  assert.ok(text.includes("Fix 1") && text.includes("GitHub did not give the full list. Resource protected by SAML"));
  assert.equal(block.draw(), "Review queue\n1");
}
{ // A copy that is not shown does not read for queue.stale.
  const start = await app(), block = await start();
  world.shared["queue.stale"] = Date.now() + 60000;
  for (const hidden of [{ layout: { ...LAYOUT, children: [{ ...LAYOUT.children[0], hidden: true }] } }, { window: { visible: false } }]) {
    Object.assign(world, { layout: LAYOUT, window: { visible: true } }, hidden);
    await block.tick();
    assert.equal(world.calls.length, 1);
  }
}
{ // The dialog uses the result that is there. With none, it reads.
  const start = await app({ shared: { "queue.data": { prs: [], total: 0, next: null, at: 1000, tried: 1000, error: null } } });
  const dialog = await start(DIALOG);
  assert.equal(world.calls.length, 0);
  assert.match(dialog.draw(), /Read \d+ d ago/);
  await (await app())(DIALOG);
  assert.equal(world.calls.length, 1);
}
{ // A row: repository, number, title, author, age, size, checks, draft.
  const answer = queue([node(1, { isDraft: true, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } }), node(2, { author: null, commits: { nodes: [] } })]);
  const start = await app({ answer }), dialog = await start(DIALOG);
  const text = dialog.draw();
  for (const part of ["acme/ledger", "#1", "Fix 1", "Draft", "@ann", "2 h", "Checks fail", "+3", "−1", "@ghost", "No checks", "Read just now", "2 wait for you"]) assert.ok(text.includes(part), part);
}
{ // Failed checks are red: the row asks the theme for ansi1, the red of mods/pr.
  const red = (number, state) => node(number, { commits: { nodes: [{ commit: { statusCheckRollup: { state } } }] } });
  const chips = [], start = await app({ answer: queue([red(1, "ERROR"), red(2, "FAILURE")]) }), dialog = await start(DIALOG);
  const chip = dialog.view.chip;
  dialog.view.chip = (t, what) => { chips.push(what); return chip.call(dialog.view, t, what); };
  dialog.draw();
  assert.deepEqual(chips, [["Checks fail", "ansi1"], ["Checks fail", "ansi1"]]);
}
{ // More than 50: the dialog says so, and reads the next page when the person asks.
  const many = (from, count) => Array.from({ length: count }, (_, index) => node(from + index));
  const start = await app({ answer: queue(many(1, 50), { issueCount: 73, pageInfo: { hasNextPage: true, endCursor: "CUR" } }) }), block = await start(), dialog = await start(DIALOG);
  assert.ok(dialog.draw().includes("Shows 50 of 73"));
  assert.equal(block.draw(), "Review queue\n73");
  app.answer = queue(many(51, 23), { issueCount: 73 });
  const text = await dialog.click("queue-more");
  assert.deepEqual(world.calls[1].args.slice(-2), ["-f", "after=CUR"]);
  assert.ok(text.includes("Fix 1\n") && text.includes("Fix 73") && text.includes("73 wait for you"));
  assert.equal(dialog.has("queue-more"), false);
}
{ // Click, arrow keys and Enter open a pull request in its own tab, and the dialog closes.
  const start = await app(), dialog = await start(DIALOG);
  await dialog.click("queue-row-github.com/acme/ledger#2");
  assert.deepEqual([world.runs, world.closed], [[tabNew(2)], ["o9"]]);
  await dialog.enter();
  assert.deepEqual(world.runs[1], tabNew(1), "the first row is selected");
  dialog.key("down"); dialog.key("down");
  assert.deepEqual(dialog.view.scroll.scrolled, [1, 2]);
  await dialog.enter();
  dialog.key("down"); await dialog.enter();
  dialog.key("up"); await dialog.enter();
  assert.deepEqual(world.runs.slice(2), [tabNew(3), tabNew(1), tabNew(3)]);
  dialog.key("escape");
  assert.equal(world.closed.length, 6);
}
{ // The name of the tab is printable text of at most 60 characters.
  const start = await app({ answer: queue([node(1, { title: "a\x1b]0;x\x07\n\u{202e}" + "y".repeat(90) })]) }), dialog = await start(DIALOG);
  await dialog.enter();
  const { name } = world.runs[0][1];
  assert.deepEqual([name.length, /[\p{Cc}\p{Cf}]/u.test(name), name.startsWith("ledger#1 a ]0;x y")], [60, false, true]);
}
{ // A tab with the name and a pane with mod pr is shown again. One without that pane is not it.
  const tab = (id, name) => ({ id, name });
  const start = await app({ spaces: [{ tabs: [tab("a", "ledger#1 Fix 1"), tab("b", "ledger#2 Fix 2")] }, { tabs: [tab("c", "ledger#1 Fix 1")] }], panes: [{ pane: "p1", tab: "a", terminal: "t1" }, { pane: "p2", tab: "c", mod: "pr" }, { pane: "p3", tab: "b", mod: "viewer" }] });
  const dialog = await start(DIALOG);
  await dialog.enter();
  dialog.key("down"); await dialog.enter();
  assert.deepEqual(world.runs, [["tab.select", { id: "c" }], tabNew(2)]);
}
{ // The same number and title in another repository is another tab.
  const start = await app({ answer: queue([node(1, { repository: { nameWithOwner: "acme/web-app" } })]), spaces: [{ tabs: [{ id: "a", name: "ledger#1 Fix 1" }] }], panes: [{ pane: "p1", tab: "a", mod: "pr" }] });
  await (await start(DIALOG)).enter();
  assert.deepEqual(world.runs, [["tab.new", { name: "web-app#1 Fix 1", mod: "pr", props: { repo: "acme/web-app", number: 1, host: "github.com" } }]]);
}
{ // The box filters. A name that is in the list opens with no read.
  const start = await app({ answer: queue([node(1), node(2, { title: "Payout table" })]) }), dialog = await start(DIALOG);
  const text = await dialog.type("payout");
  assert.deepEqual([text.includes("Payout table"), text.includes("Fix 1")], [true, false]);
  await dialog.type("acme/ledger#2");
  await dialog.enter();
  assert.deepEqual([world.calls.length, world.runs[0][1].props.number], [1, 2]);
}
{ // A pull request that is not in the list: Enter reads it, the row shows, and Enter opens it.
  const start = await app(), dialog = await start(DIALOG);
  assert.ok((await dialog.type("ledger 91")).includes("acme/ledger #91 is not in your queue."));
  assert.equal(world.calls.length, 1, "typing reads nothing");
  app.answer = ok({ repository: { pullRequest: node(91, { state: "MERGED" }) } });
  const text = await dialog.enter();
  assert.deepEqual(world.calls[1].args.slice(-6), ["-f", "owner=acme", "-f", "name=ledger", "-F", "number=91"]);
  assert.ok(text.includes("Fix 91") && text.includes("Merged"));
  assert.deepEqual([world.runs, world.closed], [[], []]);
  await dialog.enter();
  assert.deepEqual([world.runs, world.closed, world.calls.length], [[tabNew(91)], ["o9"], 2]);
}
{ // A URL of another host is read from that host and opens with it.
  const start = await app(), dialog = await start(DIALOG);
  await dialog.type("https://git.acme.dev/acme/ledger/pull/1");
  app.answer = ok({ repository: { pullRequest: node(1) } });
  await dialog.enter();
  assert.deepEqual(world.calls[1].args.slice(0, 4), ["api", "--hostname", "git.acme.dev", "graphql"]);
  await dialog.enter();
  assert.deepEqual(world.runs, [["tab.new", { name: "ledger#1 Fix 1", mod: "pr", props: { repo: "acme/ledger", number: 1, host: "git.acme.dev" } }]]);
}
{ // Not found, no access, bad text: the reason shows, the text stays, and nothing opens.
  const start = await app(), dialog = await start(DIALOG);
  const missing = { code: 1, stdout: '{"errors":[{"type":"NOT_FOUND","message":"Could not resolve to a PullRequest with the number of 9100."}]}', stderr: "gh: Could not resolve" };
  for (const answer of [missing, ok({ repository: { pullRequest: null } })]) {
    app.answer = answer;
    await dialog.type("ledger 9100");
    const text = await dialog.enter();
    for (const part of ["No pull request acme/ledger #9100.", "The number is wrong, or your GitHub account cannot see this repository."]) assert.ok(text.includes(part), part);
    assert.equal(dialog.view.input.value(), "ledger 9100");
  }
  app.answer = { code: 4, stdout: "", stderr: "please run: gh auth login" };
  await dialog.type("https://git.acme.dev/a/b/pull/1");
  assert.ok((await dialog.enter()).includes("gh auth login --hostname git.acme.dev"));
  const calls = world.calls.length;
  for (const [bad, reason] of [["zzz", "Nothing in the queue matches."], ["https://github.com/acme/ledger", "This is not the URL of a pull request."], ["acme/ledger 0", "0 is not the number of a pull request."]]) {
    await dialog.type(bad);
    assert.ok((await dialog.enter()).includes(reason), bad);
    assert.equal(dialog.view.input.value(), bad);
  }
  assert.deepEqual([world.calls.length, world.runs], [calls, []]);
  assert.ok((await dialog.click("queue-back")).includes("Fix 1"));
  assert.equal(dialog.view.input.value(), "");
}
{ // An answer for text that changed since then does not replace the newer one.
  const start = await app(), dialog = await start(DIALOG), gh = held();
  await dialog.type("ledger 91"); await dialog.enter(); await dialog.enter();
  assert.equal(world.calls.length, 2, "Enter again during the read does not read again");
  await dialog.type("ledger 92"); await dialog.enter();
  await gh.answer(ok({ repository: { pullRequest: node(91) } }));
  assert.ok(dialog.draw().includes("Reading acme/ledger #92…"));
  await gh.answer(ok({ repository: { pullRequest: node(92) } }));
  assert.ok(dialog.draw().includes("Fix 92"));
}
{ // No list: each reason with what to do. With a list: the reason, and the list stays with its time.
  const cases = [
    [{ code: 4, stdout: "", stderr: "please run: gh auth login" }, "The GitHub CLI is not signed in.", "Run in a terminal: gh auth login"],
    [{ code: 1, stdout: "", stderr: "error connecting to api.github.com\ncheck your internet connection" }, "GitHub did not answer.", "Look at your network connection, then try again."],
    [new Error("failed to spawn gh: No such file or directory"), "The GitHub CLI (gh) did not start.", "Install it from https://cli.github.com, then try again."],
    [{ code: 1, stdout: "", stderr: "gh: Something odd (HTTP 500)" }, "GitHub did not give an answer that Herdr can use.", "Something odd (HTTP 500)"],
  ];
  for (const [answer, what, hint] of cases) {
    const start = await app({ answer }), block = await start(), dialog = await start(DIALOG);
    const text = dialog.draw();
    assert.ok(text.includes(what) && text.includes(hint), what);
    assert.equal(block.draw(), "Review queue\n!");
    app.answer = queue([node(1)]);
    await dialog.click("queue-refresh");
    const { at } = world.shared["queue.data"];
    app.answer = answer;
    const after = await dialog.click("queue-refresh");
    assert.ok(after.includes("The last read failed. " + what) && after.includes("Fix 1") && after.includes("Read just now"), what);
    assert.deepEqual([world.shared["queue.data"].at, block.draw()], [at, "Review queue\n1"]);
  }
}
console.log("main: ok");
