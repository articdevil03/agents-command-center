import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { open as realOpen } from "node:fs/promises";
import { join } from "node:path";
import { createMemoryExportFlow } from "../electron/memory-export.js";
import { scratchDir } from "./temp-root.ts";

// Fix round 8, U3: a failed export tells the owner in plain words: no system code, no path.
const ORIGIN = "http://127.0.0.1:51234", KEY = "k".repeat(64);
const ZIP = Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(40, 7)]);
const SECRET_PATH = ["C:", "Users"].join("") + "private-ownerDocumentsexport.zip";
const PLAIN = /[\/]|\bC:|private-owner|\bE[A-Z]{3,6}\b|\([A-Z]{4,}\)/;

function rig(fail: (stage: "open" | "write") => Error | null) {
  const dir = scratchDir("cc-mm10-export-");
  const frame = { frameTreeNodeId: 1, url: `${ORIGIN}/` }, contents = { mainFrame: frame };
  const deps = {
    window: { webContents: contents, isDestroyed: () => false }, appOrigin: ORIGIN, appKey: KEY, now: () => new Date(2026, 10, 26, 9, 5),
    fetch: async () => ({ ok: true, arrayBuffer: async () => ZIP.buffer.slice(ZIP.byteOffset, ZIP.byteOffset + ZIP.length) }),
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: join(dir, "out.zip") }) },
    open: async (path: string, flag: string) => {
      const opening = fail("open"); if (opening) throw opening;
      const handle = await realOpen(path, flag);
      return { writeFile: async () => { const writing = fail("write"); if (writing) throw writing; }, sync: async () => {}, close: () => handle.close() };
    },
    unlink: async (path: string) => unlinkSync(path),
    lstat: async (path: string) => (await import("node:fs/promises")).lstat(path),
  };
  const clean = () => { for (const name of readdirSync(dir)) unlinkSync(join(dir, name)); rmdirSync(dir); };
  return { deps, flow: createMemoryExportFlow(() => deps), own: () => ({ sender: contents, senderFrame: frame }), clean };
}
const failure = (code: string | undefined) => Object.assign(new Error(`${code ?? "weird"}: failure at '${SECRET_PATH}'`), code ? { code } : {});
const CASES: Array<[string | undefined, RegExp]> = [["EACCES", /permission was denied/], ["ENOSPC", /the disk is full/], ["EBUSY", /the file is in use/], ["ENOENT", /the folder was not found/], [undefined, /^The export could not be saved\. No file was left behind\.$/]];

for (const [code, words] of CASES) for (const stage of ["open", "write"] as const) {
  test(`MM fix10 U3: ${code ?? "an unknown error"} while ${stage === "open" ? "creating" : "writing"} the export: plain words, no code, no path`, async () => {
    const x = rig((at) => (at === stage ? failure(code) : null));
    try {
      const result = await x.flow(x.own(), { all: true });
      assert.equal(result.ok, false); assert.match(result.reason, /^The export could not be saved/); assert.match(result.reason, words, result.reason);
      assert.doesNotMatch(result.reason, PLAIN, `no code and no path in: ${result.reason}`);
    } finally { x.clean(); }
  });
}
