import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { rig } from "./memory-fix3-helpers.ts";
import { TAB } from "./memory-fix1-helpers.ts";
import { tick } from "./round2-helpers.ts";
import { MAX_DRAFT_IDS, createDraftIds } from "../server/memory/draft-ids.ts";

// Fix round 4: H9 every owner memory message answers with a plain sentence when the files cannot be read (no path, no raw system text);
// H10 the server side of the idempotent save: a repeated add of one draft, and an edit that already equals the stored note.
const WU = ["C:", "Users"].join("\\");
const SECRET = WU + "\\private-owner\\AppData\\command-center\\config\\memory\\tab-alpha-dev.json";
const pathFree = (text: string) => assert.equal(/[\\/]|\bC:|private-owner|EACCES|ENOSPC|operation failed/.test(text), false, `no path or raw error in: ${text}`);
const notes = (x: Awaited<ReturnType<typeof rig>>) => (x.store.read(TAB) as any).memory.notes as Array<{ id: string; title: string; body: string }>;
let seq = 0;
// listMemory has no tabId (exact fields), so it is sent bare; every other message goes through the fixture's owner().
const send = async (x: Awaited<ReturnType<typeof rig>>, type: string, extra: Record<string, unknown>) => {
  if (type !== "listMemory") return x.owner(type, extra);
  const requestId = `fix6-list-${++seq}`; x.ws.message({ type, requestId }); await tick(8);
  return x.ws.messages.findLast((m: any) => m.requestId === requestId);
};

/** While set, looking at, opening or listing anything inside this data root's memory folder fails with `code` and a raw message that names a private path. */
function failMemoryReads(root: string, code: string) {
  const folder = join(root, "config", "memory").toLowerCase(), real = { lstatSync: fs.lstatSync, readdirSync: fs.readdirSync, openSync: fs.openSync };
  const hits = { count: 0 };
  const guard = <T extends (...args: any[]) => any>(fn: T) => ((target: any, ...rest: any[]) => {
    if (typeof target === "string" && target.toLowerCase().startsWith(folder)) { hits.count++; throw Object.assign(new Error(`${code}: operation failed, open '${SECRET}'`), { code }); }
    return fn(target, ...rest);
  }) as unknown as T;
  (fs as any).lstatSync = guard(real.lstatSync); (fs as any).readdirSync = guard(real.readdirSync); (fs as any).openSync = guard(real.openSync);
  syncBuiltinESMExports();
  return { hits, restore() { Object.assign(fs, real); syncBuiltinESMExports(); } };
}

// ---- H9 ----
for (const code of ["EACCES", "ENOSPC"]) {
  test(`MM fix6 H9: a ${code} while reading the saved notes reaches the page as a plain sentence for EVERY one of the ten owner messages (reads, writes, opening the store)`, async (t) => {
    const x = await rig(t);
    x.store.addNote(TAB, 0, { title: "One", body: "first" });
    const revision = x.revision(), seen = await x.read(), id = notes(x)[0].id;
    const sends: Array<[string, Record<string, unknown>]> = [
      ["listMemory", {}], ["getMemory", {}], ["addMemoryNote", { expectedRevision: revision, note: { title: "New", body: "text" } }],
      ["editMemoryNote", { expectedRevision: revision, noteId: id, note: { title: "One", body: "changed" } }], ["deleteMemoryNote", { expectedRevision: revision, noteId: id }],
      ["setMemoryEnabled", { expectedRevision: revision, enabled: false }], ["editMemoryHandover", { expectedRevision: revision, sourceHash: seen.handoverHash, content: "x" }],
      ["deleteMemoryHandover", { expectedRevision: revision, sourceHash: seen.handoverHash }], ["retryMemoryCopies", { expectedRevision: revision }],
      ["resolveMemoryCopy", { expectedRevision: revision, pendingId: "p1" }],
    ];
    const failing = failMemoryReads(x.f.testRoot, code);
    let walked = 0;
    try {
      for (const [type, fields] of sends) {
        walked++;
        const reply = await send(x, type, fields);
        assert.ok(reply, `${type} was answered`);
        const reasons = [reply.message, reply.reason, reply.changeResult?.recorded?.reason, reply.changeResult?.project?.reason, reply.changeResult?.vault?.reason].filter((text) => typeof text === "string");
        assert.ok(reasons.length > 0, `${type}: the answer says why (${JSON.stringify(reply).slice(0, 120)})`);
        for (const text of reasons) pathFree(text);
        if (type === "listMemory") assert.equal(reply.type, "error", "a list that cannot read the folder is an error, not a raw one");
      }
    } finally { failing.restore(); }
    assert.equal(walked, 10, "all ten messages were walked");
    assert.ok(failing.hits.count > 0, "the injected failure was reached");
    assert.equal(notes(x).length, 1, "nothing was changed");
  });
}
test("MM fix6 H9: control: our own plain refusals (unknown tab, stale revision) still reach the page word for word, reads and writes", async (t) => {
  const x = await rig(t);
  const unknown = await x.owner("getMemory", { tabId: "no-such-tab" });
  assert.equal(unknown.message, "Unknown tab");
  const stale = await send(x, "setMemoryEnabled", { expectedRevision: x.revision() + 3, enabled: false });
  assert.equal(stale.message, "These notes changed since you opened them. Reload and try again.");
});

// ---- H10a: idempotent add by draftId ----
const add = (x: Awaited<ReturnType<typeof rig>>, revision: number, draftId: string | undefined, note = { title: "Once", body: "only once" }) => send(x, "addMemoryNote", { expectedRevision: revision, note, ...(draftId === undefined ? {} : { draftId }) });
test("MM fix6 H10a: sending the same draft again (its first answer was lost) adds nothing and answers Already saved, even with a stale revision", async (t) => {
  const x = await rig(t);
  const before = x.revision(), first = await add(x, before, "draft-1");
  assert.equal(first.ok, true, JSON.stringify(first)); assert.equal(first.already, undefined);
  const again = await add(x, before, "draft-1");
  assert.equal(again.ok, true, JSON.stringify(again)); assert.equal(again.already, true, "answered as already saved");
  assert.equal(notes(x).length, 1, "exactly one note");
  assert.equal(x.revision(), before + 1, "the second send changed nothing");
  const other = await add(x, x.revision(), "draft-2", { title: "Two", body: "another draft" });
  assert.equal(other.ok, true); assert.equal(notes(x).length, 2, "a different draft is a different note");
  const bare = await add(x, x.revision(), undefined, { title: "Three", body: "no draft id" });
  assert.equal(bare.ok, true); assert.equal(notes(x).length, 3, "a send without a draft id still works as before");
});
test("MM fix6 H10a: the same draft sent twice while the first is still queued adds ONE note (the repeat waits its turn and then finds it)", async (t) => {
  const x = await rig(t);
  const revision = x.revision(), ask = (requestId: string) => x.ws.message({ type: "addMemoryNote", requestId, tabId: TAB, expectedRevision: revision, note: { title: "Q", body: "queued" }, draftId: "queued-1" });
  ask("q-1"); ask("q-2"); await tick(16);
  assert.equal(notes(x).length, 1, "one note");
  const answers = ["q-1", "q-2"].map((id) => x.ws.messages.findLast((m: any) => m.requestId === id));
  assert.deepEqual(answers.map((m: any) => m.ok), [true, true]); assert.deepEqual(answers.map((m: any) => m.already), [undefined, true]);
});
test("MM fix6 H10a2: a note the owner deleted is never brought back by a repeated send of its draft: a plain refusal, nothing created", async (t) => {
  const x = await rig(t);
  const before = x.revision(); await add(x, before, "draft-gone");
  const id = notes(x)[0].id;
  const removed = await send(x, "deleteMemoryNote", { expectedRevision: x.revision(), noteId: id });
  assert.equal(removed.ok, true);
  const again = await add(x, before, "draft-gone");
  assert.equal(again.type, "error"); assert.equal(again.message, "That note was already added and then removed.");
  assert.deepEqual(notes(x), [], "nothing was created");
});
test("MM fix6 H10a: only the last 100 draft ids are remembered per tab: the 101st send forgets the oldest and keeps the newest, and tabs do not share", () => {
  assert.equal(MAX_DRAFT_IDS, 100);
  const ids = createDraftIds(), a = "root|tab-a", b = "root|tab-b";
  for (let i = 0; i < 101; i++) ids.remember(a, `d${i}`, `note${i}`, i + 10);
  assert.equal(ids.find(a, "d0"), undefined, "the oldest was forgotten");
  assert.deepEqual(ids.find(a, "d1"), { noteId: "note1", revision: 11 }); assert.deepEqual(ids.find(a, "d100"), { noteId: "note100", revision: 110 });
  assert.equal(ids.find(b, "d100"), undefined, "another tab does not see it");
  ids.remember(a, "d100", "note100", 500);
  assert.deepEqual(ids.find(a, "d100"), { noteId: "note100", revision: 500 }, "a later save moves the remembered revision, same note");
});
test("MM fix6 H10a: draftId is an exact key: only addMemoryNote takes it, and a wrong type, a bad length or bad characters are refused with nothing stored", async (t) => {
  const x = await rig(t);
  const revision = x.revision();
  for (const bad of [123, null, "", "x".repeat(65), "has space", "a/b", "a\\b", "ünï", "a.b", {}]) {
    const reply = await send(x, "addMemoryNote", { expectedRevision: revision, note: { title: "t", body: "b" }, draftId: bad });
    assert.equal(reply.type, "error", `draftId ${JSON.stringify(bad)} is refused`); assert.match(reply.message, /draft id is 1 to 64/);
  }
  const wrongMessage = await send(x, "setMemoryEnabled", { expectedRevision: revision, enabled: false, draftId: "ok-id" });
  assert.equal(wrongMessage.type, "error"); assert.match(wrongMessage.message, /exactly these fields/);
  const unknownKey = await send(x, "addMemoryNote", { expectedRevision: revision, note: { title: "t", body: "b" }, draftId: "ok", extra: 1 });
  assert.match(unknownKey.message, /exactly these fields/);
  assert.deepEqual(notes(x), [], "nothing was stored by a refused message");
  const good = await add(x, revision, "A_valid-ID-64".padEnd(64, "z"));
  assert.equal(good.ok, true, "a 64 character id of allowed characters is accepted");
});

// ---- H10b: idempotent edit ----
test("MM fix6 H10b: an edit that already equals the stored note is a no-op success even with a stale revision; anything else stays a stale refusal", async (t) => {
  const x = await rig(t);
  await add(x, x.revision(), "e-1", { title: "T", body: "old" });
  const id = notes(x)[0].id, seen = x.revision();
  const first = await send(x, "editMemoryNote", { expectedRevision: seen, noteId: id, note: { title: "T", body: "new" } });
  assert.equal(first.ok, true); const after = x.revision(), stamp = notes(x)[0];
  const again = await send(x, "editMemoryNote", { expectedRevision: seen, noteId: id, note: { title: "T", body: "new" } });
  assert.equal(again.ok, true, JSON.stringify(again)); assert.equal(again.revision, after, "no new revision");
  assert.equal(x.revision(), after); assert.deepEqual(notes(x)[0], stamp, "the stored note was not touched");
  const different = await send(x, "editMemoryNote", { expectedRevision: seen, noteId: id, note: { title: "T", body: "third" } });
  assert.equal(different.type, "error"); assert.match(different.message, /changed since you opened/);
  assert.equal(notes(x)[0].body, "new");
  const gone = await send(x, "editMemoryNote", { expectedRevision: seen, noteId: "no-such-note", note: { title: "T", body: "new" } });
  assert.equal(gone.type, "error", "a stale edit of a note that is not there is still refused");
});

// ---- H10b: a handover edit is NOT idempotent ----
test("MM fix6 H10b: a handover edit sent again after the first was applied gets the honest stale refusal, never a success", async (t) => {
  const x = await rig(t);
  const seen = await x.read();
  const body = { expectedRevision: seen.revision, sourceHash: seen.handoverHash, content: "NEW-HANDOVER-SIX" };
  const first = await send(x, "editMemoryHandover", body);
  assert.equal(first.ok, true, JSON.stringify(first));
  const again = await send(x, "editMemoryHandover", body);
  assert.equal(again.type, "error", JSON.stringify(again)); assert.match(again.message, /changed since you opened|changed while|changed outside/i);
});
