import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { TAB, leaderFixture } from "./memory-fix1-helpers.ts";
import { waitFor, tick } from "./round2-helpers.ts";

// Fix round 2, G9: the Leader and the owner's page can never choose a note id. A top-level `id` and an `id` inside the note are both refused, and a real
// add gets a server-made id, never the one that was offered.
const NOTE = { title: "Proposed", body: "Line one" };
const CHOSEN = "chosen-by-the-sender";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const notes = (x: Awaited<ReturnType<typeof leaderFixture>>) => (x.store.read(TAB) as any).memory.notes as Array<{ id: string; title: string }>;

test("MM fix3 G9: a Leader's addNote proposal with a top-level id, or an id inside the note, is refused before any card, and a real one gets a generated id", async (t) => {
  const x = await leaderFixture(t);
  await x.say("hello");
  const propose = (change: unknown) => x.spec("propose_memory_change").handler({ change });
  const revision = x.revision();
  const bad: Array<[string, unknown, RegExp]> = [
    ["a top-level id", { action: "addNote", revision, id: CHOSEN, note: NOTE }, /exactly these fields/],
    ["an id inside the note", { action: "addNote", revision, note: { id: CHOSEN, ...NOTE } }, /exactly a title and text/],
    ["both", { action: "addNote", revision, id: CHOSEN, note: { id: CHOSEN, ...NOTE } }, /exactly these fields/],
  ];
  let walked = 0;
  // A refused proposal ends at once. One that was accepted would wait for the owner's card: that is a failure of this walk, never a hang.
  for (const [label, change, pattern] of bad) {
    walked++;
    const settled = await Promise.race([propose(change).then(() => "resolved", (error: Error) => error), new Promise((done) => setTimeout(() => done("waiting for an owner's answer"), 400))]);
    assert.ok(settled instanceof Error, `${label} was refused at once (got: ${String(settled)})`);
    assert.match(settled.message, pattern, label);
  }
  assert.equal(walked, bad.length);
  assert.equal([...x.f.pendingApprovals.values()].length, 0, "no refused proposal reached a card");
  assert.deepEqual(notes(x), [], "no note was made");
  const good = propose({ action: "addNote", revision, note: NOTE });
  await waitFor(() => [...x.f.pendingApprovals.values()].some((item: any) => item.tool === "memory-change"), "the card of the valid proposal");
  const card = [...x.f.pendingApprovals.values()].find((item: any) => item.tool === "memory-change") as any;
  x.ws.message({ type: "answerApproval", requestId: "g9-allow", tabId: TAB, approvalId: card.approvalId, allow: true }); await good;
  assert.equal(notes(x).length, 1); assert.match(notes(x)[0].id, UUID, "the id was made by the server");
  assert.notEqual(notes(x)[0].id, CHOSEN);
});

test("MM fix3 G9: the owner's page cannot choose a note id either: a top-level id and an id inside the note are refused, and the added note gets a generated id", async (t) => {
  const x = await leaderFixture(t);
  const send = async (message: Record<string, unknown>) => {
    const requestId = `g9-${Math.random().toString(36).slice(2)}`; x.ws.message({ type: "addMemoryNote", requestId, tabId: TAB, ...message }); await tick(8);
    return x.ws.messages.findLast((m: any) => m.requestId === requestId);
  };
  const revision = x.revision();
  const top = await send({ expectedRevision: revision, note: NOTE, id: CHOSEN });
  assert.equal(top.type, "error"); assert.match(top.message, /exactly these fields/);
  const inner = await send({ expectedRevision: revision, note: { id: CHOSEN, ...NOTE } });
  assert.equal(inner.type, "error"); assert.match(inner.message, /exactly a title and text/);
  assert.deepEqual(notes(x), [], "nothing was stored by a refused message");
  const ok = await send({ expectedRevision: revision, note: NOTE });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(notes(x).length, 1); assert.match(notes(x)[0].id, UUID); assert.notEqual(notes(x)[0].id, CHOSEN);
});
