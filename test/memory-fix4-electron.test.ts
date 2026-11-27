import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { open as realOpen, unlink as realUnlink, lstat as realLstat } from "node:fs/promises";
import { join } from "node:path";
import { createMemoryExportFlow } from "../electron/memory-export.js";
import { scratchDir } from "./temp-root.ts";

// Fix round 3, H7: cleanup removes the partial file only while it is provably the one this call created, checked again immediately before the unlink,
// with the handle still open; and a file whose identity was never taken is never blamed on "something else".
const ORIGIN = "http://127.0.0.1:51234", KEY = "k".repeat(64);
const ZIP = Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(40, 7)]);
type Lstat = (path: string, call: number) => Promise<any>;

function rig(lstat: Lstat, options: { stat?: boolean } = {}) {
  const dir = scratchDir("cc-mm4-electron-");
  const frame = { frameTreeNodeId: 1, url: `${ORIGIN}/` }, contents = { mainFrame: frame };
  const events: string[] = []; let lookups = 0;
  const deps = {
    window: { webContents: contents, isDestroyed: () => false }, appOrigin: ORIGIN, appKey: KEY, now: () => new Date(2026, 10, 26, 9, 5),
    fetch: async () => ({ ok: true, arrayBuffer: async () => ZIP.buffer.slice(ZIP.byteOffset, ZIP.byteOffset + ZIP.length) }),
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: join(dir, "partial.zip") }) },
    open: async (path: string, flag: string) => {
      const handle = await realOpen(path, flag);
      return { writeFile: async () => { throw Object.assign(new Error("disk problem"), { code: "EIO" }); }, sync: async () => {}, close: async () => { events.push("close"); await handle.close(); },
        ...(options.stat ? { stat: () => handle.stat() } : {}) };
    },
    unlink: async (path: string) => { events.push("unlink"); return realUnlink(path); },
    lstat: (path: string) => { events.push("lookup"); return lstat(path, ++lookups); },
  };
  return { dir, deps, flow: createMemoryExportFlow(() => deps), own: () => ({ sender: contents, senderFrame: frame }), files: () => readdirSync(dir).sort(), events };
}
// The same file as before on every lookup except the ones named in `swapAt`, which answer as if another file had been put at the path.
const swapped = (swapAt: number[]): Lstat => async (path, call) => { const info = await realLstat(path); return swapAt.includes(call) ? { dev: info.dev, ino: info.ino + 1, birthtimeMs: info.birthtimeMs + 1 } : info; };
const unlinks = (events: string[]) => events.filter((name) => name === "unlink").length;

for (const [label, stat, swapAt] of [["no handle stat: lookups are creation, cleanup, last check", false, [3]], ["with a handle stat: the last check is against what the open handle holds", true, [2]]] as const) {
  test(`MM fix4 H7a: a file swapped in after the cleanup lookup and before the unlink is NOT deleted (${label})`, async () => {
    const r = rig(swapped([...swapAt]), { stat: stat });
    const result = await r.flow(r.own(), { all: true });
    assert.equal(result.ok, false);
    assert.match(result.reason, /could not be saved\. The file at that path was changed by something else, so it was left alone\./);
    assert.equal(unlinks(r.events), 0, "unlink was never called");
    assert.deepEqual(r.files(), ["partial.zip"], "the swapped file is still there");
    await realUnlink(join(r.dir, "partial.zip"));
  });
}
test("MM fix4 H7a: control: an unchanged partial file is removed, and the handle is still open when the unlink happens", async () => {
  const r = rig(swapped([]), { stat: true });
  const result = await r.flow(r.own(), { all: true });
  assert.match(result.reason, /could not be saved\. No file was left behind\./);
  assert.equal(existsSync(join(r.dir, "partial.zip")), false, "removed");
  assert.ok(r.events.indexOf("unlink") !== -1 && r.events.indexOf("close") > r.events.indexOf("unlink"), `the handle closed only after the unlink: ${r.events.join(",")}`);
  assert.equal(unlinks(r.events), 1);
});
test("MM fix4 H7b: when the file's identity could not be taken at creation, a later successful lookup says it could not be checked and a partial file may remain, never that something else changed it", async () => {
  const r = rig(async (path, call) => { if (call === 1) throw Object.assign(new Error("EPERM: operation not permitted, lstat 'C:\\private\\partial.zip'"), { code: "EPERM" }); return realLstat(path); });
  const result = await r.flow(r.own(), { all: true });
  assert.equal(result.ok, false);
  assert.match(result.reason, /could not be saved\. The file could not be checked, so a partial file named partial\.zip may remain\./);
  assert.equal(/changed by something else|left alone/.test(result.reason), false, "no false claim about someone else");
  assert.equal(/[\\/]/.test(result.reason), false, "the name only, never a path");
  assert.equal(unlinks(r.events), 0, "nothing was removed"); assert.deepEqual(r.files(), ["partial.zip"]);
  await realUnlink(join(r.dir, "partial.zip"));
});
