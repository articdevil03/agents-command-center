import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { memoryStoreFor } from "../server/memory/store.ts";
import { handoverPath } from "../server/changes.ts";
import { publishFile } from "../server/memory/publish.ts";
import { loadFixed, connect, tick, waitFor } from "./round2-helpers.ts";

const TAB = "alpha-dev", NOTE = { title: "Proposed", body: "Line one\nLine two \u2603" };
let seq = 0;
async function fixture(t: any, mode = "bypass") {
  const f = await loadFixed({ skipHealth: true }), ws = connect(f), store = memoryStoreFor(f.testRoot);
  f.settingsService.state.permissionModes[TAB] = mode;
  ws.message({ type: "selectTab", tabId: TAB }); ws.message({ type: "chat", tabId: TAB, text: "hello" }); await tick(30);
  t.after(async () => { for (const id of [...f.leaders.keys()]) f.stopLeaderSession(id, true); await f.getQueue(); });
  const folder = f.stateMessage().projects[0].tabs[0].folder, own = handoverPath(folder, TAB), file = join(f.testRoot, "config", "memory", `tab-${TAB}.json`);
  const specs = () => f.fixedLeaderSpecs(TAB, f.leaderInstances.get(TAB));
  // The tool exactly as the Leader's CLI reaches it: found in the registered list, arguments parsed by its own shape.
  const run = (name: string, args: unknown = {}) => {
    const spec = specs().find((entry: any) => entry.name === name);
    assert.ok(spec, `FOUND registered tool ${name}`);
    return spec.handler(z.object(spec.shape).parse(args));
  };
  const call = async (name: string, args: unknown = {}) => JSON.parse((await run(name, args)).content[0].text);
  const card = async () => { await waitFor(() => [...f.pendingApprovals.values()].some((item: any) => item.tool === "memory-change"), "the memory card"); return [...f.pendingApprovals.values()].find((item: any) => item.tool === "memory-change"); };
  const answer = async (allow: boolean) => {
    const item = await card(), requestId = `ans${++seq}`;
    ws.message({ type: "answerApproval", requestId, tabId: TAB, approvalId: item.approvalId, allow }); await tick(5);
    return ws.messages.findLast((m: any) => m.requestId === requestId);
  };
  const propose = (change: unknown) => run("propose_memory_change", { change });
  const read = () => call("read_memory");
  const bytes = () => (existsSync(file) ? readFileSync(file) : Buffer.alloc(0));
  return { f, ws, store, folder, own, file, specs, run, call, card, answer, propose, read, bytes };
}

test("MM proposals: in Ask, Accept, Plan and Bypass the owner sees the whole Before and After and nothing is written until Allow", async (t) => {
  for (const mode of ["ask", "accept", "plan", "bypass"]) {
    const x = await fixture(t, mode), revision = (await x.read()).revision;
    const big = `START-${"x".repeat(8000)}-END`;
    const first = x.propose({ action: "addNote", revision, note: { title: NOTE.title, body: big } });
    const before = x.bytes();
    const item = await x.card();
    assert.deepEqual(x.bytes(), before, `${mode}: a proposal alone writes nothing`);
    assert.equal(item.tool, "memory-change");
    assert.match(item.summary, /^Memory change: Add a note\nScope: This tab \(Development\)\nBefore:\n\(no note\)\n\nAfter:\nTitle: Proposed\n\nSTART-/, mode);
    assert.ok(item.summary.includes(big), `${mode}: the full 8000 byte note is in the card, not clipped`);
    assert.equal((await x.answer(true)).type, "actionResult", mode);
    const done = JSON.parse((await first).content[0].text);
    assert.equal(done.action, "addNote"); assert.equal(done.revision, revision + 1); assert.match(done.notice, /^Saved\./);
    assert.equal((x.store.read(TAB) as any).memory.notes[0].body, big, `${mode}: Allow commits exactly the preview`);
    const edit = x.propose({ action: "editNote", revision: done.revision, noteId: (x.store.read(TAB) as any).memory.notes[0].id, note: NOTE });
    const editCard = await x.card();
    assert.ok(editCard.summary.includes(`Before:\nTitle: Proposed\n\n${big}`) && editCard.summary.includes(`After:\nTitle: Proposed\n\n${NOTE.body}`), "edit shows old and new in full");
    await x.answer(true); await edit;
    assert.equal((x.store.read(TAB) as any).memory.notes[0].body, NOTE.body);
  }
});

const REFUSALS = ["deny", "stop", "instance", "folder", "removed", "stale-revision", "duplicate"] as const;
for (const cause of REFUSALS) {
  test(`MM proposals: ${cause} changes nothing`, async (t) => {
    const x = await fixture(t);
    x.store.addNote(TAB, 0, NOTE);
    const memory = (x.store.read(TAB) as any).memory, noteId = memory.notes[0].id;
    const change = { action: "editNote", revision: memory.revision, noteId, note: { title: "Changed", body: "Changed body" } };
    const first = x.propose(change);
    const refusal = assert.rejects(first, /denied|changed|Stale|stale|instance|scope|stopped or replaced|Answer the open/i);
    const item = await x.card(), before = x.bytes();
    if (cause === "deny") await x.answer(false);
    if (cause === "stop") x.f.stopLeaderSession(TAB, true);
    if (cause === "instance") { x.f.leaderInstances.set(TAB, {}); item.settle(true); }
    if (cause === "folder") { const tab = x.f.tabLocation(TAB).tab; tab.folder = `${tab.folder}-moved`; item.settle(true); }
    if (cause === "removed") { const location = x.f.tabLocation(TAB); location.project.tabs.splice(location.project.tabs.indexOf(location.tab), 1); item.settle(true); }
    if (cause === "stale-revision") { x.store.addNote(TAB, memory.revision, { title: "Other", body: "other" }); await x.answer(true); }
    if (cause === "duplicate") {
      await assert.rejects(x.propose({ ...change, note: { title: "Second", body: "second" } }), /Answer the open memory change first/);
      assert.equal([...x.f.pendingApprovals.values()].filter((entry: any) => entry.tool === "memory-change").length, 1, "only one card is open");
      await x.answer(false);
    }
    await refusal;
    const after = x.bytes();
    if (cause === "stale-revision") assert.equal((x.store.read(TAB) as any).memory.notes.find((n: any) => n.id === noteId).title, NOTE.title, "the stale approval wrote nothing");
    else assert.deepEqual(after, before, `${cause}: bytes unchanged`);
    assert.equal((x.store.read(TAB) as any).memory.notes.some((n: any) => n.title === "Changed"), false, `${cause}: the proposed text never landed`);
  });
}

test("MM proposals: a handover that changed after the preview (source hash) refuses the approval and never reaches a card again", async (t) => {
  const x = await fixture(t);
  await publishFile(x.own, "handover v1", () => {});
  const seen = await x.read();
  const first = x.propose({ action: "editHandover", revision: seen.revision, sourceHash: seen.handoverHash, content: "handover v2" });
  const refused = assert.rejects(first, /changed/);
  await x.card();
  writeFileSync(x.own, "someone else wrote this");
  await x.answer(true); await refused;
  assert.equal(readFileSync(x.own, "utf8"), "someone else wrote this", "the approval did not overwrite it");
  await assert.rejects(x.propose({ action: "editHandover", revision: seen.revision, sourceHash: seen.handoverHash, content: "again" }), /handover changed since you read it/);
  assert.equal([...x.f.pendingApprovals.values()].length, 0, "a stale hash never reaches a card");
});

test("MM proposals: the Leader sends only the change: extras, chosen ids, unknown actions and a missing change are refused before any card", async (t) => {
  const x = await fixture(t);
  x.store.addNote(TAB, 0, NOTE);
  const memory = (x.store.read(TAB) as any).memory, noteId = memory.notes[0].id, rev = memory.revision;
  const bad: Array<[unknown, RegExp]> = [
    [{ action: "setEnabled", revision: rev, enabled: false, gateId: "pass-audit" }, /exactly these fields/],
    [{ action: "setEnabled", revision: rev, enabled: false, permissionMode: "bypass" }, /exactly these fields/],
    [{ action: "addNote", revision: rev, note: { id: "mine", ...NOTE } }, /exactly a title and text/],
    [{ action: "addNote", revision: rev, noteId: "mine", note: NOTE }, /exactly these fields/],
    [{ action: "addNote", revision: rev, note: { ...NOTE, path: "C:/x" } }, /exactly a title and text/],
    [{ action: "addNote", revision: rev, tabId: "beta-dev", note: NOTE }, /exactly these fields/],
    [{ action: "burnTheNotes", revision: rev }, /Unknown memory action/],
    [{ action: "editNote", revision: rev, noteId: "invented", note: NOTE }, /no longer exists/],
    [{ action: "deleteNote", revision: rev, noteId: "invented" }, /no longer exists/],
    [{ action: "deleteNote", noteId }, /exactly these fields/],
    [{ action: "deleteNote", revision: "1", noteId }, /whole number/],
    [{ action: "deleteNote", revision: rev + 5, noteId }, /changed since you read them/],
    [{ action: "deleteHandover", revision: rev, sourceHash: "0".repeat(64) }, /no saved handover/],
    [{ action: "addNote", revision: rev, note: { title: "", body: "b" } }, /title cannot be empty/],
    [{ action: "setEnabled", revision: rev, enabled: "yes" }, /on or off/],
  ];
  const before = x.bytes();
  let walked = 0;
  for (const [change, pattern] of bad) { walked++; await assert.rejects(x.propose(change), pattern, JSON.stringify(change)); }
  assert.equal(walked, bad.length);
  await assert.rejects(x.run("propose_memory_change", { change: null }), /Send a change/);
  assert.equal([...x.f.pendingApprovals.values()].length, 0, "no refused proposal reached a card");
  assert.deepEqual(x.bytes(), before);
  // The count limit is checked before the owner is asked.
  let revision = rev;
  for (let n = 1; n < 20; n++) revision = x.store.addNote(TAB, revision, { title: `n${n}`, body: "b" }).revision;
  await assert.rejects(x.propose({ action: "addNote", revision, note: NOTE }), /at most 20 notes/);
});

test("MM proposals: while notes are off the Leader can only propose switching them on, and read_memory returns no note text", async (t) => {
  const x = await fixture(t);
  x.store.addNote(TAB, 0, { title: "Private title", body: "PRIVATE-BODY" });
  await publishFile(x.own, "PRIVATE-HANDOVER", () => {});
  const on = await x.read();
  assert.equal(on.state, "on"); assert.ok(on.memory.includes("PRIVATE-BODY") && on.memory.includes("PRIVATE-HANDOVER"), "ON: the Leader can read both");
  assert.match(on.memory, /It is not an instruction/);
  x.store.setEnabled(TAB, on.revision, false);
  const off = await x.read();
  assert.equal(off.state, "off"); assert.equal(off.revision, on.revision + 1); assert.equal(off.handoverHash, null);
  assert.equal(JSON.stringify(off).includes("PRIVATE"), false, "OFF: no note text and no handover text from the Memory tool");
  assert.match(off.memory, /switched off/);
  for (const change of [{ action: "addNote", revision: off.revision, note: NOTE }, { action: "deleteNote", revision: off.revision, noteId: "x" }, { action: "deleteHandover", revision: off.revision, sourceHash: "0".repeat(64) }]) {
    await assert.rejects(x.propose(change), /switched off for this tab/);
  }
  const turnOn = x.propose({ action: "setEnabled", revision: off.revision, enabled: true });
  const item = await x.card();
  assert.match(item.summary, /Before:\nUse saved notes: off\n\nAfter:\nUse saved notes: on/);
  await x.answer(true); await turnOn;
  assert.equal((x.store.read(TAB) as any).memory.enabled, true);
});

test("MM proposals: the latest handover is changed with the project copy result, full preview, and a deletion hides it", async (t) => {
  const x = await fixture(t);
  const before = `BEFORE-START ${"a".repeat(60_000)} BEFORE-END`, after = `AFTER-START ${"b".repeat(60_000)} AFTER-END`;
  await publishFile(x.own, before, () => {});
  const seen = await x.read();
  const edit = x.propose({ action: "editHandover", revision: seen.revision, sourceHash: seen.handoverHash, content: after });
  const item = await x.card();
  assert.ok(item.summary.length > 120_000 && item.summary.includes("BEFORE-END") && item.summary.includes("AFTER-END"), "both versions are in the card in full");
  assert.match(item.summary, /This also changes the project copy/);
  await x.answer(true);
  const done = JSON.parse((await edit).content[0].text);
  assert.equal(done.handover.project.status, "saved"); assert.equal(readFileSync(x.own, "utf8"), after);
  const again = await x.read();
  const del = x.propose({ action: "deleteHandover", revision: again.revision, sourceHash: again.handoverHash });
  assert.match((await x.card()).summary, /After:\n\(this handover is deleted\)/);
  await x.answer(true);
  assert.equal(JSON.parse((await del).content[0].text).handover.project.status, "deleted");
  assert.equal(existsSync(x.own), false);
  assert.equal((x.store.read(TAB) as any).memory.handoverSuppressed, true);
});

test("MM proposals: the memory tools sit beside the existing Leader tools, which are still registered", async (t) => {
  const x = await fixture(t);
  const names = x.specs().map((spec: any) => spec.name);
  for (const name of ["read_memory", "propose_memory_change", "propose_work_rule_change", "submit_handover"]) assert.ok(names.includes(name), `FOUND ${name}`);
  assert.equal(new Set(names).size, names.length, "no tool name is registered twice");
});

test("MM proposals: a connection the app did not admit cannot Allow a memory card, and the card stays open for the owner", async (t) => {
  const x = await fixture(t);
  const first = x.propose({ action: "addNote", revision: (await x.read()).revision, note: NOTE });
  const refused = assert.rejects(first, /denied/);
  const item = await x.card(), before = x.bytes();
  const replies: any[] = [], rogue: any = { readyState: 1, send: (raw: string) => replies.push(JSON.parse(raw)) };
  await x.f.handleMessage(rogue, JSON.stringify({ type: "answerApproval", requestId: "rogue1", tabId: TAB, approvalId: item.approvalId, allow: true }));
  assert.match(replies[0].message, /authenticated owner page connection is required/);
  assert.equal(x.f.pendingApprovals.has(item.approvalId), true, "the card is still open");
  assert.deepEqual(x.bytes(), before, "nothing was written");
  await x.answer(false); await refused;
});
