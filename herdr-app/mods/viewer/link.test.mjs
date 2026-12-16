// Run: node ~/.config/herdr-app/mods/viewer/link.test.mjs
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({ resolve: (specifier, context, next) => (specifier === "herdr" ? { url: "data:text/javascript," + encodeURIComponent("export const { exec, appHome, readTextFile, panes, run, shared, setShared } = globalThis.app;"), shortCircuit: true } : next(specifier, context)) });

const OID = "a".repeat(40), app = {};
globalThis.app = { exec: (...args) => app.exec(...args), appHome: () => "/app", readTextFile: async (path) => app.files[path] ?? null, panes: () => app.panes, run: (...args) => app.runs.push(args), shared: () => app.clones, setShared: (key, value) => { app.goto = [key, value]; } };
const { handleLink, candidates, pathIn } = await import("./link.js");

assert.deepEqual(["a/b.go", "a/b.go:12", "a/b.go:12:3", "a/b.go:5-9", "a/b.go#L5", "a/b.go#L5-L9", "./a/b.go"].map(pathIn), Array(7).fill("a/b.go"));
assert.deepEqual(candidates("x/y.go:3", "/r", "/r/svc"), ["x/y.go", "svc/x/y.go"], "an agent names a path from the root, or from its folder");
assert.deepEqual(candidates("b/x/y.go", "/r", "/r"), ["b/x/y.go", "x/y.go"], "the prefix of a diff");
assert.deepEqual(candidates("/r/x.go:3", "/r", "/r/svc"), ["x.go"]);
assert.deepEqual([candidates("/other/x.go", "/r", "/r"), candidates("../x.go", "/r", "/r"), candidates("a/../../x.go", null, null), candidates("~/x.go", "/r", "/r")], [[], [], [], []]);

function start(extra = {}) {
  Object.assign(app, { files: { "/app/pr-links/t1.json": JSON.stringify({ host: "github.com", owner: "O", name: "r", number: 7, session: "s" }) }, panes: [{ pane: "p1", terminal: "t1", tab: "T" }], runs: [], calls: [], goto: null, clones: null,
    head: OID, changed: "svc/new.go\nREADME.md\n", contents: {}, local: "b".repeat(40), hasCommit: false, remote: "origin\tgit@github.com:O/r.git (fetch)\n", ...extra });
  app.exec = async (command, args) => {
    const text = args.join(" "), out = (stdout) => ({ code: 0, stdout, stderr: "" }), bad = { code: 1, stdout: "", stderr: "no" };
    app.calls.push(command + " " + text);
    if (command === "git") return text.includes("--show-toplevel") ? out("/r\n") : text.includes("rev-parse HEAD") ? out(app.local + "\n") : text.includes("remote -v") ? out(app.remote) : text.includes("cat-file") && app.hasCommit ? out("") : bad;
    if (!app.head) return bad;
    if (text.includes("/files?")) return out(app.changed);
    if (text.includes("/contents/")) { const path = /contents\/(.*)\?ref=/.exec(text)[1]; return app.contents[path] ? out(app.contents[path] + "\n") : bad; }
    return out(app.head + "\n");
  };
}
const click = (raw, link = {}, source = {}) => handleLink({ link: { kind: "file", raw, path: null, ...link }, source: { terminal: "t1", machine: null, cwd: "/r", pane: "p1", tab: "T", space: "S", ...source } });

start(); // A new file of the pull request, which is not on this disk.
assert.equal(await click("svc/new.go:12", { line: 12 }), "handled");
assert.deepEqual(app.runs, [["pane.split", { direction: "right", pane: "p1", mod: "viewer", props: { target: "github.com/o/r#7", host: "github.com", repo: "O/r", number: 7, oid: OID, clone: null, path: "svc/new.go", line: 12, changed: ["svc/new.go", "README.md"] } }]]);
assert.equal(app.calls.some((call) => /fetch|checkout|worktree/.test(call)), false, "nothing is downloaded into the clone");

start({ hasCommit: true, panes: [{ pane: "p9", mod: "viewer", tab: "T" }] }); // An open viewer is used again, with the clone that has the commit.
assert.equal(await click("svc/new.go"), "handled");
assert.deepEqual([app.goto[0], app.goto[1].clone, app.goto[1].line, app.runs], ["viewer.goto", "/r", 1, [["viewer.show"], ["pane.focus", { pane: "p9" }]]]);

start(); assert.equal(await click("README.md", { path: "/r/README.md" }), "handled", "the disk has another version of a file that the pull request changes");
start(); assert.equal(await click("go.mod", { path: "/r/go.mod" }), "pass", "a file that the pull request does not change");
start({ changed: "app/internal/tron/check.go\napp/a/x.go\nweb/a/x.go\nweb/z.go" });
assert.equal(await click("internal/tron/check.go:9", { line: 9 }), "handled", "a path without its first folder");
assert.equal(app.runs[0][1].props.path, "app/internal/tron/check.go");
assert.equal(await click("a/x.go"), "pass", "two files end like this");
start({ local: OID }); assert.equal(await click("README.md", { path: "/r/README.md" }), "pass", "the folder is on the pull request");
start({ contents: { "lib/a%20b.go": "file", lib: "dir" } });
assert.equal(await click("lib/a b.go"), "handled", "not changed, and not on this disk");
assert.equal(await click("lib/"), "pass");
assert.equal(await click("nowhere.go"), "pass");
start({ head: null }); assert.equal(await click("svc/new.go"), "pass", "GitHub did not answer");
start({ files: {} }); assert.equal(await click("svc/new.go"), "pass");
assert.deepEqual(app.calls, [], "a session with no pull request asks nothing");
start(); for (const [link, source] of [[{ kind: "url" }, {}], [{}, { machine: "vps" }], [{}, { terminal: null }]]) assert.equal(await click("svc/new.go", link, source), "pass");
assert.equal(await click("file:///r/svc/new.go"), "pass");
assert.deepEqual(app.runs, []);
console.log("link: ok");
