import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createFolderActivity } from "../server/folder-activity.ts";
import { observeOwnWrites } from "../server/own-writes.ts";
import { scratchDir, importWithTempDataRoot, setEnv } from "./temp-root.ts";
const { dataDir, modules: api } = await importWithTempDataRoot(async () => ({
  state: await import("../server/main/state.ts"),
  ...await import("../server/first-run/folder-validation.ts"),
  ...await import("../server/fixed-crew/task-scratch.ts"),
  ...await import("../server/fixed-crew/task-scratch-cleanup.ts"),
  ...await import("../server/memory/publish.ts"),
  ...await import("../server/memory/checked-copy.ts"),
  ...await import("../server/memory/schema.ts"),
  ...await import("../server/settings/vault.ts"),
}));

const restoreRoot = setEnv({ CC_DATA_DIR: dataDir, CC_TEST_FORCE_PACKAGED: "1" });
after(restoreRoot);
api.state.setDataRoot(dataDir);

function fixture() {
  const folder = scratchDir(), data = scratchDir(), home = scratchDir();
  let now = Date.now();
  const activity = createFolderActivity({ env: {}, home, dataRoot: data, now: () => now });
  const events: string[] = [], attributed: string[] = [];
  const watch = fs.watch(folder, { recursive: true, persistent: false }, (_event, name) => events.push(String(name)));
  const stop = observeOwnWrites((path) => attributed.push(path));
  activity.watchFolders([folder]);
  return { folder, data, activity, attributed, events, advance: () => { now += 10001; },
    close: () => { stop(); watch.close(); activity.closeWatchers(); } };
}
async function nativeQuiet(f: ReturnType<typeof fixture>, label: string) {
  for (let n = 0; n < 160 && !f.events.length; n++) await sleep(25);
  assert.ok(f.events.length, `${label}: native events delivered`);
  await sleep(200);
  assert.deepEqual(f.activity.outside(f.folder), [], `${label}: native app mutations are quiet; events=${JSON.stringify(f.events)}; attributed=${JSON.stringify(f.attributed)}`);
}

test("first-run probe create and remove, including delayed retry, are attributed only after successful mutations", async () => {
  const f = fixture();
  const unlink = fs.unlinkSync;
  let failures = 3;
  fs.unlinkSync = ((path: fs.PathLike) => {
    if (String(path).includes(".command-center-setup-") && failures-- > 0) throw Object.assign(new Error("locked fixture"), { code: "EBUSY" });
    unlink(path);
  }) as any;
  syncBuiltinESMExports();
  try {
    assert.equal(api.validateFirstRunFolder(f.folder), f.folder);
    assert.equal(f.attributed.length, 2, "only successful creation registered before delayed removal");
    // Observe the delayed successful removal independently of its creation.
    await sleep(180);
    assert.equal(f.attributed.length, 4, "delayed successful removal registered");
    await nativeQuiet(f, "setup probe");
    assert.deepEqual(fs.readdirSync(f.folder), [], "probe removed");
  } finally { fs.unlinkSync = unlink; syncBuiltinESMExports(); f.close(); }
});

test("scratch allocation and cleanup attribute every created directory, file removal, and shared empty parent", async () => {
  const f = fixture();
  try {
    const row = await api.allocateTaskScratch(f.data, f.folder, "tab1", "run1", null);
    assert.equal(row.createdPaths.length, 6);
    for (const entry of row.createdPaths) assert.ok(f.attributed.includes(entry.path), `created directory registered: ${entry.path}`);
    await nativeQuiet(f, "scratch allocation");
    f.activity.closeWatchers();
    const file = join(row.evidence, "output.txt"); fs.writeFileSync(file, "worker output");
    await sleep(200); f.events.length = 0; f.attributed.length = 0;
    f.activity.watchFolders([f.folder]); f.advance();
    api.queueScratchCleanup(f.data, row, "finished fixture", true);
    api.retryScratchCleanup(f.data, "tab1");
    assert.equal(fs.existsSync(row.root), false, "real cleanup completed");
    assert.ok(f.attributed.includes(file), "scratch file removal registered");
    for (const entry of row.createdPaths) assert.ok(f.attributed.includes(entry.path), `directory removal registered: ${entry.path}`);
    await nativeQuiet(f, "scratch cleanup");
  } finally { f.close(); }
});

test("overlapping vault publication attributes parents, temporary creation/write, rename, cleanup, and checked removal", async () => {
  const f = fixture();
  try {
    const destination = join(f.folder, "vault", "notes", "resume.md");
    await api.publishFile(destination, "handover", () => {});
    assert.equal(fs.readFileSync(destination, "utf8"), "handover");
    for (const path of [join(f.folder, "vault"), join(f.folder, "vault", "notes"), destination]) {
      assert.ok(f.attributed.includes(path), `published path registered: ${path}`);
    }
    const temporary = f.attributed.filter((path) => path.endsWith(".tmp"));
    assert.equal(temporary.length, 3, "temporary create, write and rename-source registered");
    await nativeQuiet(f, "vault publication");
    f.advance(); f.events.length = 0; f.attributed.length = 0;
    assert.equal(api.removeIfUnchanged(destination, 1024, api.sha256("handover"), fs.unlinkSync), "removed");
    assert.deepEqual(f.attributed, [destination, join(f.folder, "vault", "notes")], "checked successful removal registered");
    await nativeQuiet(f, "checked removal");
    f.events.length = 0; f.attributed.length = 0;
    await assert.rejects(api.publishFile(destination, "fails", () => {}, { writeFileSync: () => { throw new Error("fixture disk failure"); } }), /fixture disk failure/);
    assert.equal(f.attributed.length, 4, "failed publication still attributes successful temporary create and cleanup");
    assert.equal(f.attributed[0], f.attributed[2]);
    await nativeQuiet(f, "temporary cleanup");
  } finally { f.close(); }
});

test("vault connection probe attributes create, immediate removal, and delayed removal independently", async () => {
  const f = fixture();
  try {
    assert.equal(api.checkVaultStatus(f.folder), "connected");
    assert.equal(f.attributed.length, 4, "probe create and immediate removal registered");
    await nativeQuiet(f, "vault probe");
    f.events.length = 0; f.attributed.length = 0;
    let fail = true;
    assert.equal(api.checkVaultStatus(f.folder, ((path: fs.PathLike) => {
      if (fail) { fail = false; throw new Error("fixture lock"); }
      fs.unlinkSync(path);
    }) as any), "connected");
    assert.equal(f.attributed.length, 2, "failed removal does not register");
    await sleep(180);
    assert.equal(f.attributed.length, 4, "delayed removal registered independently");
    await nativeQuiet(f, "delayed vault probe");
  } finally { f.close(); }
});
