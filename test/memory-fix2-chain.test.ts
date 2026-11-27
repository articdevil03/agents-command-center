import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { existsSync, mkdirSync, readdirSync, rmdirSync } from "node:fs";
import { open, unlink, lstat } from "node:fs/promises";
import { join } from "node:path";
import unzipper from "unzipper";
import { setDataRoot, setWorkspaces } from "../server/main/state.ts";
import { handleMemoryExport } from "../server/main/memory-export.ts";
import { memoryStoreFor } from "../server/memory/store.ts";
import { handoverPath } from "../server/changes.ts";
import { createMemoryExportFlow } from "../electron/memory-export.js";
import { scratchDir } from "./temp-root.ts";
import { withPage, click, J } from "./pack18-editor-harness.ts";
import { installMemory, openMemory, text } from "./memory-page-helpers.ts";

// F18 through every hop with the real code at each one: the builder (a handover that cannot be read) -> the HTTP handler's response
// -> the Electron save flow -> the Memory page's own text. Only the outside edges are fake (the request, the dialog, the window).
const ORIGIN = "http://127.0.0.1:51234", KEY = "k".repeat(64);

async function serverResponse(body: unknown): Promise<Response> {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as any;
  return new Promise((done) => {
    const res: any = { headersSent: false, writeHead(status: number, headers: Record<string, string>) { this.status = status; this.headers = headers; },
      end(bytes: Buffer | string) { done(new Response(bytes as BodyInit, { status: this.status, headers: this.headers })); } };
    void handleMemoryExport(req, res);
  });
}

test("MM fix2 F18: an unreadable handover travels builder -> response -> Electron result -> page text; a complete export says plain Saved", async () => {
  const dataRoot = scratchDir("cc-mmf2-data-"), folder = scratchDir("cc-mmf2-proj-"), saveDir = scratchDir("cc-mmf2-save-");
  setDataRoot(dataRoot);
  setWorkspaces({ projects: [{ id: "p1", name: "Example project", folder, tabs: [{ id: "alpha-dev", name: "Development", folder }] }] } as any);
  const store = memoryStoreFor(dataRoot);
  store.addNote("alpha-dev", 0, { title: "Kept note", body: "still exported" });
  mkdirSync(handoverPath(folder, "alpha-dev"), { recursive: true }); // a folder where RESUME.md should be: the handover cannot be read
  const flowFor = (response: Response, name: string) => {
    const frame = { frameTreeNodeId: 1, url: `${ORIGIN}/` }, contents = { mainFrame: frame }, win = { webContents: contents, isDestroyed: () => false };
    const deps = { window: win, appOrigin: ORIGIN, appKey: KEY, now: () => new Date(2026, 10, 26), fetch: async () => response,
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: join(saveDir, name) }) }, open, unlink, lstat };
    return createMemoryExportFlow(() => deps)({ sender: contents, senderFrame: frame }, { tab: "alpha-dev" });
  };
  const response = await serverResponse({ tab: "alpha-dev" });
  assert.equal(response.status, 200);
  assert.ok(response.headers.get("x-memory-export-left-out"), "the response carries the left-out header");
  assert.equal(JSON.parse(decodeURIComponent(response.headers.get("x-memory-export-left-out")!))[0], "the handover for Development, it could not be read", "the response carries what was left out, by the tab's name");
  const incomplete = await flowFor(response, "incomplete.zip");
  assert.deepEqual(incomplete, { ok: true, name: "incomplete.zip", leftOut: ["the handover for Development, it could not be read"] }, "the Electron result carries it");
  assert.deepEqual((await unzipper.Open.file(join(saveDir, "incomplete.zip"))).files.map((entry: any) => entry.path), ["Kept note.md"], "the file really lacks the handover");
  // A complete export carries nothing: its result is the plain one.
  rmdirSync(handoverPath(folder, "alpha-dev"));
  const complete = await flowFor(await serverResponse({ tab: "alpha-dev" }), "complete.zip");
  assert.deepEqual(complete, { ok: true, name: "complete.zip" });

  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }]);
    await openMemory(ev, waitFor);
    await ev("window.cc.canSaveMemoryExport=true;window.cc.saveMemoryExport=()=>Promise.resolve(window.__xresult);renderSettings();true");
    const exported = async (result: unknown) => {
      await ev(`window.__xresult=${J(result)};true`);
      await click(ev, '#s-memory [data-mm="export-tab"]');
      await waitFor("document.querySelector('#s-memory [data-mm-xnote]')?.textContent!=='Choose where to save the file…'", "FOUND the export answer");
      return { note: await text(ev, "#s-memory [data-mm-xnote]"), tone: await ev("document.querySelector('#s-memory [data-mm-xnote]').dataset.tone") };
    };
    const left = await exported(incomplete);
    assert.equal(left.note, "Saved incomplete.zip. Left out: the handover for Development, it could not be read.", "the page says what is missing next to the saved name");
    assert.notEqual(left.tone, "ok", "an incomplete export never looks like plain success");
    const plain = await exported(complete);
    assert.deepEqual(plain, { note: "Saved complete.zip.", tone: "ok" });
  });
  assert.equal(existsSync(join(saveDir, "incomplete.zip")) && readdirSync(saveDir).length === 2, true);
});
