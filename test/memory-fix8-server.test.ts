import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { NEW, TAB, failRename, hookWrites, rig, type Rig } from "./memory-fix3-helpers.ts";
import { tick, waitFor } from "./round2-helpers.ts";
import { rows, resultOf, leaderWord, replyWord, expected } from "./memory-outcome-table.ts";
import * as classifier from "../server/main/memory-outcome.ts";

// Fix round 6. S2: every handover edit, delete, retry and resolve reply carries ONE word (applied, partial, refused) from the same classifier the Leader uses.
// S3: a queued page write looks at its tab again when its turn comes. S4: no raw error leaves either Leader memory tool, store creation included.
const WU = ["C:", "Users"].join("\\");
const SECRET = WU + "\\private-owner\\AppData\\command-center\\config\\memory\\tab-alpha-dev.json";
const pathFree = (text: string) => assert.equal(/[\\/]|\bC:|private-owner|EACCES|operation failed/.test(text), false, `no path or raw error in: ${text}`);
// The copies name their own files (the owner's paths); only the reasons must be path-free.
const reasonsFree = (result: any) => { for (const text of [result.project.reason, result.vault.reason, result.recorded.reason]) if (text) pathFree(String(text)); };
const tabs = (x: Rig) => x.f.tabLocation(TAB).project.tabs as Array<{ id: string }>;

// ---- S2 ----
test("MM fix8 S2a: for every row (edit and delete x project x vault x record x revision moved) the reply word equals the Leader's memoryEffect word and the plain meaning", () => {
  const all = rows(), seen = new Set<string>();
  assert.equal(all.length, 120, "FOUND every row of the table");
  for (const row of all) { assert.equal(replyWord(row), leaderWord(row), JSON.stringify(row)); assert.equal(replyWord(row), expected(row), JSON.stringify(row)); seen.add(replyWord(row)); }
  assert.deepEqual([...seen].sort(), ["applied", "partial", "refused"], "the table reaches all three words");
  const review = { kind: "delete", project: "skipped", vault: "skipped", recorded: false, moved: false } as const;
  assert.equal(replyWord(review), "refused", "nothing changed (the review's example) is refused"); assert.equal(resultOf(review).ok, false);
});
test("MM fix8 S2b: a handover delete whose intent cannot be written answers outcome refused (nothing was deleted), the same word the Leader's memoryEffect gives", async (t) => {
  const x = await rig(t, { vault: true }), seen = await x.read(), before = x.revision();
  const restore = hookWrites((content) => { if (content.includes('"schemaVersion"')) throw Object.assign(new Error(`ENOSPC: no space left on device, open '${SECRET}'`), { code: "ENOSPC" }); });
  let reply: any;
  try { reply = await x.owner("deleteMemoryHandover", { expectedRevision: before, sourceHash: seen.handoverHash }); } finally { restore(); }
  assert.equal(reply.type, "memory", JSON.stringify(reply));
  assert.equal(reply.changeResult.project.status, "skipped"); assert.equal(reply.changeResult.recorded.ok, false); assert.equal(reply.revision, before);
  assert.equal(reply.outcome, "refused", "the reply carries the server's word"); assert.match(reply.changeResult.project.reason, /^Nothing was deleted/);
  reasonsFree(reply.changeResult);
  assert.equal(classifier.memoryEffect({ action: "deleteHandover", revision: reply.revision, handover: reply.changeResult }, before).result, "refused", "the Leader's classifier says the same");
  assert.equal(fs.existsSync(x.own), true, "the handover file is still there");
});
test("MM fix8 S2c: a handover edit that wrote both copies answers applied; one whose vault copy failed answers partial; retry and resolve carry a word too", async (t) => {
  const x = await rig(t, { vault: true });
  let seen = await x.read();
  const good = await x.owner("editMemoryHandover", { expectedRevision: x.revision(), sourceHash: seen.handoverHash, content: NEW });
  assert.equal(good.changeResult.ok, true, JSON.stringify(good)); assert.equal(good.outcome, "applied");
  seen = await x.read();
  const restore = failRename((to) => to.toLowerCase() === (x.vaultPath ?? "").toLowerCase(), "ENOSPC");
  let part: any;
  try { part = await x.owner("editMemoryHandover", { expectedRevision: x.revision(), sourceHash: seen.handoverHash, content: `${NEW} again` }); } finally { restore(); }
  assert.equal(part.changeResult.project.status, "saved"); assert.equal(part.changeResult.vault.status, "failed");
  assert.equal(part.outcome, "partial", JSON.stringify(part.changeResult)); reasonsFree(part.changeResult);
  assert.ok((x.store.read(TAB) as any).memory.pendingCopies.length >= 1, "the failed vault copy is pending");
  const retried = await x.owner("retryMemoryCopies", { expectedRevision: x.revision() });
  assert.equal(retried.type, "memory", JSON.stringify(retried)); assert.equal(retried.outcome, retried.ok ? "applied" : retried.outcome); assert.ok(["applied", "partial", "refused"].includes(retried.outcome), `retry carries a word: ${retried.outcome}`);
  x.store.update(TAB, x.revision(), (m) => { m.pendingCopies.push({ id: "p8", kind: "project", action: "delete", path: "C:/work/RESUME.md", expectHash: null, reason: "Deleting", at: "2026-11-26T00:00:00.000Z" }); });
  const done = await x.owner("resolveMemoryCopy", { expectedRevision: x.revision(), pendingId: "p8" });
  assert.equal(done.outcome, "applied", JSON.stringify(done));
});

// ---- S3 ----
test("MM fix8 S3: a note add queued behind a handover edit that is waiting on a locked file writes NOTHING when the tab is removed meanwhile", async (t) => {
  const x = await rig(t), seen = await x.read(), start = x.revision();
  const restore = failRename((to) => path.basename(to) === path.basename(x.own), "EBUSY"); // the project file is locked: the edit retries and waits, holding the tab's queue
  try {
    x.ws.message({ type: "editMemoryHandover", requestId: "s3-edit", tabId: TAB, expectedRevision: start, sourceHash: seen.handoverHash, content: NEW }); await tick(6);
    x.ws.message({ type: "addMemoryNote", requestId: "s3-add", tabId: TAB, expectedRevision: start, note: { title: "Late", body: "must never be saved" }, draftId: "s3-draft" }); await tick(6);
    assert.equal(x.ws.messages.some((m: any) => m.requestId === "s3-add"), false, "the add is still waiting its turn");
    const list = tabs(x), at = list.findIndex((tab) => tab.id === TAB); assert.ok(at >= 0, "FOUND the tab");
    list.splice(at, 1); // the owner removes the tab while both wait
    await waitFor(() => x.ws.messages.some((m: any) => m.requestId === "s3-edit") && x.ws.messages.some((m: any) => m.requestId === "s3-add"), "both requests answered", 12_000);
  } finally { restore(); }
  const add = x.ws.messages.findLast((m: any) => m.requestId === "s3-add");
  assert.equal(add.type, "error", JSON.stringify(add)); assert.equal(add.message, "That tab was removed.");
  const memory = (x.store.read(TAB) as any).memory;
  assert.equal(memory.notes.length, 0, "no note was written to the removed tab"); assert.equal(memory.revision, start, "the notes file did not change");
  assert.equal(x.f.tabLocation(TAB), null, "the removed tab stays removed");
});

// ---- S4 ----
// The store of the server's data root is already open by the time a tool runs, so the failing creation is made the way it really fails: a store for a root that has no
// open store yet is built, and opening that root's folder is denied with a Windows path in the message. Only this tool call sees the hooks.
function failStoreCreation(root: string, code: string): () => void {
  const realResolve = path.resolve, realLstat = fs.lstatSync, key = root.toLowerCase();
  (path as any).resolve = (...args: string[]) => (args.length === 1 && String(args[0]).toLowerCase() === key ? `${realResolve(root)}${path.sep}fresh-store-key` : realResolve(...args));
  (fs as any).lstatSync = (target: any, ...rest: any[]) => {
    if (String(target).toLowerCase().startsWith(key) || String(target).toLowerCase().includes("fresh-store-key")) throw Object.assign(new Error(`${code}: permission denied, lstat '${SECRET}'`), { code });
    return (realLstat as any)(target, ...rest);
  };
  syncBuiltinESMExports();
  return () => { (path as any).resolve = realResolve; (fs as any).lstatSync = realLstat; syncBuiltinESMExports(); };
}
for (const code of ["EACCES", "EPERM"]) {
  test(`MM fix8 S4: a ${code} while the store is created reaches the Leader as a plain sentence on every propose action and on read_memory (no path separator, no raw message)`, async (t) => {
    const x = await rig(t);
    const changes: unknown[] = [{ action: "setEnabled", revision: 1, enabled: false }, { action: "addNote", revision: 1, note: { title: "T", body: "b" } }, { action: "editNote", revision: 1, noteId: "n", note: { title: "T", body: "b" } },
      { action: "deleteNote", revision: 1, noteId: "n" }, { action: "editHandover", revision: 1, sourceHash: "a".repeat(64), content: "c" }, { action: "deleteHandover", revision: 1, sourceHash: "a".repeat(64) }];
    const restore = failStoreCreation(x.f.testRoot, code), results: string[] = [];
    try {
      for (const change of changes) {
        const run = await x.spec("propose_memory_change").handler({ change }).then(() => ({ ok: true }), (error: Error) => ({ error: error.message }));
        assert.ok("error" in run, `the injected failure was reached for ${(change as any).action}`); results.push((run as any).error);
      }
      const read = await x.spec("read_memory").handler({}); results.push(read.content[0].text);
    } finally { restore(); }
    assert.equal(results.length, changes.length + 1);
    for (const text of results) pathFree(text);
    assert.equal(x.f.pendingApprovals.size, 0, "no approval card was opened");
  });
}
