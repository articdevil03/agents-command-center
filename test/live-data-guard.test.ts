import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, utimesSync, symlinkSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { scratchDir } from "./temp-root.ts";
import { guardedRun, TEST_ARGUMENTS, liveSnapshot, compareLive, PROTECTED_LIVE } from "../scripts/live-data-guard.mjs";

test("live-data snapshot records a junction itself without traversing its target", () => {
  const root = scratchDir(), target = scratchDir(), link = join(root, "scratch");
  writeFileSync(join(target, "owner.txt"), "original"); symlinkSync(target, link, "junction");
  try {
    assert.doesNotThrow(() => liveSnapshot(root), "a watched junction must not abort snapshotting");
    const info = lstatSync(link, { bigint: true }), before = liveSnapshot(root);
    assert.deepEqual(before.scratch, { type: "link", size: String(info.size), mtime: String(info.mtimeNs) });
    assert.deepEqual(Object.keys(before), ["scratch"], "linked target is never walked");
    writeFileSync(join(target, "owner.txt"), "target changed");
    assert.deepEqual(liveSnapshot(root), before, "target bytes do not change link identity");
  } finally { unlinkSync(link); }
  assert.equal(readFileSync(join(target, "owner.txt"), "utf8"), "target changed", "removing the link keeps its target");
});

test("suite wrapper compares live files and preserves child failure", async () => {
  const root = scratchDir("b9-wrapped-"); mkdirSync(join(root, "config"));
  writeFileSync(join(root, "config/workspaces.json"), "before");
  assert.equal(await guardedRun(root, ["-e", "void 0"]), 0);
  assert.equal(await guardedRun(root, ["-e", "require('node:fs').writeFileSync('config/workspaces.json', 'changed')"]), 1);
  assert.equal(await guardedRun(root, ["-e", "process.exitCode = 3"]), 3);
});

for (const prefix of [".cc-test-", ".a3-"]) test(`suite wrapper fails on a new ${prefix} leftover`, async () => {
  const root = scratchDir("b9-leftover-");
  mkdirSync(join(root, "config")); writeFileSync(join(root, "package.json"), "{}");
  const existing = `${prefix}existing`, leftover = `${prefix}new`;
  mkdirSync(join(root, existing));
  assert.equal(await guardedRun(root, ["-e", "void 0"]), 0, "pre-existing entries are preserved");
  assert.equal(await guardedRun(root, ["-e", `require('node:fs').mkdirSync(${JSON.stringify(leftover)})`]), 1,
    `new ${prefix} test leftover must fail the guard`);
  assert.ok(compareLive({}, liveSnapshot(root)).includes(leftover), "leftover name is reported");
  assert.equal(existsSync(join(root, existing)), true);
});

test("test and verify retain crash preload and the live-data wrapper", () => {
  const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
  assert.equal(scripts.test, "node scripts/live-data-guard.mjs");
  assert.equal(scripts.verify, "node scripts/line-cap.mjs && node scripts/live-data-guard.mjs --verify");
  assert.deepEqual(TEST_ARGUMENTS, ["--import", "./test/crash-catcher-self.ts", "--test", "test/*.test.ts"]);
});

for (const action of ["unchanged", "changed", "new", "deleted", "mtime", "directory-mtime"] as const) {
  test(`runtime guard: ${action}`, () => {
    const root = scratchDir("b9-live-"), snapshot = join(tmpdir(), `b9-snapshot-${randomUUID()}.json`);
    for (const folder of ["config", "chats", "logs"]) mkdirSync(join(root, folder));
    const file = join(root, "config/workspaces.json"); writeFileSync(file, "before");
    const run = (mode: string) => spawnSync(process.execPath, ["scripts/live-data-guard.mjs", mode, "--root", root, "--snapshot", snapshot], { encoding: "utf8", timeout: 10_000 });
    try {
      const before = run("--before"); assert.equal(before.status, 0, before.stderr);
      if (action === "changed") writeFileSync(file, "changed");
      if (action === "new") writeFileSync(join(root, "logs/new.log"), "new");
      if (action === "deleted") unlinkSync(file);
      if (action === "mtime") utimesSync(file, 1, 1);
      if (action === "directory-mtime") utimesSync(join(root, "logs"), 1, 1);
      const after = run("--after"), unchanged = ["unchanged", "directory-mtime"].includes(action);
      assert.equal(after.status, unchanged ? 0 : 1, `${action}: ${after.stdout}${after.stderr}`);
      if (!unchanged) assert.match(after.stderr, action === "new" ? /logs\/new.log/ : /config\/workspaces.json/);
      assert.equal(existsSync(snapshot), false, "snapshot removed after comparison");
    } finally { if (existsSync(snapshot)) unlinkSync(snapshot); }
  });
}

for (const item of ["settings.json", "backups", "avatars", "scratch", "tasks", "executions"]) {
  test(`live-data guard watches appearance, size, mtime and deletion: ${item}`, () => {
    const root = scratchDir("b9-expanded-"), empty = liveSnapshot(root);
    const file = item === "settings.json" ? join(root, item) : join(root, item, "entry.json");
    if (item !== "settings.json") mkdirSync(join(root, item));
    writeFileSync(file, "one");
    const added = liveSnapshot(root);
    assert.ok(compareLive(empty, added).includes(item === "settings.json" ? item : `${item}/entry.json`), `${item}: appearance found`);
    writeFileSync(file, "larger");
    const resized = liveSnapshot(root); assert.equal(compareLive(added, resized).length, 1, `${item}: size change found`);
    utimesSync(file, 1, 1);
    const retimed = liveSnapshot(root); assert.equal(compareLive(resized, retimed).length, 1, `${item}: mtime change found`);
    unlinkSync(file);
    assert.equal(compareLive(retimed, liveSnapshot(root)).length, 1, `${item}: deletion found`);
  });
}

test("the Memory data folder config/memory is protected: a file written there is found, and it is named in the guard's own list", () => {
  assert.ok(PROTECTED_LIVE.includes("config/memory"), "config/memory must be in the protected list");
  const root = scratchDir("mm0-memory-"), empty = liveSnapshot(root);
  mkdirSync(join(root, "config/memory"), { recursive: true });
  const file = join(root, "config/memory/entry.md");
  writeFileSync(file, "one");
  const added = liveSnapshot(root);
  assert.ok(compareLive(empty, added).includes("config/memory/entry.md"), "a new memory file is found");
  writeFileSync(file, "larger");
  assert.equal(compareLive(added, liveSnapshot(root)).length, 1, "a memory file change is found");
  unlinkSync(file);
  assert.ok(compareLive(added, liveSnapshot(root)).includes("config/memory/entry.md"), "a memory file deletion is found");
});

test("the guard's own list holds every live folder the suite wrapper reports", () => {
  assert.deepEqual(PROTECTED_LIVE, ["config", "config/memory", "chats", "logs", "settings.json", "backups", "avatars", "scratch", "tasks", "executions"]);
});
