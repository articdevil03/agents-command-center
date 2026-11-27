import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { open as realOpen, unlink as realUnlink, lstat as realLstat } from "node:fs/promises";
import { join } from "node:path";
import { createMemoryExportFlow, exportFileName, parseExportRequest, senderIsAppMainFrame } from "../electron/memory-export.js";
import { scratchDir } from "./temp-root.ts";
import { readyShell } from "./electron-helpers.ts";
import { leftOutHeader } from "../server/main/memory-export.ts";

// The flow runs with fakes at every outside edge (dialog, fetch, window). Only the file system is real, inside one scratch folder, so
// exclusive creation, partial-file removal and "no temp files" are proven on real files. No native dialog is ever opened.
const ORIGIN = "http://127.0.0.1:51234", KEY = "k".repeat(64);
const ZIP = Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(40, 7)]);
const zipResponse = (bytes = ZIP) => ({ ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) });

function rig(options: { dialog?: (parent: unknown, opts: any) => Promise<any>; fetch?: (url: string, init: any) => Promise<any>; open?: (path: string, flag: string) => Promise<any>; unlink?: (path: string) => Promise<void> } = {}) {
  const dir = scratchDir("cc-mm3-electron-");
  const frame = { frameTreeNodeId: 1, url: `${ORIGIN}/` }, contents = { mainFrame: frame };
  const win = { destroyed: false, webContents: contents, isDestroyed() { return this.destroyed; } };
  const calls = { fetch: [] as any[], dialog: [] as any[], open: [] as any[], unlink: [] as string[] };
  const deps = {
    window: win, appOrigin: ORIGIN as string | null, appKey: KEY as string | null, now: () => new Date(2026, 10, 26, 9, 5),
    fetch: async (url: string, init: any) => { calls.fetch.push({ url, init }); return (options.fetch ?? (async () => zipResponse()))(url, init); },
    dialog: { showSaveDialog: async (parent: unknown, opts: any) => { calls.dialog.push({ parent, opts }); return (options.dialog ?? (async () => ({ canceled: true })))(parent, opts); } },
    open: async (path: string, flag: string) => { calls.open.push([path, flag]); return (options.open ?? realOpen)(path, flag); },
    unlink: async (path: string) => { calls.unlink.push(path); return (options.unlink ?? realUnlink)(path); },
    lstat: (path: string) => realLstat(path),
  };
  const flow = createMemoryExportFlow(() => deps);
  const own = () => ({ sender: contents, senderFrame: frame });
  const saveTo = (name: string) => async () => ({ canceled: false, filePath: join(dir, name) });
  return { dir, frame, contents, win, calls, deps, flow, own, saveTo, files: () => readdirSync(dir).sort() };
}
const untouched = (r: ReturnType<typeof rig>) => { assert.equal(r.calls.fetch.length, 0, "no request to the server"); assert.equal(r.calls.dialog.length, 0, "no dialog"); assert.equal(r.calls.open.length, 0, "no file opened"); assert.deepEqual(r.files(), []); };

test("MM electron export: a spoofed sender, a sub-frame and a foreign origin are all refused before anything happens", async () => {
  const r = rig();
  const attacks: Array<[string, any]> = [
    ["spoofed sender", { sender: {}, senderFrame: r.frame }],
    ["no sender", { senderFrame: r.frame }],
    ["no event", undefined],
    ["sub-frame of the app page", { sender: r.contents, senderFrame: { frameTreeNodeId: 2, url: `${ORIGIN}/` } }],
    ["no frame", { sender: r.contents }],
    ["lookalike origin", { sender: r.contents, senderFrame: { ...r.frame, url: `${ORIGIN}.evil.example/` } }],
    ["other port", { sender: r.contents, senderFrame: { ...r.frame, url: "http://127.0.0.1:9999/" } }],
    ["https page", { sender: r.contents, senderFrame: { ...r.frame, url: "https://example.com/" } }],
    ["userinfo trick", { sender: r.contents, senderFrame: { ...r.frame, url: "http://127.0.0.1:51234@evil.example/" } }],
    ["not a url", { sender: r.contents, senderFrame: { ...r.frame, url: "not a url" } }],
  ];
  for (const [label, event] of attacks) {
    const result = await r.flow(event, { all: true });
    assert.equal(result.ok, false, label);
    assert.match(result.reason, /did not come from the app's own page/, label);
    assert.equal(senderIsAppMainFrame(event, r.win, ORIGIN), false, label);
  }
  untouched(r);
  r.win.destroyed = true;
  assert.equal((await r.flow(r.own(), { all: true })).ok, false, "a closed window is refused");
  r.win.destroyed = false; r.deps.appOrigin = null;
  assert.equal((await r.flow(r.own(), { all: true })).ok, false, "before the app page exists, nothing is accepted");
  untouched(r);
  r.deps.appOrigin = ORIGIN;
  assert.equal(senderIsAppMainFrame(r.own(), r.win, ORIGIN), true, "the control: the real main frame passes");
  assert.equal(senderIsAppMainFrame({ sender: r.contents, senderFrame: { frameTreeNodeId: 1, url: `${ORIGIN}/x` } }, r.win, ORIGIN), true, "the same frame after a reload is still the main frame");
});

test("MM electron export: only {tab} or {all:true} is accepted, and the server is only ever its own, with the app key", async () => {
  const r = rig({ dialog: async () => ({ canceled: true }) });
  for (const bad of [undefined, null, [], "all", { all: false }, { tab: "../x" }, { tab: "A" }, { tab: 5 }, { all: true, tab: "alpha-dev" }, { tab: "alpha-dev", url: "http://evil.example/zip" }, { url: "http://evil.example/zip" }, { tab: "x".repeat(200) }]) {
    assert.equal((await r.flow(r.own(), bad)).ok, false, JSON.stringify(bad)?.slice(0, 50));
  }
  untouched(r);
  assert.deepEqual(parseExportRequest({ tab: "alpha-dev" }), { body: { tab: "alpha-dev" }, label: "alpha-dev" });
  await r.flow(r.own(), { tab: "alpha-dev" });
  await r.flow(r.own(), { all: true });
  assert.equal(r.calls.fetch.length, 2);
  assert.equal(r.calls.fetch[0].url, `${ORIGIN}/api/memory-export`);
  assert.equal(r.calls.fetch[0].init.method, "POST");
  assert.equal(r.calls.fetch[0].init.headers["X-App-Key"], KEY);
  assert.equal(r.calls.fetch[0].init.headers.Origin, ORIGIN);
  assert.equal(r.calls.fetch[0].init.body, JSON.stringify({ tab: "alpha-dev" }));
  assert.equal(r.calls.fetch[1].init.body, JSON.stringify({ all: true }));
  assert.ok(r.calls.fetch.every((call) => call.url.startsWith(`${ORIGIN}/`)), "every request went to this run's own server");
});

test("MM electron export: Save As opens parented to the app window with a zip filter and a default name, and the file is the zip, written exclusively", async () => {
  const r = rig();
  r.deps.dialog.showSaveDialog = async (parent, opts) => { r.calls.dialog.push({ parent, opts }); return { canceled: false, filePath: join(r.dir, "export.zip") }; };
  const result = await r.flow(r.own(), { tab: "alpha-dev" });
  assert.deepEqual(result, { ok: true, name: "export.zip" });
  assert.equal(r.calls.dialog[0].parent, r.win, "parented to the app window");
  assert.deepEqual(r.calls.dialog[0].opts.filters, [{ name: "Zip archive", extensions: ["zip"] }]);
  assert.equal(r.calls.dialog[0].opts.defaultPath, "memory-alpha-dev-2026-11-26.zip");
  assert.equal(exportFileName("all", new Date(2026, 0, 3)), "memory-all-2026-01-03.zip");
  assert.deepEqual(r.calls.open, [[join(r.dir, "export.zip"), "wx"]], "one file, opened for exclusive creation");
  assert.deepEqual(readFileSync(join(r.dir, "export.zip")), ZIP);
  assert.deepEqual(r.files(), ["export.zip"], "no temp file or folder next to it");
  assert.equal(JSON.stringify(result).includes(r.dir), false, "no full path goes back to the page");
  assert.deepEqual(Object.keys(result).sort(), ["name", "ok"]);
});

test("MM electron export: cancelling leaves nothing and says so; the control is a real save", async () => {
  const r = rig({ dialog: async () => ({ canceled: true, filePath: undefined }) });
  const result = await r.flow(r.own(), { all: true });
  assert.equal(result.ok, false); assert.equal(result.canceled, true); assert.match(result.reason, /cancelled/i);
  assert.equal(r.calls.open.length, 0); assert.deepEqual(r.files(), []);
  const odd = rig({ dialog: async () => ({ canceled: false, filePath: "" }) });
  assert.equal((await odd.flow(odd.own(), { all: true })).ok, false, "a dialog answer with no file is a cancel");
  const relative = rig({ dialog: async () => ({ canceled: false, filePath: "relative.zip" }) });
  assert.equal((await relative.flow(relative.own(), { all: true })).ok, false, "a relative path is refused");
  assert.equal(relative.calls.open.length, 0);
});

test("MM electron export: an existing file is never overwritten, even when the owner picked it", async () => {
  const r = rig();
  writeFileSync(join(r.dir, "taken.zip"), "PRECIOUS");
  r.deps.dialog.showSaveDialog = async () => ({ canceled: false, filePath: join(r.dir, "taken.zip") });
  const result = await r.flow(r.own(), { all: true });
  assert.equal(result.ok, false); assert.match(result.reason, /already exists. Nothing was overwritten/);
  assert.equal(readFileSync(join(r.dir, "taken.zip"), "utf8"), "PRECIOUS");
  assert.deepEqual(r.calls.unlink, [], "the owner's file was not removed either");
  assert.deepEqual(r.files(), ["taken.zip"]);
});

test("MM electron export: a write failure removes exactly the partial file this flow created and reports a plain failure", async () => {
  const r = rig({
    dialog: async () => ({ canceled: false, filePath: "" }),
    open: async (path, flag) => { const handle = await realOpen(path, flag); return { writeFile: async (bytes: Buffer) => { await handle.writeFile(bytes.subarray(0, 10)); throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); }, sync: async () => {}, close: () => handle.close() }; },
  });
  writeFileSync(join(r.dir, "bystander.txt"), "mine");
  r.deps.dialog.showSaveDialog = async () => ({ canceled: false, filePath: join(r.dir, "half.zip") });
  const result = await r.flow(r.own(), { tab: "alpha-dev" });
  assert.equal(result.ok, false); assert.match(result.reason, /could not be saved: the disk is full\. No file was left behind/);
  assert.deepEqual(r.calls.unlink, [join(r.dir, "half.zip")], "only the created file was removed");
  assert.deepEqual(r.files(), ["bystander.txt"], "the partial file is gone and the bystander is untouched");
  // A failure to open (nothing created) removes nothing at all.
  const denied = rig({ dialog: async () => ({ canceled: false, filePath: "" }), open: async () => { throw Object.assign(new Error("no"), { code: "EACCES" }); } });
  denied.deps.dialog.showSaveDialog = async () => ({ canceled: false, filePath: join(denied.dir, "x.zip") });
  assert.equal((await denied.flow(denied.own(), { all: true })).ok, false);
  assert.deepEqual(denied.calls.unlink, []);
  // If the partial file cannot be removed the report says one may remain.
  const stuck = rig({ open: async (path, flag) => { const handle = await realOpen(path, flag); return { writeFile: async () => { throw new Error("x"); }, sync: async () => {}, close: () => handle.close() }; }, unlink: async () => { throw new Error("locked"); } });
  stuck.deps.dialog.showSaveDialog = async () => ({ canceled: false, filePath: join(stuck.dir, "s.zip") });
  assert.match((await stuck.flow(stuck.own(), { all: true })).reason, /partial file named s\.zip may remain/);
  await realUnlink(join(stuck.dir, "s.zip"));
});

test("MM electron export: success is reported only after the bytes are fully written and the file is closed", async () => {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const r = rig({ open: async (path, flag) => { const handle = await realOpen(path, flag); return { writeFile: async (bytes: Buffer) => { order.push("write-start"); await gate; await handle.writeFile(bytes); order.push("write-end"); }, sync: async () => { order.push("sync"); }, close: async () => { order.push("close"); await handle.close(); } }; } });
  r.deps.dialog.showSaveDialog = async () => ({ canceled: false, filePath: join(r.dir, "late.zip") });
  let settled = false;
  const pending = r.flow(r.own(), { all: true }).then((result) => { settled = true; order.push("result"); return result; });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(settled, false, "no result while the write is still going");
  release();
  assert.equal((await pending).ok, true);
  assert.deepEqual(order, ["write-start", "write-end", "sync", "close", "result"]);
});

test("MM electron export: a refusal or an invalid answer from the server shows a plain reason and never opens a dialog", async () => {
  const refused = rig({ fetch: async () => ({ ok: false, json: async () => ({ error: "Nothing to export: there are no saved notes or handover here." }) }) });
  assert.deepEqual(await refused.flow(refused.own(), { tab: "alpha-dev" }), { ok: false, reason: "Nothing to export: there are no saved notes or handover here." });
  const html = rig({ fetch: async () => ({ ok: false, json: async () => { throw new Error("html"); } }) });
  assert.equal((await html.flow(html.own(), { all: true })).reason, "The export was refused.");
  const notZip = rig({ fetch: async () => zipResponse(Buffer.from("<html>not a zip, long enough to pass the size test</html>")) });
  assert.match((await notZip.flow(notZip.own(), { all: true })).reason, /not a valid zip/);
  const down = rig({ fetch: async () => { throw new Error("ECONNREFUSED"); } });
  assert.match((await down.flow(down.own(), { all: true })).reason, /could not be reached/);
  const noKey = rig(); noKey.deps.appKey = null;
  assert.match((await noKey.flow(noKey.own(), { all: true })).reason, /not ready/);
  for (const x of [refused, html, notZip, down, noKey]) { assert.equal(x.calls.dialog.length, 0); assert.equal(x.calls.open.length, 0); assert.deepEqual(x.files(), []); }
});

test("MM electron export: only one export may be active; a second activation is ignored until the first finishes", async () => {
  let finish!: (value: any) => void;
  const held = new Promise((resolve) => { finish = resolve; });
  const r = rig({ dialog: () => held as Promise<any> });
  const first = r.flow(r.own(), { all: true });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(r.calls.dialog.length, 1, "the first dialog is open");
  const second = await r.flow(r.own(), { tab: "alpha-dev" });
  assert.deepEqual(second, { ok: false, reason: "An export is already open.", alreadyOpen: true });
  assert.equal(r.calls.dialog.length, 1, "no second dialog");
  assert.equal(r.calls.fetch.length, 1, "no second request");
  finish({ canceled: true });
  assert.equal((await first).canceled, true);
  const third = await r.flow(r.own(), { all: true });
  assert.equal(third.alreadyOpen, undefined, "after the first ended a new export is allowed again");
  assert.equal(r.calls.dialog.length, 2);
  // A dialog that throws must not leave the flow stuck.
  const broken = rig({ dialog: async () => { throw new Error("native dialog failed"); } });
  assert.equal((await broken.flow(broken.own(), { all: true })).ok, false);
  assert.equal((await broken.flow(broken.own(), { all: true })).alreadyOpen, undefined);
});

test("MM electron export: main.js registers the channel behind the main-window guard, and the real frame checks run there; preload exposes the flag and one function", async () => {
  const { h } = await readyShell();
  const handler = h.ipcHandlers.get("cc:save-memory-export");
  assert.equal(typeof handler, "function", "the channel is registered");
  assert.equal(await handler({ sender: {}, senderFrame: { url: `${ORIGIN}/` } }, { all: true }), undefined, "another window's sender gets nothing");
  h.win.webContents.mainFrame = { frameTreeNodeId: 1, url: `${ORIGIN}/` };
  const refuse = async (event: any) => { const result = await handler(event, { all: true }); assert.equal(result.ok, false); assert.match(result.reason, /did not come from the app's own page/); };
  await refuse({ sender: h.win.webContents, senderFrame: { frameTreeNodeId: 9, url: `${ORIGIN}/` } });
  await refuse({ sender: h.win.webContents, senderFrame: { frameTreeNodeId: 1, url: "https://example.com/" } });
  assert.deepEqual(h.dialogCalls, [], "no dialog opened for a refused caller");
  const accepted = await handler({ sender: h.win.webContents, senderFrame: h.win.webContents.mainFrame }, { url: "http://evil.example" });
  assert.match(accepted.reason, /one tab or all tabs/, "the real main frame reaches the flow, which validates the request");
  const preload = readFileSync("electron/preload.cjs", "utf8");
  assert.match(preload, /canSaveMemoryExport: true/);
  assert.equal(preload.match(/cc:save-memory-export/g)?.length, 1);
  assert.equal(existsSync(join(scratchDir("cc-mm3-none-"), "x")), false);
});

test("MM electron export F16: the bounded decoder passes nine names plus 'and N more' through, for 0, 1, 9, 10, 11 and 24 omissions", async () => {
  const names = (count: number) => Array.from({ length: count }, (_, i) => `the handover for Tab ${i + 1}, it could not be read`);
  const expected = (count: number) => (count > 10 ? [...names(count).slice(0, 9), `and ${count - 9} more`] : names(count));
  for (const count of [0, 1, 9, 10, 11, 24]) {
    const r = rig({ fetch: async () => ({ ...zipResponse(), headers: { get: (name: string) => (name === "x-memory-export-left-out" ? leftOutHeader(names(count)) : null) } }) });
    r.deps.dialog.showSaveDialog = async () => ({ canceled: false, filePath: join(r.dir, `left-${count}.zip`) });
    const result = await r.flow(r.own(), { all: true });
    assert.equal(result.ok, true, `${count} omissions`);
    if (count === 0) assert.deepEqual(result, { ok: true, name: "left-0.zip" }, "no omissions: the plain result");
    else assert.deepEqual(result, { ok: true, name: `left-${count}.zip`, leftOut: expected(count) }, `${count} omissions reach the page result as sent`);
    assert.ok((result.leftOut ?? []).length <= 10, "never more than ten phrases");
    assert.deepEqual(readFileSync(join(r.dir, `left-${count}.zip`)), ZIP, "the zip itself is written exclusively and unchanged");
  }
});
