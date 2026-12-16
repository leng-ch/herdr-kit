// Run: node paths.test.mjs
// The search over the file list, with its time for 50,000 paths.
import assert from "node:assert/strict";
import { indexPaths, filterPaths, MAX_ROWS } from "./paths.js";

const paths = (rows) => rows.map((row) => row.path);
const entries = indexPaths(["cmd/main.go", "email/email_sender.go", "payout/Sender.go", "payout/sender_test.go", "sender/doc.md", "web/resend.tsx", "web/resend.tsx"], ["web/resend.tsx"]);
assert.deepEqual(paths(filterPaths(entries, "send").rows), ["web/resend.tsx", "payout/Sender.go", "payout/sender_test.go", "email/email_sender.go", "sender/doc.md"], "changed first, then the start of a name, a name, a path");
assert.deepEqual(paths(filterPaths(entries, "payout TEST").rows), ["payout/sender_test.go"]);
assert.deepEqual(paths(filterPaths(entries, "payout/sen").rows), ["payout/Sender.go", "payout/sender_test.go"]);
assert.equal(filterPaths(entries, "").total, 6, "a path that is in the list two times counts one time");
assert.deepEqual(filterPaths(entries, "nothing"), { rows: [], total: 0 });

const many = indexPaths(Array.from({ length: 50000 }, (_x, n) => "services/module-" + (n % 400) + "/internal/some/folder/File_" + n + ".go"), ["services/module-3/internal/some/folder/File_40003.go"]);
let slowest = 0; // The best of ten runs: one run can wait for other programs.
for (const query of ["", "f", "file_4", "module-3 file", "no such file"]) {
  let best = Infinity;
  for (let run = 0; run < 10; run++) {
    const start = performance.now(), found = filterPaths(many, query);
    best = Math.min(best, performance.now() - start);
    assert.ok(found.rows.length <= MAX_ROWS);
  }
  slowest = Math.max(slowest, best);
}
assert.equal(filterPaths(many, "file_4").rows[0].path, "services/module-3/internal/some/folder/File_40003.go");
assert.equal(filterPaths(many, "").total, 50000);
assert.ok(slowest < 100, "the slowest filter of 50,000 paths took " + slowest + " ms");
console.log("paths ok, the slowest filter of 50,000 paths took " + slowest.toFixed(1) + " ms");
