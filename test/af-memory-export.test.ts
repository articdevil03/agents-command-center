import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { open, unlink, lstat } from "node:fs/promises";
import { join } from "node:path";
import { buildMemoryExport, type ExportTab } from "../server/memory/export.ts";
import { leftOutHeader } from "../server/main/memory-export.ts";
import { memoryStoreFor } from "../server/memory/store.ts";
import { handoverPath } from "../server/changes.ts";
import { createMemoryExportFlow } from "../electron/memory-export.js";
import { scratchDir } from "./temp-root.ts";
import { withPage, click, J } from "./pack18-editor-harness.ts";
import { installMemory, openMemory, text } from "./memory-page-helpers.ts";

// Audit F16 through every hop with the real code: the builder (N tabs whose handover cannot be read) -> the header -> the Electron save flow
// -> the Memory page's visible status. Only the outside edges are fake (the request, the dialog, the window).
const ORIGIN = "http://127.0.0.1:51234", KEY = "k".repeat(64);
const WHEN = new Date(Date.UTC(2026, 10, 27, 9, 0, 0));
const COUNTS = [0, 1, 9, 10, 11, 24];

function builtWith(count: number) {
  const dataRoot = scratchDir("cc-afme-data-"), folder = scratchDir("cc-afme-proj-"), store = memoryStoreFor(dataRoot);
  const tabs: ExportTab[] = Array.from({ length: Math.max(count, 1) }, (_, i) => {
    const tabId = `tab-${i + 1}`;
    store.addNote(tabId, 0, { title: "Kept", body: `body ${i}` });
    if (i < count) mkdirSync(handoverPath(folder, tabId), { recursive: true }); // a folder where RESUME.md should be: this handover cannot be read
    return { tabId, label: `Tab ${i + 1}`, ctx: { dataRoot, tabId, folder, projectId: "p1", projectName: "P", tabName: `Tab ${i + 1}`, vaultRoot: null } };
  });
  const built = buildMemoryExport(dataRoot, tabs, true, WHEN);
  assert.ok(built.ok, JSON.stringify(built));
  return built.ok ? built : (undefined as never);
}

const expectedPhrases = (count: number) => {
  const all = Array.from({ length: count }, (_, i) => `the handover for Tab ${i + 1}, it could not be read`);
  return count > 10 ? [...all.slice(0, 9), `and ${count - 9} more`] : all;
};

test("MM af F16: 0, 1, 9, 10, 11 and 24 unreadable handovers reach the header, the Electron result and the page text with the real count", async () => {
  const saveDir = scratchDir("cc-afme-save-");
  const results = new Map<number, unknown>();
  for (const count of COUNTS) {
    const built = builtWith(count);
    assert.equal(built.leftOut.length, count, `${count}: the builder lists every omission`);
    assert.equal(built.files.length, Math.max(count, 1), "every note is still exported (content preserved)");
    const header = JSON.parse(decodeURIComponent(leftOutHeader(built.leftOut)));
    assert.deepEqual(header, expectedPhrases(count), `${count}: the header`);
    const response = new Response(built.bytes as unknown as BodyInit, { status: 200, headers: { "Content-Type": "application/zip", "X-Memory-Export-Left-Out": leftOutHeader(built.leftOut) } });
    const frame = { frameTreeNodeId: 1, url: `${ORIGIN}/` }, contents = { mainFrame: frame }, win = { webContents: contents, isDestroyed: () => false };
    const deps = { window: win, appOrigin: ORIGIN, appKey: KEY, now: () => new Date(2026, 10, 27), fetch: async () => response,
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: join(saveDir, `n${count}.zip`) }) }, open, unlink, lstat };
    const result = await createMemoryExportFlow(() => deps)({ sender: contents, senderFrame: frame }, { all: true });
    assert.equal(result.ok, true, `${count}: saved`);
    assert.deepEqual(result.leftOut, count ? expectedPhrases(count) : undefined, `${count}: the Electron result`);
    results.set(count, result);
  }
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }]);
    await openMemory(ev, waitFor);
    await ev("window.cc.canSaveMemoryExport=true;window.cc.saveMemoryExport=()=>Promise.resolve(window.__xresult);renderSettings();true");
    for (const count of COUNTS) {
      await ev(`window.__xresult=${J(results.get(count))};true`);
      await click(ev, '#s-memory [data-mm="export-all"]');
      await waitFor("document.querySelector('#s-memory [data-mm-xnote]')?.textContent!=='Choose where to save the file…'", `FOUND the answer for ${count}`);
      const note = await text(ev, "#s-memory [data-mm-xnote]"), tone = await ev("document.querySelector('#s-memory [data-mm-xnote]').dataset.tone");
      if (count === 0) { assert.deepEqual({ note, tone }, { note: `Saved n0.zip.`, tone: "ok" }, "no omissions: plain success"); continue; }
      assert.equal(note, `Saved n${count}.zip. Left out: ${expectedPhrases(count).join("; ")}.`, `${count}: the visible status`);
      assert.notEqual(tone, "ok", `${count}: an incomplete export never looks like plain success`);
      if (count > 10) assert.ok(String(note).endsWith(`and ${count - 9} more.`), `${count}: the count is total minus nine`);
    }
  });
});
