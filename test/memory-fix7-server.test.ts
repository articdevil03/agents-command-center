import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { scratchDir } from "./temp-root.ts";
import { loadFixed, connect, tick } from "./round2-helpers.ts";
import { rig } from "./memory-fix3-helpers.ts";
import { TAB } from "./memory-fix1-helpers.ts";

// Fix round 5. R1: the same draft sent again with other text edits that SAME note (never dropped, never a second note). R3: a failed Memory receipt
// after a Save reaches the page as a plain sentence, no private path and no raw system text.
type Rig = Awaited<ReturnType<typeof rig>>;
const notes = (x: Rig) => (x.store.read(TAB) as any).memory.notes as Array<{ id: string; title: string; body: string; updatedAt: string }>;
const add = (x: Rig, revision: number, draftId: string, note: { title: string; body: string }) => x.owner("addMemoryNote", { expectedRevision: revision, note, draftId });

test("MM fix7 R1a: the same draft sent again with CHANGED text edits that same note (second text stored, one note, revision up, answered updated), never already-saved", async (t) => {
  const x = await rig(t);
  const first = await add(x, x.revision(), "draft-r1", { title: "T", body: "first" });
  assert.equal(first.ok, true, JSON.stringify(first)); assert.equal(first.already, undefined); assert.equal(first.updated, undefined);
  const id = notes(x)[0].id, afterFirst = x.revision();
  const again = await add(x, afterFirst - 1, "draft-r1", { title: "T2", body: "second" }); // the page's revision is stale: its first answer was lost
  assert.equal(again.ok, true, JSON.stringify(again)); assert.equal(again.updated, true, "the reply says the note was updated"); assert.equal(again.already, undefined, "not claimed as already saved");
  assert.deepEqual(notes(x).map((n) => [n.id, n.title, n.body]), [[id, "T2", "second"]], "the SAME note now holds the second text; no second note");
  assert.equal(x.revision(), afterFirst + 1, "the edit bumped the revision once");
  assert.equal(again.revision, x.revision());
  const third = await add(x, x.revision(), "draft-r1", { title: "T2", body: "second" });
  assert.equal(third.already, true, "a third send with the stored text is already saved"); assert.equal(third.updated, undefined);
  assert.equal(x.revision(), afterFirst + 1, "and changes nothing");
});
test("MM fix7 R1b: the same draft sent again with EQUAL text stays 'already saved' and changes nothing; a bad changed text is refused by the normal rules and the stored note is kept", async (t) => {
  const x = await rig(t);
  await add(x, x.revision(), "draft-r1b", { title: "Keep", body: "same" });
  const before = x.revision(), stamp = notes(x)[0].updatedAt;
  const same = await add(x, before - 1, "draft-r1b", { title: "Keep", body: "same" });
  assert.equal(same.ok, true); assert.equal(same.already, true); assert.equal(same.updated, undefined);
  assert.equal(x.revision(), before, "nothing changed"); assert.equal(notes(x)[0].updatedAt, stamp);
  const bad = await add(x, before, "draft-r1b", { title: "", body: "no title" });
  assert.equal(bad.type, "error", "a changed text goes through the normal validation");
  assert.deepEqual(notes(x).map((n) => [n.title, n.body]), [["Keep", "same"]], "the stored note is untouched by the refused send");
});
test("MM fix7 R1: a draft whose note was deleted meanwhile is still the plain refusal even with changed text, and creates nothing", async (t) => {
  const x = await rig(t);
  await add(x, x.revision(), "draft-gone7", { title: "A", body: "one" });
  await x.owner("deleteMemoryNote", { expectedRevision: x.revision(), noteId: notes(x)[0].id });
  const again = await add(x, x.revision(), "draft-gone7", { title: "A", body: "two" });
  assert.equal(again.type, "error"); assert.equal(again.message, "That note was already added and then removed.");
  assert.deepEqual(notes(x), []);
});

// ---- R1 across windows: the retry never overwrites what another window saved in between ----
const second = (x: Rig) => {
  const ws = connect(x.f); let n = 0;
  return { ws, send: async (type: string, extra: Record<string, unknown>) => { const requestId = `fx7-b-${++n}`; ws.message({ type, requestId, tabId: TAB, ...extra }); await tick(8); return ws.messages.findLast((m: any) => m.requestId === requestId); } };
};
const stored = (x: Rig) => notes(x).map((n) => [n.title, n.body]);
test("MM fix7 R1c: another window edited the note after the draft was saved: a changed retry with the stale revision is refused (noteId kept) and that edit survives", async (t) => {
  const x = await rig(t), b = second(x);
  const sent = x.revision(); await add(x, sent, "draft-win", { title: "A", body: "from window one" });
  const id = notes(x)[0].id;
  const other = await b.send("editMemoryNote", { expectedRevision: x.revision(), noteId: id, note: { title: "A", body: "from window two" } });
  assert.equal(other.ok, true, JSON.stringify(other));
  const afterOther = x.revision();
  const retry = await add(x, sent, "draft-win", { title: "A", body: "late text of window one" });
  assert.equal(retry.type, "error", JSON.stringify(retry)); assert.match(retry.message, /changed since you opened/); assert.equal(retry.noteId, id, "the refusal still names the note");
  assert.deepEqual(stored(x), [["A", "from window two"]], "the other window's edit is kept"); assert.equal(x.revision(), afterOther, "nothing was written");
});
test("MM fix7 R1d: repeated changed retries after a lost reply each update the same note (the remembered save revision moves with every success)", async (t) => {
  const x = await rig(t), sent = x.revision();
  await add(x, sent, "draft-rep", { title: "A", body: "one" });
  const id = notes(x)[0].id;
  for (const body of ["two", "three", "four"]) {
    const retry = await add(x, sent, "draft-rep", { title: "A", body });
    assert.equal(retry.ok, true, `${body}: ${JSON.stringify(retry)}`); assert.equal(retry.updated, true); assert.equal(retry.noteId, id);
  }
  assert.deepEqual(stored(x), [["A", "four"]], "one note holds the last text");
  assert.equal(x.revision(), sent + 4, "one add and three edits");
});
test("MM fix7 R1e: after another window's edit, a retry that carries the CURRENT revision applies its text, and a same-text retry stays a no-op success", async (t) => {
  const x = await rig(t), b = second(x), sent = x.revision();
  await add(x, sent, "draft-fresh", { title: "A", body: "mine" });
  const id = notes(x)[0].id;
  await b.send("editMemoryNote", { expectedRevision: x.revision(), noteId: id, note: { title: "A", body: "theirs" } });
  const same = await add(x, sent, "draft-fresh", { title: "A", body: "theirs" }), before = x.revision();
  assert.equal(same.ok, true, JSON.stringify(same)); assert.equal(same.already, true); assert.equal(x.revision(), before, "same text changes nothing");
  const fresh = await add(x, x.revision(), "draft-fresh", { title: "A", body: "decided after reading theirs" });
  assert.equal(fresh.ok, true, JSON.stringify(fresh)); assert.equal(fresh.updated, true);
  assert.deepEqual(stored(x), [["A", "decided after reading theirs"]]);
  const stale = await add(x, sent, "draft-fresh", { title: "A", body: "one more late text" });
  assert.equal(stale.ok, true, "the retry of a lost reply after the fresh save still works: nothing else changed since");
});
test("MM fix7 R1f: the other window deletes the note, then a changed retry with its stale revision is the plain refusal and nothing comes back", async (t) => {
  const x = await rig(t), b = second(x), sent = x.revision();
  await add(x, sent, "draft-del", { title: "A", body: "one" });
  await b.send("deleteMemoryNote", { expectedRevision: x.revision(), noteId: notes(x)[0].id });
  const retry = await add(x, sent, "draft-del", { title: "A", body: "two" });
  assert.equal(retry.type, "error"); assert.equal(retry.message, "That note was already added and then removed."); assert.deepEqual(notes(x), []);
});

// ---- R3 ----
const WU = ["C:", "Users"].join("\\");
const SECRET = WU + "\\private-owner\\AppData\\command-center\\config\\memory\\tab-alpha-dev.json";
for (const code of ["EACCES", "ENOSPC"]) {
  test(`MM fix7 R3: a ${code} while recording the Save's Memory receipt reaches the page as a plain notice (no path separator, no raw message)`, async (t) => {
    const f = await loadFixed({ skipHealth: true, hangSave: true }), ws = connect(f), tabId = "alpha-dev", vaultRoot = scratchDir("cc-mm7-vault-");
    f.settingsService.state.vault.path = vaultRoot; f.settingsService.state.permissionModes[tabId] = "bypass";
    ws.message({ type: "chat", tabId, text: "current work" }); await tick(30);
    t.after(async () => { for (const id of [...f.leaders.keys()]) f.stopLeaderSession(id, true); await f.flush(); });
    ws.message({ type: "save", tabId }); await tick(2);
    const requestId = f.chats.at(-1).text.match(/with requestId ([a-f0-9-]+)\./)?.[1];
    assert.ok(requestId, "FOUND the Save request id");
    const spec = f.fixedLeaderSpecs(tabId, f.leaderInstances.get(tabId)).find((s: any) => s.name === "submit_handover");
    assert.ok(spec, "FOUND registered submit_handover");
    const folder = join(f.testRoot, "config", "memory").toLowerCase(), realOpen = fs.openSync, hits = { count: 0 };
    (fs as any).openSync = ((target: any, flags: any, ...rest: any[]) => {
      if (typeof target === "string" && target.toLowerCase().startsWith(folder) && flags === "wx") { hits.count++; throw Object.assign(new Error(`${code}: operation failed, open '${SECRET}'`), { code }); }
      return (realOpen as any)(target, flags, ...rest);
    }) as typeof fs.openSync;
    syncBuiltinESMExports();
    try { await spec.handler({ requestId, content: "new handover" }); } finally { (fs as any).openSync = realOpen; syncBuiltinESMExports(); }
    assert.ok(hits.count > 0, "the injected failure was reached");
    const notices = ws.messages.filter((m: any) => m.type === "chatNotice" && /Memory record/.test(m.message));
    assert.equal(notices.length, 1, "the page was told the Memory record failed");
    const text = notices[0].message as string;
    assert.equal(/[\\/]|\bC:|private-owner|EACCES|ENOSPC|operation failed/.test(text), false, `no path or raw error in: ${text}`);
    assert.match(text, /^Saved\. The Memory record of this handover could not be updated: /);
  });
}
