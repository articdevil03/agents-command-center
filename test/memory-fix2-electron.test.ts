import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryExportFlow } from "../electron/memory-export.js";

// F21: the failure cleanup removes only the file THIS flow created. A fake file system swaps what the path points at before the cleanup runs.
// No real file, dialog or window is used.
const ORIGIN = "http://127.0.0.1:51234", KEY = "k".repeat(64), PATH = "C:/scratch/half.zip";
const ZIP = Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(40, 7)]);
const CREATED = { dev: 1, ino: 10, birthtimeMs: 5 };

function run(lstat: (path: string) => Promise<unknown>, extra: { handleStat?: boolean } = {}) {
  const frame = { frameTreeNodeId: 1, url: `${ORIGIN}/` }, contents = { mainFrame: frame };
  const win = { webContents: contents, isDestroyed: () => false };
  const calls = { unlink: [] as string[], lstat: [] as string[] };
  const handle = { ...(extra.handleStat === false ? {} : { stat: async () => CREATED }), writeFile: async () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); }, sync: async () => {}, close: async () => {} };
  const deps = { window: win, appOrigin: ORIGIN, appKey: KEY, now: () => new Date(2026, 10, 26),
    fetch: async () => ({ ok: true, arrayBuffer: async () => ZIP.buffer.slice(ZIP.byteOffset, ZIP.byteOffset + ZIP.length), headers: new Headers() }),
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: PATH }) },
    open: async () => handle, unlink: async (path: string) => { calls.unlink.push(path); }, lstat: async (path: string) => { calls.lstat.push(path); return lstat(path); } };
  return { calls, result: createMemoryExportFlow(() => deps)({ sender: contents, senderFrame: frame }, { tab: "alpha-dev" }) };
}

test("MM fix2 F21: a path that now points at something else is never deleted, and the page is told", async () => {
  const r = run(async () => ({ dev: 1, ino: 99, birthtimeMs: 7 })), result = await r.result;
  assert.equal(result.ok, false);
  assert.deepEqual(r.calls.unlink, [], "the file at the path is not the one this flow created, so it is left alone");
  assert.match(result.reason, /could not be saved: the disk is full\. The file at that path was changed by something else, so it was left alone\./);
});

test("MM fix2 F21: a symlink or another file with the same index but a new creation time is also left alone", async () => {
  const r = run(async () => ({ dev: 1, ino: 10, birthtimeMs: 6 })), result = await r.result;
  assert.deepEqual(r.calls.unlink, []); assert.match(result.reason, /changed by something else/);
});

test("MM fix2 F21: the file this flow created is still removed, and a file that is already gone needs no removal", async () => {
  const same = run(async () => ({ ...CREATED })), result = await same.result;
  assert.deepEqual(same.calls.unlink, [PATH], "the created file is removed");
  assert.match(result.reason, /No file was left behind/);
  const gone = run(async () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); }), goneResult = await gone.result;
  assert.deepEqual(gone.calls.unlink, []); assert.match(goneResult.reason, /No file was left behind/);
});

test("MM fix2 F21: with no handle identity the path's identity right after creation is used", async () => {
  let call = 0;
  const r = run(async () => (++call === 1 ? CREATED : { dev: 1, ino: 77, birthtimeMs: 9 }), { handleStat: false }), result = await r.result;
  assert.deepEqual(r.calls.unlink, [], "swapped after creation: left alone"); assert.match(result.reason, /changed by something else/);
});
