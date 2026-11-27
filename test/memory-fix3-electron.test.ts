import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { open as realOpen, unlink as realUnlink, lstat as realLstat } from "node:fs/promises";
import { join } from "node:path";
import { createMemoryExportFlow } from "../electron/memory-export.js";
import { scratchDir } from "./temp-root.ts";

// Fix round 2, G10: when cleanup cannot even look at the partial file (its identity lookup fails), the message says exactly that and does not blame someone else.
const ORIGIN = "http://127.0.0.1:51234", KEY = "k".repeat(64);
const ZIP = Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(40, 7)]);

function rig(lstat: (path: string, call: number) => Promise<any>) {
  const dir = scratchDir("cc-mm3-electron-lookup-");
  const frame = { frameTreeNodeId: 1, url: `${ORIGIN}/` }, contents = { mainFrame: frame };
  let lookups = 0;
  const deps = {
    window: { webContents: contents, isDestroyed: () => false }, appOrigin: ORIGIN, appKey: KEY, now: () => new Date(2026, 10, 26, 9, 5),
    fetch: async () => ({ ok: true, arrayBuffer: async () => ZIP.buffer.slice(ZIP.byteOffset, ZIP.byteOffset + ZIP.length) }),
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: join(dir, "lookup.zip") }) },
    // No stat on the handle: the identity is taken from the path right after creation (lookup 1), and again in cleanup (lookup 2).
    open: async (path: string, flag: string) => { const handle = await realOpen(path, flag); return { writeFile: async () => { throw Object.assign(new Error("disk problem"), { code: "EIO" }); }, sync: async () => {}, close: () => handle.close() }; },
    unlink: async (path: string) => realUnlink(path),
    lstat: (path: string) => lstat(path, ++lookups),
  };
  return { dir, deps, flow: createMemoryExportFlow(() => deps), own: () => ({ sender: contents, senderFrame: frame }), files: () => readdirSync(dir).sort() };
}

test("MM fix3 G10: a cleanup lookup that fails (permission denied) says it could not check the file and a partial file may remain, never that something else changed it", async () => {
  const r = rig(async (path, call) => { if (call === 1) return realLstat(path); throw Object.assign(new Error("EPERM: operation not permitted, lstat 'C:\private\lookup.zip'"), { code: "EPERM" }); });
  const result = await r.flow(r.own(), { all: true });
  assert.equal(result.ok, false);
  assert.match(result.reason, /could not be saved\. The file could not be checked, so a partial file named lookup\.zip may remain\./);
  assert.equal(/changed by something else|left alone/.test(result.reason), false, "no false claim about someone else");
  assert.equal(/[\/]/.test(result.reason), false, "the name only, never a path");
  assert.deepEqual(r.files(), ["lookup.zip"], "the file was not removed (its identity could not be shown)");
  await realUnlink(join(r.dir, "lookup.zip"));
});
test("MM fix3 G10: control: a file that really was replaced keeps its own message, and a missing file keeps its own", async () => {
  const replaced = rig(async (path, call) => { const info = await realLstat(path); return call === 1 ? info : { dev: info.dev, ino: info.ino + 1, birthtimeMs: info.birthtimeMs + 1 }; });
  assert.match((await replaced.flow(replaced.own(), { all: true })).reason, /changed by something else, so it was left alone/);
  await realUnlink(join(replaced.dir, "lookup.zip"));
  const gone = rig(async (path, call) => { if (call === 1) return realLstat(path); throw Object.assign(new Error("gone"), { code: "ENOENT" }); });
  assert.match((await gone.flow(gone.own(), { all: true })).reason, /No file was left behind/);
  assert.equal(existsSync(join(gone.dir, "lookup.zip")), true, "(the fake lookup said gone; the real file is removed by this test)");
  await realUnlink(join(gone.dir, "lookup.zip"));
});
