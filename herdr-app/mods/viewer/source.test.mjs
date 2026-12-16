// Run: node source.test.mjs
// Real git repositories in a temporary folder: an upstream, and a clone that does not have the commit of the pull request. No network.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createSource, MAX_FILE, MAX_PATHS } from "./source.js";
import { textArgs, referenceArgs, definitionArgs, groupHits, nameIn, byteToIndex } from "./search.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "viewer-")));
// Not the settings of the person, and some that change the output of git.
process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\nname=T\nemail=t@example.com\n[color]\nui=always\n[grep]\npatternType=perl\n[fetch]\nprune=true\n");
const upstream = join(root, "acme", "pay.git"), clone = join(root, "my clone");
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" }).toString();
const put = (dir, path, text) => { const file = join(dir, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const calls = [];
const run = (command, args, options) => new Promise((resolve) => { calls.push([command, ...args]); execFile(command, args, { ...options, maxBuffer: 8 << 20 }, (error, stdout, stderr) => resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr })); });
// The address of GitHub leads to the folder of the test, but only for a fetch: "git remote -v" must show GitHub.
const fetching = (command, args, options) => run(command, args.includes("fetch") ? ["-c", "url.file://" + root + "/.insteadOf=git@github.com:", ...args] : args, options);
const readText = async (path) => { let bytes; try { bytes = readFileSync(path); } catch { return null; } if (bytes.length > MAX_FILE) throw new Error("too large"); return new TextDecoder("utf-8", { fatal: true }).decode(bytes); };
// What "gh api -i" prints for a file, and for a folder or a submodule.
const answered = (type, body) => ({ code: 0, stdout: "HTTP/2.0 200 OK\nContent-Length: 1\r\nContent-Type: " + type + "; charset=utf-8\r\nX-Github-Media-Type: github.v3; param=raw\r\n\r\n" + body, stderr: "" });
const raw = (body) => answered("application/vnd.github.raw", body);
const ODD = ["a b.txt", "new\nline.txt", "quote\"'.txt", "-dash.txt", "é日本😀.txt", ":(top)x.txt", "star*.txt", "$(touch owned).txt"];
const GO = "package payout\n\ntype Sender interface {\n\tSend(ctx context.Context, p Payout) error\n\tStop(ctx context.Context)\n}\n\ntype BankSender struct {\n\tclient *Client\n}\n\nfunc (b *BankSender) Send(ctx context.Context, p Payout) error {\n\tSend(ctx, p)\n\tRun(func(t *T) error {\n\t\treturn nil\n\t})\n\treturn nil\n}\n\nfunc Map[T any](x T) T { return x }\n\nconst Limit = 3\n";
const GROUPS = "package payout\n\nvar (\n\tErrNotFound = errors.New(\"x\")\n)\n\nconst (\n\tMaxTries   = 3\n\tRed Color = iota\n\tGreen\n\tBlue // the last one\n\tGrey /* old */\n)\n\nfunc f() {\n\tGreen()\n\tpaint(1,\n\t\tGreen)\n\tif ErrNotFound == nil {\n\t}\n}\n";
const TS = "export interface Payout {\n  id: string;\n}\nexport async function send$(p: Payout) {}\nexport default class Box<T> {}\nconst s = \"😀é\"; send$(s);\ntype PayoutId = string;\nexport const enum Kind { A }\nexport function* pages() {}\nfunction *rows() {}\nconst enumerate = pages();\n";
try {
  mkdirSync(upstream, { recursive: true });
  git(root, "init", "-q", "-b", "main", upstream);
  put(upstream, "main.txt", "base\n");
  git(upstream, "add", "-A"); git(upstream, "commit", "-qm", "base");
  git(root, "clone", "-q", "file://" + upstream, clone);
  git(clone, "remote", "set-url", "origin", "git@github.com:acme/pay.git");
  // The pull request: its commit is only in refs/pull/7/head of the upstream.
  git(upstream, "checkout", "-q", "--detach");
  for (const path of ODD) put(upstream, path, "needle in " + JSON.stringify(path) + "\n");
  put(upstream, "payout/sender.go", GO);
  put(upstream, "payout/sender_test.go", "package payout\n\nfunc TestSend(t *testing.T) {\n\tSend(ctx, p)\n}\n");
  put(upstream, "payout/groups.go", GROUPS); put(upstream, "payout/options.go", "package payout\n\ntype Options struct {\n\tMaxTries int\n}\n");
  put(upstream, "notify/email.go", "package notify\n\nfunc (e *Email) Send(to string) error { return nil }\n");
  put(upstream, "web/pay.ts", TS); put(upstream, "web/pay.tsx", "const x: Payout = null;\n"); put(upstream, "web/pay.js", "class Payout {}\n");
  put(upstream, "emoji.txt", "é😀 target\n");
  put(upstream, "many.txt", "many\n".repeat(80));
  for (let n = 0; n < 8; n++) put(upstream, "cap/" + n + ".txt", "capped\n".repeat(45));
  put(upstream, "binary.bin", Buffer.from([1, 0, 2])); put(upstream, "large.txt", "x".repeat(MAX_FILE + 1)); put(upstream, "limit.txt", "x".repeat(MAX_FILE));
  symlinkSync("/etc/passwd", join(upstream, "link"));
  git(upstream, "add", "-A"); git(upstream, "commit", "-qm", "pull request");
  const oid = git(upstream, "rev-parse", "HEAD").trim();
  git(upstream, "update-ref", "refs/pull/7/head", oid);
  git(upstream, "tag", "v1");
  git(upstream, "checkout", "-q", "main");

  put(clone, "dirty.txt", "not saved\n");
  put(root, "outside.txt", "not in the folder\n");
  git(clone, "config", "--add", "remote.origin.fetch", "+refs/pull/*/head:refs/remotes/origin/pr/*"); // Some people have this: the fetch must not make that ref.
  git(clone, "config", "remote.origin.tagOpt", "--tags"); // Some people have this too: the fetch must not get the tag v1 of the pull request.
  const state = () => [git(clone, "status", "--porcelain"), git(clone, "branch", "-a"), git(clone, "for-each-ref"), git(clone, "rev-parse", "HEAD"), readFileSync(join(clone, ".git/config"), "utf8"), execFileSync("ls", [join(clone, ".git")]).toString()];
  const before = state();
  const same = (what) => assert.deepEqual(state(), before, "the clone is the same after " + what);

  const given = { target: "github.com/acme/pay#7", host: "github.com", repo: "acme/pay", number: 7, oid, clone, changed: ["web/pay.ts"] };
  const source = createSource(given, { run: fetching, readText });
  assert.equal(await source.ready(), "clone", source.message);
  assert.equal(source.message, null);
  same("the fetch");
  assert.equal(calls.filter((call) => call.includes("fetch")).length, 1);

  // ---- Files
  for (const path of ODD) assert.deepEqual(await source.read(path), { ok: true, text: "needle in " + JSON.stringify(path) + "\n" }, path);
  assert.match((await source.read("binary.bin")).message, /binary/);
  assert.match((await source.read("large.txt")).message, /larger than 1 MiB/);
  assert.equal(calls.some((call) => call.includes("show") && call.at(-1).endsWith("large.txt")), false, "git does not print a file that is too large");
  assert.equal((await source.read("limit.txt")).text.length, MAX_FILE);
  assert.match((await source.read("main2.txt")).message, /does not exist/);
  assert.match((await source.read("star[*].txt")).message, /does not exist/, "a path is not a pattern");
  assert.equal((await source.read("payout")).ok, false);
  assert.equal((await source.read("link")).text, "/etc/passwd", "the text of a link, not its target");
  for (const path of ["../x", "/etc/passwd", "a/../../x", "", undefined]) assert.equal((await source.read(path)).ok, false, String(path));
  const listed = await source.list();
  assert.equal(listed.all, true);
  for (const path of ODD) assert.ok(listed.paths.includes(path), path);
  same("read and list");

  // ---- Search
  const found = async (args, from = source) => { const result = await from.grep(args); assert.equal(result.ok, true, result.message); return result; };
  const places = (result) => result.hits.map((hit) => hit.path + ":" + hit.line);
  assert.deepEqual((await found(textArgs("needle"))).hits.map((hit) => hit.path).sort(), [...ODD].sort());
  const emoji = (await found(textArgs("target"))).hits[0];
  assert.equal(emoji.text.slice(byteToIndex(emoji.text, emoji.byte)), "target");
  assert.deepEqual(await found(textArgs("no such text")), { ok: true, hits: [], cut: false });
  for (const text of ["-dash", "--", "a(", "[", "$(touch owned)", "'; touch owned; '"]) await found(textArgs(text));
  assert.deepEqual(places(await found(textArgs("in \"-dash"))), ["-dash.txt:1"]);
  assert.equal((await found(textArgs("many"))).hits.filter((hit) => hit.path === "many.txt").length, 50);
  const capped = groupHits(await found(textArgs("capped")));
  assert.deepEqual([capped.count, capped.more], [300, true]);
  // The limit of the output cuts in a record.
  const cutting = createSource(given, { run: (command, args, options) => run(command, args.map((arg) => arg.replace("head -c 4000000", "head -c 1000")), options), readText });
  const cut = await cutting.grep(textArgs("capped"));
  assert.ok(cut.cut && cut.hits.length > 10 && cut.hits.every((hit) => hit.text === "capped"));
  same("search");

  // ---- Definition and references
  const defined = async (name, language) => { const result = await found(definitionArgs(name, language)); for (const hit of result.hits) assert.ok(hit.text.slice(nameIn(hit.text, name)).startsWith(name)); return places(result); };
  assert.deepEqual(await defined("Send", "go"), ["notify/email.go:3", "payout/sender.go:4", "payout/sender.go:12"], "the methods with a receiver and the interface, not the calls");
  assert.deepEqual(await defined("Stop", "go"), ["payout/sender.go:5"]);
  assert.deepEqual(await defined("BankSender", "go"), ["payout/sender.go:8"]);
  assert.deepEqual(await defined("Map", "go"), ["payout/sender.go:20"]);
  assert.deepEqual(await defined("Limit", "go"), ["payout/sender.go:22"]);
  assert.deepEqual(await defined("client", "go"), ["payout/sender.go:9"]);
  assert.deepEqual(await defined("ErrNotFound", "go"), ["payout/groups.go:4"], "a variable in a group, not its use");
  assert.deepEqual(await defined("MaxTries", "go"), ["payout/groups.go:8", "payout/options.go:4"], "a constant in a group is in the list with the struct field");
  assert.deepEqual([await defined("Green", "go"), await defined("Blue", "go"), await defined("Grey", "go")], [["payout/groups.go:10"], ["payout/groups.go:11"], ["payout/groups.go:12"]], "constants of an iota group with no value");
  assert.deepEqual(await defined("Run", "go"), [], "a call with a function in it is not a definition");
  assert.deepEqual(await defined("Payout", "ts"), ["web/pay.ts:1"], "the interface, not PayoutId and not a .js file");
  assert.deepEqual(await defined("send$", "ts"), ["web/pay.ts:4"]);
  assert.deepEqual(await defined("Box", "ts"), ["web/pay.ts:5"]);
  assert.deepEqual([await defined("Kind", "ts"), await defined("pages", "ts"), await defined("rows", "ts"), await defined("enumerate", "ts")], [["web/pay.ts:8"], ["web/pay.ts:9"], ["web/pay.ts:10"], ["web/pay.ts:11"]], "a const enum and generators");
  assert.deepEqual(await defined("Nothing", "go"), []);
  const uses = await found(referenceArgs("send$", "ts"));
  assert.deepEqual(uses.hits.map((hit) => [hit.line, hit.text.slice(byteToIndex(hit.text, hit.byte)).slice(0, 5)]), [[4, "send$"], [6, "send$"]], "the column is right after an emoji");
  assert.deepEqual(places(await found(referenceArgs("Send", "go"))), ["notify/email.go:3", "payout/sender.go:4", "payout/sender.go:12", "payout/sender.go:13", "payout/sender_test.go:4"]);
  same("definition and references");

  // ---- The commit is not there: never another commit
  const contents = [];
  const github = (answer) => async (command, args, options) => { if (command !== "gh") return fetching(command, args, options); contents.push(args); return answer(args); };
  const newer = createSource({ ...given, oid: "a".repeat(40) }, { run: github(() => raw("from GitHub\n")), readText });
  assert.deepEqual(await newer.read("a b.txt"), { ok: true, text: "from GitHub\n" });
  assert.match(newer.message, /newer commit\. Press Refresh/);
  assert.equal(contents[0].find((arg) => arg.startsWith("repos/")), "repos/acme/pay/contents/a%20b.txt?ref=" + "a".repeat(40));
  assert.deepEqual([(await newer.grep(textArgs("x"))).local, (await newer.list()).all], [false, false]);
  const failed = createSource({ ...given, number: 99, oid: "b".repeat(40) }, { run: github(() => ({ code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" })), readText });
  assert.match((await failed.read("x")).message, /does not exist/);
  assert.match(failed.message, /^Git could not get the commit: /);
  same("a fetch that failed");

  // ---- No clone
  const alone = (answer, more = {}) => createSource({ ...given, clone: null, ...more }, { run: github(answer), readText });
  const old = (args) => (args.includes("--allow-escape-sequences") ? { code: 1, stdout: "", stderr: "unknown flag: --allow-escape-sequences" } : raw("old gh"));
  contents.length = 0;
  assert.equal((await alone(old, { host: "git.corp.com" }).read("é#?.txt")).text, "old gh");
  assert.deepEqual(contents[1], ["api", "-i", "--hostname", "git.corp.com", "-H", "Accept: application/vnd.github.raw", "repos/acme/pay/contents/%C3%A9%23%3F.txt?ref=" + oid]);
  assert.match((await alone(() => raw("a\0b")).read("x")).message, /binary/);
  assert.match((await alone(() => raw("x".repeat(MAX_FILE + 1))).read("x")).message, /larger/);
  const sized = async (text) => (await alone(() => raw(text)).read("x")).ok;
  for (const [full, name] of [["漢".repeat(349525) + "x", "three bytes"], ["é".repeat(MAX_FILE / 2), "two bytes"], ["😀".repeat(MAX_FILE / 4), "four bytes"]]) assert.deepEqual([await sized(full), await sized(full + "x")], [true, false], "the limit is in bytes, characters of " + name);
  assert.match((await alone(() => raw("\n".repeat(100001))).read("x")).message, /more than 100,000 lines/);
  assert.match((await alone(() => { throw new Error("timeout"); }).read("x")).message, /timeout/);
  // A file can have the same text as the answer for a folder: only the type of the answer tells.
  for (const listing of ["[{\"name\":\"auth\",\"path\":\"pkg/auth\",\"type\":\"dir\"}]", "{\"name\":\"lib\",\"type\":\"submodule\"}"]) {
    assert.deepEqual(await alone(() => raw(listing)).read("list.json"), { ok: true, text: listing });
    assert.deepEqual(await alone(() => answered("application/json", listing)).read("pkg"), { ok: false, message: "This is not a file." });
  }
  assert.deepEqual(await alone(() => raw("a\r\n\r\nContent-Type: application/json\r\n")).read("x"), { ok: true, text: "a\r\n\r\nContent-Type: application/json\r\n" }, "the text of a file is not a header");
  assert.equal((await alone(() => ({ code: 0, stdout: "no headers", stderr: "" })).read("x")).ok, false);
  assert.deepEqual(await alone(old).list(), { ok: true, all: false, paths: ["web/pay.ts"] });
  assert.match((await alone(old).grep(textArgs("x"))).message, /needs a local clone of acme\/pay/);
  for (const bad of ["HEAD", "", undefined, "--help"]) assert.equal((await alone(old, { oid: bad }).read("x")).ok, false, "oid " + bad);

  // ---- The files of the folder
  const folder = createSource({ target: "local:" + clone, clone, oid: null, changed: [] }, { run, readText });
  assert.deepEqual((await folder.list()).paths.sort(), ["dirty.txt", "main.txt"]);
  assert.equal((await folder.read("dirty.txt")).text, "not saved\n");
  assert.match((await folder.read("gone.txt")).message, /does not exist/);
  assert.equal((await folder.read("../outside.txt")).ok, false, "a file that exists, but not in the folder");
  const huge = createSource({ target: "local:/x", clone: "/x", oid: null, changed: [] }, { run: async () => ({ code: 0, stdout: "a\0".repeat(MAX_PATHS + 5), stderr: "" }), readText });
  const part = await huge.list();
  assert.deepEqual([part.paths.length, part.cut, (await folder.list()).cut], [MAX_PATHS, true, false]);
  put(clone, "dirty.txt", "x".repeat(MAX_FILE + 1));
  assert.match((await folder.read("dirty.txt")).message, /larger than 1 MiB/);
  put(clone, "dirty.txt", "not saved\n");
  assert.deepEqual(places(await found(textArgs("not saved"), folder)), ["dirty.txt:1"], "a file that git does not know");
  same("the folder");
  assert.equal(execFileSync("find", [root, "-name", "owned"]).toString(), "", "no text ran in a shell");

  const gone = createSource({ ...given, clone: join(root, "gone") }, { run: github(() => raw("x")), readText });
  assert.equal((await gone.read("x")).text, "x", "a clone that is gone: the file comes from GitHub");
  assert.ok(gone.message);
} finally { rmSync(root, { recursive: true, force: true }); }
console.log("source ok");
