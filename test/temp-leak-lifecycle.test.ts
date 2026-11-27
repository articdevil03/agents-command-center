import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scratchDir } from "./temp-root.ts";

// Real files in a private folder, real child processes. A child's own temp folder (TEMP, TMP, TMPDIR) is a subfolder of this file's scratch
// folder, so nothing here can touch the real temp folder, and the scratch folder removes whatever a child leaves.
const repo = fileURLToPath(new URL("..", import.meta.url));
const OWNED = pathToFileURL(join(repo, "test/owned-root.ts")).href;
const ISOLATION = pathToFileURL(join(repo, "test/pack-b-isolation.ts")).href;
const HEAD = `import { removeOwnedRoot, removeOwnedRootAtExit } from ${JSON.stringify(OWNED)};
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "pack-b-data-"));
writeFileSync(join(root, "first.json"), "{}");
const lateWrite = () => { mkdirSync(join(root, "config"), { recursive: true }); writeFileSync(join(root, "config", "late.json"), "{}"); };
console.log("ROOT=" + root);
`;

function privateTemp(): string {
  const folder = join(scratchDir("cc-tlc-"), "tmp");
  mkdirSync(folder);
  return folder;
}
function run(tmp: string, args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
  delete env.CC_DATA_DIR; delete env.NODE_TEST_CONTEXT; // a nested node --test must not behave as a child of this run
  return spawnSync(process.execPath, args, { env, encoding: "utf8", timeout: 90_000, windowsHide: true });
}
const runModule = (tmp: string, source: string) => run(tmp, ["--input-type=module", "-e", source]);
const rootOf = (stdout: string) => /^ROOT=(.+)$/m.exec(stdout)?.[1].trim() ?? assert.fail("the child did not print its root: " + stdout);

test("a late write after the cleanup is removed by the exit fallback (and without the fallback it would stay)", () => {
  const tmp = privateTemp();
  const control = runModule(tmp, HEAD + `removeOwnedRoot(root, true, "pack-b-data-", tmpdir(), 3); lateWrite();`);
  assert.equal(control.status, 0, control.stderr);
  const controlRoot = rootOf(control.stdout);
  assert.ok(existsSync(join(controlRoot, "config", "late.json")), "control: the late write really happened and nothing removed it");
  const fixed = runModule(tmp, HEAD + `removeOwnedRootAtExit(root, true, "pack-b-data-", tmpdir(), 3); removeOwnedRoot(root, true, "pack-b-data-", tmpdir(), 3); lateWrite();`);
  assert.equal(fixed.status, 0, fixed.stderr);
  const fixedRoot = rootOf(fixed.stdout);
  assert.equal(existsSync(fixedRoot), false, "the exit fallback removed the root a late writer re-created");
  assert.equal(existsSync(controlRoot), true, "only the control's own root is still there");
});

test("pack-b-isolation: a writer that runs after its cleanup hook leaves nothing in the temp folder", () => {
  const tmp = privateTemp();
  const fixture = join(tmp, "..", "late-writer.test.mjs");
  writeFileSync(fixture, `import ${JSON.stringify(ISOLATION)};
import { after } from "node:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = process.env.CC_DATA_DIR;
after(() => {
  writeFileSync(join(root, "..", "..", "state.txt"), existsSync(root) ? "present" : "removed"); // pack-b-isolation hook ran first
  mkdirSync(join(root, "config"), { recursive: true }); writeFileSync(join(root, "config", "first-run.json"), "{}");
});
`);
  const result = run(tmp, ["--test", fixture]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const left = readdirSync(tmp).filter((name) => !/^(node-compile-cache|chrome_)/.test(name));
  assert.deepEqual(left, [], "the data root re-created by the late writer was removed at exit");
  assert.equal(readFileSync(join(tmp, "..", "state.txt"), "utf8"), "removed", "the file's own cleanup hook already removed the root before the late writer ran");
});

test("a borrowed (not owned) root is never removed", () => {
  const tmp = privateTemp();
  const result = runModule(tmp, HEAD + `removeOwnedRootAtExit(root, false, "pack-b-data-", tmpdir(), 3); console.log("RET=" + removeOwnedRoot(root, false, "pack-b-data-", tmpdir(), 3));`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /RET=true/);
  assert.ok(existsSync(join(rootOf(result.stdout), "first.json")), "the borrowed root and its file are untouched");
});

test("a link inside the root is refused, reported with a failing exit code, and its target is untouched", () => {
  const tmp = privateTemp();
  const target = join(tmp, "..", "link-target");
  mkdirSync(target);
  writeFileSync(join(target, "precious.txt"), "keep");
  const result = runModule(tmp, HEAD + `mkdirSync(join(root, "inner")); symlinkSync(${JSON.stringify(target)}, join(root, "inner", "link"), "junction");
removeOwnedRootAtExit(root, true, "pack-b-data-", tmpdir(), 3); console.log("RET=" + removeOwnedRoot(root, true, "pack-b-data-", tmpdir(), 3));`);
  assert.notEqual(result.status, 0, "the child must fail");
  assert.match(result.stdout, /RET=false/);
  assert.match(result.stderr, /TEMP_CLEANUP_LEFTOVER: .*refusing linked entry/);
  assert.ok(existsSync(join(target, "precious.txt")), "the link's target was never followed");
  assert.ok(existsSync(join(rootOf(result.stdout), "inner", "link")), "the link itself was left in place");
});

test("a non-empty directory that cannot be proven ours is left in place and reported", () => {
  const tmp = privateTemp();
  const stranger = join(tmp, "not-a-data-root");
  const nested = join(tmp, "holder");
  mkdirSync(stranger); mkdirSync(nested);
  writeFileSync(join(stranger, "theirs.txt"), "x");
  const result = runModule(tmp, `import { removeOwnedRoot } from ${JSON.stringify(OWNED)};
import { tmpdir } from "node:os";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const deeper = join(${JSON.stringify(nested)}, "pack-b-data-deeper"); mkdirSync(deeper); writeFileSync(join(deeper, "x.txt"), "x");
console.log("WRONG_NAME=" + removeOwnedRoot(${JSON.stringify(stranger)}, true, "pack-b-data-", tmpdir(), 3));
console.log("NOT_DIRECT_CHILD=" + removeOwnedRoot(deeper, true, "pack-b-data-", tmpdir(), 3));`);
  assert.notEqual(result.status, 0, "the child must fail: a refusal is never silent");
  assert.match(result.stdout, /WRONG_NAME=false/);
  assert.match(result.stdout, /NOT_DIRECT_CHILD=false/);
  assert.equal((result.stderr.match(/TEMP_CLEANUP_LEFTOVER: .*not provably ours/g) ?? []).length, 2, result.stderr);
  assert.ok(existsSync(join(stranger, "theirs.txt")), "the stranger's file is still there");
  assert.ok(existsSync(join(nested, "pack-b-data-deeper", "x.txt")), "a prefixed folder that is not a direct child of the temp folder is still there");
});

// Handshake, no timers: the holder prints READY once it stands inside the root; the remover is preloaded with a hook on Atomics.wait, which the retry loop
// calls only BETWEEN attempts (after a failed one), so FIRST_ATTEMPT_FAILED means exactly "the first attempt has failed". Only then does the parent let the
// holder go (by closing its stdin). A remover that never retries never prints it, ends with RET=false, and the assertion below fails on that value.
const FIRST_FAILURE_HOOK = `import { writeSync } from "node:fs";
const wait = Atomics.wait;
Atomics.wait = (...args) => { writeSync(1, "FIRST_ATTEMPT_FAILED\\n"); return wait(...args); };`;
const lines = (child: ReturnType<typeof spawn>, onLine: (line: string) => void) => {
  let pending = "";
  child.stdout!.on("data", (chunk) => { pending += chunk; let at; while ((at = pending.indexOf("\n")) >= 0) { onLine(pending.slice(0, at).trim()); pending = pending.slice(at + 1); } });
};

test("a root held by another process until the first removal attempt has failed is still removed (bounded retry)", async () => {
  const tmp = privateTemp();
  const root = join(tmp, "pack-b-data-held");
  mkdirSync(root);
  const held = join(root, "held");
  mkdirSync(held);
  writeFileSync(join(held, "x.json"), "{}");
  const hook = join(tmp, "..", "first-failure-hook.mjs");
  writeFileSync(hook, FIRST_FAILURE_HOOK);
  // On Windows a process whose working folder is inside the root blocks its removal until that process ends.
  const holder = spawn(process.execPath, ["-e", "console.log('READY'); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));"], { cwd: held, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const ready = new Promise<void>((done) => lines(holder, (line) => { if (line === "READY") done(); }));
  const ended = new Promise<void>((done) => { holder.once("close", () => done()); });
  try {
    await ready;
    const env: NodeJS.ProcessEnv = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
    delete env.CC_DATA_DIR; delete env.NODE_TEST_CONTEXT;
    const remover = spawn(process.execPath, ["--import", pathToFileURL(hook).href, "--input-type=module", "-e", `import { removeOwnedRoot } from ${JSON.stringify(OWNED)};
import { tmpdir } from "node:os";
console.log("RET=" + removeOwnedRoot(${JSON.stringify(root)}, true, "pack-b-data-", tmpdir(), 40));`], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "", err = "", releasedAfterFailure = false;
    lines(remover, (line) => { out += line + "\n"; if (line === "FIRST_ATTEMPT_FAILED") { releasedAfterFailure = true; holder.stdin!.end(); } });
    remover.stderr!.on("data", (chunk) => { err += chunk; });
    const code = await new Promise<number | null>((done) => remover.once("close", done));
    holder.stdin!.end(); // a remover that never retried must not leave the holder waiting
    assert.equal(code, 0, err);
    assert.match(out, /RET=true/, "removed once the holder ended; output: " + out);
    assert.equal(releasedAfterFailure, true, "the holder was released only after the first attempt had failed");
    assert.equal(existsSync(root), false, "removed once the holder ended");
  } finally { holder.stdin!.end(); await ended; }
});

test("pack-b-isolation: a data root inherited from outside is borrowed and never removed", () => {
  const tmp = privateTemp();
  const borrowed = join(tmp, "borrowed-root");
  mkdirSync(borrowed);
  writeFileSync(join(borrowed, "mine.json"), "{}");
  const fixture = join(tmp, "..", "borrower.test.mjs");
  writeFileSync(fixture, `import ${JSON.stringify(ISOLATION)};\n`);
  const env: NodeJS.ProcessEnv = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, CC_DATA_DIR: borrowed };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--test", fixture], { env, encoding: "utf8", timeout: 90_000, windowsHide: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(join(borrowed, "mine.json")), "the borrowed root and its file are untouched");
});

// The 22 leaked folders of a full run: a fake CLI that preloads a test helper made a data root of its own (the server strips CC_DATA_DIR from the
// environment of the CLIs it starts) and the test killed it, so no exit hook ran. The child must borrow the test's root and make nothing.
test("pack-b-isolation: a hard-killed child of a test (CC_DATA_DIR stripped, as the server does) makes no data root of its own", () => {
  const tmp = privateTemp();
  const child = join(tmp, "..", "killed-child.mjs");
  writeFileSync(child, `import ${JSON.stringify(ISOLATION)};
process.stdout.write("CHILD_ROOT=" + process.env.CC_DATA_DIR + "\\n");
setInterval(() => {}, 1000);
`);
  const fixture = join(tmp, "..", "owner.test.mjs");
  writeFileSync(fixture, `import ${JSON.stringify(ISOLATION)};
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
const ownerRoot = process.env.CC_DATA_DIR;
test("owner", async () => {
  const env = { ...process.env }; delete env.CC_DATA_DIR; delete env.CC_TEST_FORCE_PACKAGED;
  const started = spawn(process.execPath, [${JSON.stringify(child)}], { env, stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  let out = ""; await new Promise((ready) => { started.stdout.on("data", (chunk) => { out += chunk; if (out.includes("\\n")) ready(); }); });
  started.kill(); // a hard kill: no exit hook of the child can run
  await new Promise((done) => started.once("close", done));
  console.log("OWNER_ROOT=" + ownerRoot); console.log(out.trim());
  assert.equal(out.trim(), "CHILD_ROOT=" + ownerRoot, "the child borrowed the owner's root");
});
`);
  const result = run(tmp, ["--test", fixture]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(readdirSync(tmp).filter((name) => !/^(node-compile-cache|chrome_)/.test(name)), [], "no data root is left in the temp folder: the child made none and the owner removed its own");
});

test("pack-b-isolation: a root named by the owner marker is borrowed only when it lies inside this process's own temp folder", () => {
  const tmp = privateTemp();
  const outside = join(tmp, "..", "marker-outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "mine.json"), "{}");
  const fixture = join(tmp, "..", "marker.test.mjs");
  writeFileSync(fixture, `import ${JSON.stringify(ISOLATION)};
import test from "node:test";
import assert from "node:assert/strict";
test("marker", () => { assert.notEqual(process.env.CC_DATA_DIR, ${JSON.stringify(outside)}, "a marker outside the temp folder is not a root to borrow"); });
`);
  const env: NodeJS.ProcessEnv = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, CC_TEST_OWNER_ROOT: outside };
  delete env.CC_DATA_DIR; delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--test", fixture], { env, encoding: "utf8", timeout: 90_000, windowsHide: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(join(outside, "mine.json")), "the outside folder and its file are untouched");
  assert.deepEqual(readdirSync(tmp).filter((name) => !/^(node-compile-cache|chrome_)/.test(name)), [], "the process made its own root and removed it");
});

// A marker is judged by its REAL path: a junction inside the private temp folder that points elsewhere makes <temp>/alias/app spell as "inside"
// while being a folder outside it (in the worst case the repo's own folder). A plain folder inside is still borrowed.
test("pack-b-isolation: a marker reached through a junction inside the temp folder is refused; a plain inside folder is still borrowed", () => {
  const tmp = privateTemp();
  const target = join(tmp, "..", "junction-target");
  mkdirSync(join(target, "app"), { recursive: true });
  writeFileSync(join(target, "app", "mine.json"), "{}");
  symlinkSync(target, join(tmp, "alias"), "junction");
  const plain = join(tmp, "plain-root");
  mkdirSync(plain);
  const fixture = join(tmp, "..", "junction.test.mjs");
  writeFileSync(fixture, `import ${JSON.stringify(ISOLATION)};
import test from "node:test";
test("marker", () => { console.log("DATA_DIR=" + process.env.CC_DATA_DIR); });
`);
  const dataDirFor = (marker: string): string => {
    const env: NodeJS.ProcessEnv = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, CC_TEST_OWNER_ROOT: marker };
    delete env.CC_DATA_DIR; delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test", fixture], { env, encoding: "utf8", timeout: 90_000, windowsHide: true });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return /DATA_DIR=(.+)/.exec(result.stdout)?.[1]?.trim() ?? "";
  };
  const viaJunction = dataDirFor(join(tmp, "alias", "app"));
  assert.ok(viaJunction.length > 0, "the fixture printed its data root");
  assert.ok(!/alias.app$/i.test(viaJunction) && !/junction-target/i.test(viaJunction), `a marker through a junction is not borrowed (got ${viaJunction})`);
  assert.ok(existsSync(join(target, "app", "mine.json")), "the junction's target is untouched");
  assert.equal(dataDirFor(plain).toLowerCase(), realpathSync.native(plain).toLowerCase(), "a plain folder inside the temp folder is borrowed");
  assert.ok(existsSync(plain), "the borrowed plain folder is not removed");
  assert.deepEqual(readdirSync(tmp).filter((name) => !/^(node-compile-cache|chrome_|alias$|plain-root$)/.test(name)), [], "the process made its own root and removed it");
});
