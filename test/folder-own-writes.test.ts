import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { createOwnWrites, noteOwnWrite } from "../server/own-writes.ts";
import { createFolderActivity, FILES_CHANGED_KEY } from "../server/folder-activity.ts";
import { scratchDir } from "./temp-root.ts";

test("empty and expired registries never resolve a path", () => {
  let now = 0, resolved = 0;
  const registry = createOwnWrites(() => now), folder = scratchDir();
  const original = fs.realpathSync.native;
  fs.realpathSync.native = ((...args: Parameters<typeof original>) => { resolved++; return original(...args); }) as typeof original;
  try {
    assert.equal(registry.matches(folder), false);
    assert.equal(resolved, 0, "empty registry skips the native resolver");
    registry.note(folder); resolved = 0; now = 10000;
    assert.equal(registry.matches(folder), false);
    assert.equal(resolved, 0, "pruning the last lease skips the native resolver");
  } finally { fs.realpathSync.native = original; }
});

test("exact path leases retain repeated events, expire, and resolve missing paths through junction parents", () => {
  let now = 100;
  const registry = createOwnWrites(() => now), folder = scratchDir();
  const path = join(folder, "mine.txt"), sibling = join(folder, "other.txt");
  registry.note(path);
  assert.equal(registry.matches(path), true, "own exact path matches");
  assert.equal(registry.matches(path), true, "a second notification is still owned");
  assert.equal(registry.matches(sibling), false, "a sibling is outside");
  assert.equal(registry.matches(folder), false, "the parent is outside");
  assert.equal(registry.matches(join(path, "child")), false, "a child is outside");
  now += 9999;
  assert.equal(registry.matches(path), true, "lease lasts ten seconds");
  now++;
  assert.equal(registry.matches(path), false, "lease expires at ten seconds");
  registry.note(path); now += 10001; registry.note(sibling);
  assert.equal(registry.matches(path), false, "registration prunes older entries");
  const target = scratchDir(), alias = join(folder, "alias");
  fs.symlinkSync(target, alias, "junction");
  registry.note(join(alias, "not-created", "file"));
  assert.equal(registry.matches(join(target, "not-created", "file")), true, "existing parent aliases compare equally");
  if (process.platform === "win32") assert.equal(registry.matches(join(alias.toUpperCase(), "NOT-CREATED", "FILE")), true);
});

test("watcher attribution is exact, conservative without a filename, and cannot erase prior outside activity", () => {
  const original = fs.watch;
  const callbacks = new Map<string, (event: string, name: string | Buffer | null) => void>();
  fs.watch = ((folder: string, _options: unknown, callback: any) => {
    callbacks.set(folder, callback);
    return Object.assign(new EventEmitter(), { unref() {}, close() {} });
  }) as any;
  syncBuiltinESMExports();
  const folder = scratchDir(), child = join(folder, "child"), sibling = join(folder, "sibling");
  fs.mkdirSync(child); fs.mkdirSync(sibling);
  let now = Date.now();
  const activity = createFolderActivity({ env: {}, home: scratchDir(), dataRoot: scratchDir(), now: () => now });
  try {
    activity.watchFolders([folder, child, sibling]);
    const emit = (root: string, name: string | Buffer | null) => callbacks.get(root)!("change", name);
    const mine = join(child, "mine");
    noteOwnWrite(mine);
    emit(folder, join("child", "mine")); emit(child, Buffer.from("mine")); emit(child, "mine");
    assert.deepEqual(activity.outside(folder), [], "parent suppresses only the exact changed path");
    assert.deepEqual(activity.outside(child), [], "repeated own events remain quiet");
    emit(sibling, "mine");
    assert.equal(activity.outside(sibling)[0]?.sessionKey, FILES_CHANGED_KEY, "sibling watcher remains observable");
    emit(child, "other");
    const prior = activity.outside(child);
    assert.equal(prior[0]?.sessionKey, FILES_CHANGED_KEY, "different file warns during lease");
    now++; activity.noteOwnWrite(join(child, "other"));
    assert.deepEqual(activity.outside(child), prior, "registration never clears a previous outsider");
    emit(folder, null);
    assert.equal(activity.outside(folder)[0]?.sessionKey, FILES_CHANGED_KEY, "unidentified events remain conservative");
    activity.watchFolders([]); activity.watchFolders([child]);
    now += 10001; emit(child, "mine");
    assert.equal(activity.outside(child)[0]?.sessionKey, FILES_CHANGED_KEY, "same path after expiry warns");
    activity.noteOwnWrite(mine);
    activity.closeWatchers();
    noteOwnWrite(join(child, "after-close"));
    activity.watchFolders([child]); emit(child, "mine");
    assert.equal(activity.outside(child)[0]?.sessionKey, FILES_CHANGED_KEY, "close clears a previously registered lease");
    activity.watchFolders([]); activity.watchFolders([child]); emit(child, "after-close");
    assert.equal(activity.outside(child)[0]?.sessionKey, FILES_CHANGED_KEY, "closed subscription cannot register a new suppressing lease");
  } finally { activity.closeWatchers(); fs.watch = original; syncBuiltinESMExports(); }
});

test("agent-covered watcher events skip exact-path resolution", () => {
  const originalWatch = fs.watch, originalResolve = fs.realpathSync.native;
  let onChange: (event: string, name: string) => void, resolved = 0;
  fs.watch = ((_folder: string, _options: unknown, callback: any) => {
    onChange = callback;
    return Object.assign(new EventEmitter(), { unref() {}, close() {} });
  }) as any;
  syncBuiltinESMExports();
  const folder = scratchDir();
  const activity = createFolderActivity({ env: {}, home: scratchDir(), dataRoot: scratchDir() });
  try {
    activity.watchFolders([folder]); activity.noteOwnWrite(join(folder, "mine")); activity.beginOwn(folder);
    fs.realpathSync.native = ((...args: Parameters<typeof originalResolve>) => { resolved++; return originalResolve(...args); }) as typeof originalResolve;
    onChange!("change", "mine");
    assert.deepEqual(activity.outside(folder), [], "covered event records no warning");
    assert.equal(resolved, 0, "covered watcher event skips attribution resolution");
  } finally { activity.closeWatchers(); fs.watch = originalWatch; fs.realpathSync.native = originalResolve; syncBuiltinESMExports(); }
});

test("disabled activity does not watch, attribute, or write", () => {
  const folder = scratchDir();
  const activity = createFolderActivity({ env: {}, home: null, dataRoot: folder });
  activity.noteOwnWrite("a path that need not exist"); activity.watchFolders([folder]);
  noteOwnWrite(join(folder, "none"));
  assert.equal(activity.watchedCount(), 0);
  assert.deepEqual(activity.outside(folder), []);
  assert.deepEqual(fs.readdirSync(folder), []);
  activity.closeWatchers();
});
