import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { NEW, TAB, failRename, rig } from "./memory-fix3-helpers.ts";
import { setup } from "./memory-fix1-helpers.ts";
import { fixedCreation, tick, waitFor } from "./round2-helpers.ts";
import { scratchDir } from "./temp-root.ts";
import { rows, resultOf, vaultOf, leaderWord, replyWord, expected } from "./memory-outcome-table.ts";
import { VAULT_GONE, commit, deleteHandover, editHandover, retryPending } from "../server/memory/handovers.ts";
import { MEMORY_BUSY_REASON } from "../server/main/memory-context.ts";
import { PLAIN, failStoreCreation } from "./memory-fix9-helpers.ts";

// Fix round 7. T2: a tab with a queued or running memory operation is not removed; a lost scope records nothing unless a copy was written.
// T3: a memory store that cannot be opened never sends a raw error to the page from tab setup. T4: the shared table keeps "no recorded vault copy" and "recorded copy is gone" apart.
const BUSY = MEMORY_BUSY_REASON;
const answerFor = (x: any, requestId: string) => x.ws.messages.findLast((m: any) => m.requestId === requestId);
const listed = (x: any, id: string) => x.f.tabLocation(id) !== null;
const refusal = (x: any, action: string) => x.ws.messages.findLast((m: any) => m.type === "error" && m.action === action);

// ---- T1 ----
test("MM fix9 T1c: the add reply names the saved note; a repeated add of a KNOWN draft names it in 'already', 'updated' AND in a plain refusal; an UNKNOWN draft's refusal and a removed note's refusal name nothing", async (t) => {
  const x = await rig(t), note = (body: string, title = "Draft note") => ({ title, body });
  const first = await x.owner("addMemoryNote", { expectedRevision: x.revision(), note: note("first"), draftId: "d-one" });
  assert.equal(first.type, "memory", JSON.stringify(first));
  const savedId = (x.store.read(TAB) as any).memory.notes[0].id;
  assert.equal(first.noteId, savedId, "the first add names the note it made");
  const already = await x.owner("addMemoryNote", { expectedRevision: 0, note: note("first"), draftId: "d-one" });
  assert.equal(already.already, true); assert.equal(already.noteId, savedId);
  const updated = await x.owner("addMemoryNote", { expectedRevision: 0, note: note("first, longer"), draftId: "d-one" });
  assert.equal(updated.updated, true); assert.equal(updated.noteId, savedId);
  const refused = await x.owner("addMemoryNote", { expectedRevision: 0, note: note("y".repeat(9000)), draftId: "d-one" });
  assert.equal(refused.type, "error", JSON.stringify(refused)); assert.equal(refused.noteId, savedId, "a plain refusal for a known draft names the saved note"); assert.equal(PLAIN.test(refused.message), false, refused.message);
  const unknown = await x.owner("addMemoryNote", { expectedRevision: x.revision(), note: note("y".repeat(9000)), draftId: "d-never" });
  assert.equal(unknown.type, "error"); assert.equal(Object.hasOwn(unknown, "noteId"), false, "a refusal for a draft the server never saved names nothing");
  const removed = await x.owner("deleteMemoryNote", { expectedRevision: x.revision(), noteId: savedId });
  assert.equal(removed.type, "memory", JSON.stringify(removed));
  const gone = await x.owner("addMemoryNote", { expectedRevision: x.revision(), note: note("again"), draftId: "d-one" });
  assert.equal(gone.type, "error"); assert.equal(gone.message, "That note was already added and then removed."); assert.equal(Object.hasOwn(gone, "noteId"), false);
});

// ---- T2 ----
test("MM fix9 T2a: a page handover edit waiting on a LOCKED VAULT copy (project copy already saved): removing the tab is refused with the plain reason while it runs, and works after it ends", async (t) => {
  const x = await rig(t, { vault: true }), seen = await x.read(), start = x.revision();
  const restore = failRename((to) => to.toLowerCase() === (x.vaultPath ?? "").toLowerCase(), "EBUSY"); // the vault copy is locked: the edit retries and waits holding the tab's queue
  try {
    x.ws.message({ type: "editMemoryHandover", requestId: "t2-edit", tabId: TAB, expectedRevision: start, sourceHash: seen.handoverHash, content: NEW });
    await waitFor(() => fs.readFileSync(x.own, "utf8") === NEW, "the project copy was saved", 12_000);
    assert.equal(answerFor(x, "t2-edit"), undefined, "the edit is still waiting on the vault copy");
    x.ws.message({ type: "removeTab", requestId: "t2-remove", tabId: TAB }); await tick(6);
    const refused = refusal(x, "removeTab");
    assert.equal(refused?.message, BUSY, JSON.stringify(refused)); assert.equal(PLAIN.test(refused.message), false);
    assert.equal(listed(x, TAB), true, "the tab was not removed");
    const shown = x.f.stateMessage().projects.flatMap((p: any) => p.tabs).find((tab: any) => tab.id === TAB);
    assert.equal(shown.activeWork, true, "the tab counts as busy while its memory operation runs");
    await waitFor(() => answerFor(x, "t2-edit") !== undefined, "the edit ended", 15_000);
  } finally { restore(); }
  const reply = answerFor(x, "t2-edit");
  assert.equal(reply.type, "memory", JSON.stringify(reply)); assert.equal(reply.changeResult.project.status, "saved"); assert.equal(reply.changeResult.vault.status, "failed");
  assert.equal(listed(x, TAB), true);
  await waitFor(() => { x.ws.message({ type: "removeTab", requestId: `t2-after-${Math.random()}`, tabId: TAB }); return !listed(x, TAB); }, "the tab is removed once nothing is running", 5_000);
});
test("MM fix9 T2b: removing a project and changing a tab's folder are refused the same way while a memory operation runs (every removal and move path uses the one check)", async (t) => {
  const x = await rig(t, { vault: true }), seen = await x.read(), start = x.revision();
  const restore = failRename((to) => to.toLowerCase() === (x.vaultPath ?? "").toLowerCase(), "EBUSY");
  try {
    x.ws.message({ type: "editMemoryHandover", requestId: "t2b-edit", tabId: TAB, expectedRevision: start, sourceHash: seen.handoverHash, content: NEW });
    await waitFor(() => fs.readFileSync(x.own, "utf8") === NEW, "the project copy was saved", 12_000);
    x.ws.message({ type: "removeProject", requestId: "t2b-project", projectId: x.projectId }); await tick(6);
    x.ws.message({ type: "changeFolder", requestId: "t2b-folder", tabId: TAB, folder: scratchDir("cc-mm9-folder-") }); await tick(6);
    for (const action of ["removeProject", "changeFolder"]) { const m = refusal(x, action); assert.equal(m?.message, BUSY, `${action}: ${JSON.stringify(m)}`); }
    assert.equal(listed(x, TAB), true);
    await waitFor(() => answerFor(x, "t2b-edit") !== undefined, "the edit ended", 15_000);
  } finally { restore(); }
});
test("MM fix9 T2c: commit() with a lost scope writes NOTHING when no copy was written, and still records when a copy was (stored state proved)", async () => {
  const x = setup(); await x.saveLike("OLD"); const before = x.memory();
  const lost = { ...x.ctx, isCurrent: () => false, lost: () => "The tab was changed or removed." };
  const pendingWrite = { id: "p", kind: "vault" as const, action: "write" as const, path: x.vaultPath, expectHash: null, reason: "x", at: "2026-11-26T00:00:00.000Z" };
  const idle = commit(lost, before.revision, (m) => { m.pendingCopies.push(pendingWrite); }, false);
  assert.equal(idle.revision, before.revision); assert.equal(idle.recorded.ok, true);
  assert.deepEqual(x.memory(), before, "the stored state is exactly what it was");
  const wrote = commit(lost, before.revision, (m) => { m.pendingCopies.push(pendingWrite); }, true);
  assert.equal(wrote.revision, before.revision + 1); assert.equal(x.memory().pendingCopies.length, 1, "a written copy is recorded even when the scope was lost");
});
test("MM fix9 T2d: an edit whose scope is lost while the vault copy waits has already written the project copy, so its receipt and the pending vault write ARE recorded (nothing forgotten); a retry that does nothing under a lost scope changes nothing", async () => {
  const x = setup(); await x.saveLike("OLD");
  let current = true;
  const ctx = { ...x.ctx, isCurrent: () => current, lost: () => "The tab was changed or removed." };
  const restore = failRename((to) => { if (to.toLowerCase() === x.vaultPath.toLowerCase()) current = false; return to.toLowerCase() === x.vaultPath.toLowerCase(); }, "EBUSY");
  let result: any;
  try { result = await editHandover(ctx, { expectedRevision: x.memory().revision, sourceHash: x.read().hash, content: NEW }); } finally { restore(); }
  assert.equal(result.project.status, "saved"); assert.equal(result.vault.status, "failed"); assert.equal(PLAIN.test(String(result.vault.reason)), false, String(result.vault.reason));
  const stored = x.memory();
  assert.equal(stored.pendingCopies.length, 1, "the pending vault write is recorded"); assert.equal(stored.pendingCopies[0].kind, "vault"); assert.equal(stored.pendingCopies[0].action, "write");
  assert.equal(stored.receipt.projectPath, x.own, "the receipt names the project copy that was written");
  // A retry with the scope lost whose copies all FAILED again leaves the store exactly as it was.
  const before = x.memory();
  const retried = await retryPending({ ...x.ctx, isCurrent: () => false, lost: () => "The tab was changed or removed." }, { expectedRevision: before.revision });
  assert.equal(retried.results.every((item) => item.status !== "done"), true); assert.equal(retried.revision, before.revision);
  assert.deepEqual(x.memory(), before, "nothing was recorded for a tab whose scope was lost");
});

test("MM fix9 T2e: a delete whose scope is lost after its intent was recorded, and which deleted nothing, records nothing more (its pending deletes stay as they were)", async () => {
  const x = setup(); await x.saveLike("OLD");
  let calls = 0;
  const ctx = { ...x.ctx, isCurrent: () => ++calls <= 1, lost: () => "The tab was changed or removed.", remove: () => { throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); } };
  const result = await deleteHandover(ctx, { expectedRevision: x.memory().revision, sourceHash: x.read().hash });
  assert.equal(result.project.status, "failed"); assert.equal(result.vault.status, "failed");
  const stored = x.memory();
  assert.equal(stored.pendingCopies.length, 2, "both deletes stay pending"); assert.deepEqual(stored.pendingCopies.map((p: any) => p.reason), ["Deleting", "Deleting"], "no outcome was recorded for the lost scope");
  assert.equal(stored.revision, result.revision, "only the intent's revision was written");
});

// ---- T3 ----
for (const code of ["EACCES", "EPERM"]) {
  test(`MM fix9 T3a: a ${code} while the store is opened for a NEW tab id: the owner gets no path and no raw message, and the id is a fresh one (an unknown history counts as used)`, async (t) => {
    const x = await rig(t), idsOf = () => x.f.stateMessage().projects.flatMap((p: any) => p.tabs.map((tab: any) => tab.id)), before = idsOf();
    const hook = failStoreCreation(x.f.testRoot, code, 1);
    try { x.ws.message({ type: "addTab", projectId: x.projectId, folder: x.folder, ...fixedCreation({ name: "Fresh one" }) }); await tick(12); } finally { hook.restore(); }
    assert.equal(hook.failures(), 1, "the injected failure was reached");
    for (const m of x.ws.messages.filter((item: any) => item.type === "error")) assert.equal(PLAIN.test(String(m.message)), false, `no path in: ${m.message}`);
    const added = idsOf().filter((id: string) => !before.includes(id));
    assert.equal(added.length, 1, "the tab was added with a different, free id"); assert.equal(x.store.exists(added[0]), false);
  });
  test(`MM fix9 T3b: a ${code} for EVERY store opening: addTab ends with a plain sentence (no path, no raw message), and nothing is added`, async (t) => {
    const x = await rig(t), count = () => x.f.stateMessage().projects.flatMap((p: any) => p.tabs).length, before = count();
    const hook = failStoreCreation(x.f.testRoot, code);
    try { x.ws.message({ type: "addTab", projectId: x.projectId, folder: x.folder, ...fixedCreation({ name: "Never added" }) }); await tick(12); } finally { hook.restore(); }
    assert.ok(hook.failures() >= 1, "the injected failure was reached");
    const replies = x.ws.messages.filter((item: any) => item.type === "error");
    assert.ok(replies.length >= 1, "the owner was told"); for (const m of replies) assert.equal(PLAIN.test(String(m.message)), false, `no path in: ${m.message}`);
    assert.equal(count(), before, "no tab was added");
  });
  test(`MM fix9 T3c: a ${code} while tab details refresh (a folder change): no raw message reaches any page and nothing is thrown unattended`, async (t) => {
    const x = await rig(t), unhandled: unknown[] = [], note = (e: unknown) => unhandled.push(e), others = process.listeners("unhandledRejection");
    // Only this test's own listener sees an unattended rejection, so a raw one fails on the value below instead of ending the run.
    process.removeAllListeners("unhandledRejection"); process.on("unhandledRejection", note);
    const hook = failStoreCreation(x.f.testRoot, code);
    try { x.ws.message({ type: "changeFolder", requestId: "t3c", tabId: TAB, folder: scratchDir("cc-mm9-t3c-") }); await tick(20); await new Promise((done) => setTimeout(done, 50)); } finally { hook.restore(); process.off("unhandledRejection", note); for (const listener of others) process.on("unhandledRejection", listener); }
    assert.ok(hook.failures() >= 1, `the injected failure was reached: ${JSON.stringify(x.ws.messages.filter((item: any) => item.type === "error"))}`);
    for (const m of x.ws.messages.filter((item: any) => item.type === "error")) assert.equal(PLAIN.test(String(m.message)), false, `no path in: ${m.message}`);
    assert.deepEqual(unhandled.map((e) => String((e as Error)?.message ?? e)), [], "no unattended rejection");
  });
}

// ---- T4 ----
test("MM fix9 T4a: the table keeps 'no recorded vault copy' (none) and 'recorded copy is gone' apart, for edit and for delete, with the server's own words and paths", () => {
  const none = { project: "saved", vault: "none", recorded: true, moved: false } as const, gone = { project: "saved", vault: "gone", recorded: true, moved: false } as const;
  assert.equal(vaultOf({ kind: "edit", ...none }).path, null); assert.equal(vaultOf({ kind: "edit", ...none }).reason, "No vault copy of this handover is on record");
  assert.equal(typeof vaultOf({ kind: "edit", ...gone }).path, "string"); assert.equal(vaultOf({ kind: "edit", ...gone }).reason, VAULT_GONE);
  const word = (kind: "edit" | "delete", vault: "none" | "gone") => replyWord({ kind, project: kind === "edit" ? "saved" : "deleted", vault, recorded: true, moved: false });
  assert.equal(word("edit", "none"), "applied", "nothing was requested of the vault: edit is applied");
  assert.equal(word("edit", "gone"), "partial", "editing with a missing RECORDED vault copy is partial");
  assert.equal(word("delete", "none"), "applied");
  assert.equal(word("delete", "gone"), "applied", "deleting an already missing copy reaches its goal");
  for (const [kind, vault] of [["edit", "none"], ["edit", "gone"], ["delete", "none"], ["delete", "gone"]] as const) {
    const row = { kind, project: kind === "edit" ? "saved" : "deleted", vault, recorded: true, moved: false } as const;
    assert.equal(leaderWord(row), word(kind, vault), JSON.stringify(row)); assert.equal(leaderWord(row), expected(row));
  }
  assert.equal(resultOf({ kind: "edit", ...gone }).ok, false); assert.equal(resultOf({ kind: "delete", project: "deleted", vault: "gone", recorded: true, moved: false }).ok, true);
});
test("MM fix9 T4b: every row of the table (now with both skipped states) gives the same word on the page reply, the Leader's memoryEffect and the plain meaning", () => {
  const all = rows(), seen = new Set<string>();
  assert.equal(all.length, 120); assert.equal(new Set(all.map((row) => JSON.stringify(row))).size, 120, "no duplicate rows");
  for (const row of all) { assert.equal(replyWord(row), leaderWord(row), JSON.stringify(row)); assert.equal(replyWord(row), expected(row), JSON.stringify(row)); seen.add(replyWord(row)); }
  assert.deepEqual([...seen].sort(), ["applied", "partial", "refused"]);
  assert.ok(all.some((row) => row.vault === "none") && all.some((row) => row.vault === "gone"), "both states are present");
});
