import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scratchDir } from "./temp-root.ts";
import { guardedRun } from "../scripts/live-data-guard.mjs";
import { isForeignToolEntry, waitForQuiescence } from "../scripts/test-temp-guard.mjs";

// The guard (scripts/test-temp-guard.mjs) is run for real, as a child, with ITS temp folder pointed at a subfolder of this file's scratch folder,
// so the private root it makes (cc-guard-*) lands where this test can look, and nothing here touches the real temp folder.
const repo = fileURLToPath(new URL("..", import.meta.url));
const GUARD = join(repo, "scripts", "test-temp-guard.mjs");

function setup() {
  const base = scratchDir("cc-tlg-");
  const tmp = join(base, "tmp");
  mkdirSync(tmp);
  return { base, tmp };
}
function guard(tmp: string, childSource: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
  delete env.CC_DATA_DIR; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [GUARD, "--", "-e", childSource], { env, encoding: "utf8", timeout: 90_000, windowsHide: true });
}
const guardFolders = (tmp: string) => readdirSync(tmp).filter((name) => name.startsWith("cc-guard-"));
const plant = (name: string) => `require("node:fs").writeFileSync(require("node:path").join(require("node:os").tmpdir(), ${JSON.stringify(name)}), "x")`;

test("a child that leaves nothing: exit 0, and the private root is gone", () => {
  const { tmp } = setup();
  const result = guard(tmp, "void 0");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(guardFolders(tmp), []);
});

test("a planted file with any name fails the run, is named in the output, and the root is still removed", () => {
  const { tmp } = setup();
  for (const name of ["whatever.bin", "cc-thing.tmp", "plain"]) {
    const result = guard(tmp, plant(name));
    assert.notEqual(result.status, 0, `${name}: a leftover must fail the run`);
    assert.match(result.stderr, /TEST_TEMP_LEAK/);
    assert.ok(result.stderr.split("\n").some((line) => line.trim().endsWith(name) && line.includes("cc-guard-")), `${name} is named with its full path: ${result.stderr}`);
    assert.deepEqual(guardFolders(tmp), [], `${name}: the private root is removed afterwards`);
  }
});

test("the child's own failure stays a failure, with or without a leftover", () => {
  const { tmp } = setup();
  assert.equal(guard(tmp, "process.exitCode = 3").status, 3);
  assert.equal(guard(tmp, plant("left.bin") + "; process.exitCode = 3").status, 3);
  assert.deepEqual(guardFolders(tmp), []);
});

test("the child receives the private folder as TEMP, TMP, TMPDIR and os.tmpdir()", () => {
  const { tmp } = setup();
  const result = guard(tmp, `const e = process.env; console.log("SEEN=" + JSON.stringify([require("node:os").tmpdir(), e.TEMP, e.TMP, e.TMPDIR]))`);
  assert.equal(result.status, 0, result.stderr);
  const seen = JSON.parse(/^SEEN=(.+)$/m.exec(result.stdout)?.[1] ?? assert.fail("child output missing: " + result.stdout)) as string[];
  assert.equal(seen.length, 4);
  assert.equal(new Set(seen.map((value) => value.toLowerCase())).size, 1, "all four name the same folder: " + seen.join(" | "));
  assert.ok(seen[0].toLowerCase().startsWith(join(tmp, "cc-guard-").toLowerCase()), "it is a fresh cc-guard-* folder inside the guard's own temp folder");
});

test("foreign tool entries alone are not a leak, a look-alike is", () => {
  const { tmp } = setup();
  const make = (names: string[]) => names.map((name) => `require("node:fs").mkdirSync(require("node:path").join(require("node:os").tmpdir(), ${JSON.stringify(name)}))`).join(";");
  const foreign = guard(tmp, make(["node-compile-cache", "chrome_chrome_Unpacker_BeginUnzipping1_2", "chrome_chrome_url_fetcher_3_4"]));
  assert.equal(foreign.status, 0, foreign.stderr);
  assert.deepEqual(guardFolders(tmp), [], "even a run with only foreign entries removes its private root");
  const lookAlike = guard(tmp, make(["chrome_other_thing"]));
  assert.notEqual(lookAlike.status, 0);
  assert.match(lookAlike.stderr, /chrome_other_thing/);
});

test("a folder that is not the guard's own is untouched, even when a link inside the private root points at it", () => {
  const { base, tmp } = setup();
  const sentinel = join(base, "sentinel");
  mkdirSync(sentinel);
  writeFileSync(join(sentinel, "keep.txt"), "keep");
  const link = `require("node:fs").symlinkSync(${JSON.stringify(sentinel)}, require("node:path").join(require("node:os").tmpdir(), "pointer"), "junction")`;
  const result = guard(tmp, link);
  assert.notEqual(result.status, 0, "the link is a leftover");
  assert.ok(existsSync(join(sentinel, "keep.txt")), "the link was removed as an object, never followed");
  assert.deepEqual(guardFolders(tmp), []);
  assert.ok(existsSync(tmp), "the guard's own temp folder (outside the private root) is untouched");
});

test("the npm test path (guardedRun) fails a run that leaves a file in its private temp folder, and passes a clean one", async () => {
  const { base } = setup();
  const root = join(base, "app-root");
  mkdirSync(root);
  assert.equal(await guardedRun(root, ["-e", "void 0"]), 0);
  assert.equal(await guardedRun(root, ["-e", plant("left-by-a-test.bin")]), 1, "the leftover fails the run although the child exited 0");
  assert.equal(await guardedRun(root, ["-e", "process.exitCode = 3"]), 3);
});

test("exact foreign shapes only: the three real names pass, look-alikes are leaks (listing and a real guard run)", () => {
  for (const name of ["node-compile-cache", "chrome_chrome_Unpacker_BeginUnzipping19436_337599522", "chrome_chrome_url_fetcher_3_4"]) assert.equal(isForeignToolEntry(name), true, name);
  const lookAlikes = ["node-compile-cache-test-leak", "node-compile-cache2", "chrome_test_Unpacker_leftover", "chrome_chrome_Unpacker_BeginUnzipping12_34x", "chrome_chrome_Unpacker_BeginUnzipping_1_2",
    "chrome_chrome_url_fetcher_3_4_extra", "chrome_chrome_url_fetcher_x_4", "xchrome_chrome_url_fetcher_3_4"];
  for (const name of lookAlikes) assert.equal(isForeignToolEntry(name), false, name + " must be a leak");
  const { tmp } = setup();
  const make = (names: string[]) => names.map((name) => `require("node:fs").mkdirSync(require("node:path").join(require("node:os").tmpdir(), ${JSON.stringify(name)}))`).join(";");
  const result = guard(tmp, make(["node-compile-cache-test-leak", "chrome_test_Unpacker_leftover"]));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /node-compile-cache-test-leak/);
  assert.match(result.stderr, /chrome_test_Unpacker_leftover/);
});

test("a writer that appears 1 second after the child exits is caught (and reported as late)", () => {
  const { tmp } = setup();
  // The child starts a detached grandchild and ends at once; the grandchild writes into the private temp folder one second later.
  const grandchild = `setTimeout(() => require("node:fs").writeFileSync(require("node:path").join(require("node:os").tmpdir(), "late-writer.bin"), "x"), 1000)`;
  const child = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { detached: true, stdio: "ignore", windowsHide: true }).unref()`;
  const result = guard(tmp, child);
  assert.notEqual(result.status, 0, "the late file is a leftover: " + result.stdout + result.stderr);
  assert.match(result.stderr, /TEST_TEMP_LATE/);
  assert.ok(result.stderr.split("\n").some((line) => line.trim().endsWith("late-writer.bin") && line.includes("cc-guard-")), "the late file is named with its full path: " + result.stderr);
  assert.match(result.stderr, /TEST_TEMP_LEAK/);
  assert.deepEqual(guardFolders(tmp), [], "the private root is still removed");
});

test("quiescence: a quiet folder returns at once, a late entry is listed, a writer that never stops is given up on at the cap", async () => {
  const { base } = setup();
  const quiet = join(base, "quiet"); mkdirSync(quiet);
  const t0 = Date.now();
  assert.deepEqual((await waitForQuiescence(quiet, { quietMs: 200, pollMs: 50, maxMs: 5000 })).late, []);
  assert.ok(Date.now() - t0 < 2000, "a quiet folder is not waited on for the cap");
  const late = join(base, "late"); mkdirSync(late);
  setTimeout(() => writeFileSync(join(late, "later.bin"), "x"), 150);
  assert.deepEqual((await waitForQuiescence(late, { quietMs: 400, pollMs: 50, maxMs: 5000 })).late, [join(late, "later.bin")]);
  const busy = join(base, "busy"); mkdirSync(busy);
  let n = 0; const timer = setInterval(() => writeFileSync(join(busy, `w${n++}.bin`), "x"), 40);
  const t1 = Date.now();
  try { const result = await waitForQuiescence(busy, { quietMs: 300, pollMs: 50, maxMs: 900 }); assert.ok(result.late.length > 3, "entries written during the wait are reported"); }
  finally { clearInterval(timer); }
  const spent = Date.now() - t1;
  assert.ok(spent >= 800 && spent < 3000, `the wait gave up at the cap (${spent} ms), not earlier and not never`);
});
