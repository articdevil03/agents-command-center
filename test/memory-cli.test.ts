import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { memoryBlock } from "./memory-block.ts";

// The fixture pins the data root itself and must load the server first: everything else is imported after it.
const { setup, state, turns } = await import("./pack-a-fix8-fixture.ts");
const { memoryStoreFor } = await import("../server/memory/store.ts");
const { fixedLeaderSpecs } = await import("../server/main/fixed-task-tools.ts");

// End to end through the real Codex adapter: sendLeaderTurn -> the adapter -> a fake app-server peer that records the exact turn it was sent.
// (memory-context.test.ts covers the same delivery through the Claude-style fake Leader; this proves the text survives a real adapter.)
const textOf = (start: any) => start.params.input.map((part: any) => part.text ?? "").join("");
const until = async (check: () => boolean, what: string) => { for (let n = 0; n < 300 && !check(); n++) await new Promise((done) => setImmediate(done)); assert.ok(check(), what); };
async function send(f: any, text: string, peerIndex: number, turn: number) {
  const reply = turns.sendLeaderTurn(f.tab.id, text);
  await until(() => f.peers[peerIndex]?.starts.length === turn, `peer ${peerIndex} got turn ${turn}`);
  const sent = textOf(f.peers[peerIndex].starts[turn - 1]);
  f.peers[peerIndex].complete(); assert.equal(await reply, true);
  return sent;
}

test("MM cli: notes reach the real adapter's turn, an edit or OFF starts a new session, and the old text never goes into a new turn", async (t) => {
  const f = await setup(t), store = memoryStoreFor(f.root);
  store.addNote(f.tab.id, 0, { title: "CLI note", body: "CLI-NOTE-OLD" });
  // The Leader started before the note existed (setup's first message), so the note replaces it before the next message.
  const second = await send(f, "second message", 1, 1);
  assert.equal(f.peers.length, 2, "a note added after the Leader's first message replaced that Leader");
  const block = memoryBlock(second)!;
  assert.ok(block, "FOUND the block in the turn the peer received");
  assert.deepEqual(block.data.notes.map((n: any) => n.body), ["CLI-NOTE-OLD"]); assert.equal(block.revision, 1);
  const again = await send(f, "same notes", 1, 2);
  assert.equal(f.peers.length, 2, "the same session answers while nothing changed");
  assert.deepEqual(memoryBlock(again)!.data.notes.map((n: any) => n.body), ["CLI-NOTE-OLD"], "and every message still carries the current copy");
  const id = (store.read(f.tab.id) as any).memory.notes[0].id;
  store.editNote(f.tab.id, 1, id, { title: "CLI note", body: "CLI-NOTE-NEW" });
  const third = await send(f, "third message", 2, 1);
  assert.equal(f.peers.length, 3, "the edit replaced the Leader before its next message");
  assert.deepEqual(memoryBlock(third)!.data.notes.map((n: any) => n.body), ["CLI-NOTE-NEW"]);
  store.setEnabled(f.tab.id, 2, false);
  const fourth = await send(f, "fourth message", 3, 1);
  assert.equal(f.peers.length, 4, "OFF replaced the Leader that had seen the notes");
  assert.equal(memoryBlock(fourth), null); assert.match(fourth, /^Saved notes are switched off for this tab by the owner/m);
  assert.equal(fourth.includes("first read the existing handover"), false);
  // The tool of the Leader that is current now (f.tool holds the first Leader's, which was replaced).
  const spec = fixedLeaderSpecs(f.tab.id, state.leaderInstances.get(f.tab.id)!).find((entry) => entry.name === "read_memory");
  assert.ok(spec, "FOUND the registered read_memory");
  const off = JSON.parse((await spec.handler({})).content[0].text);
  assert.equal(off.state, "off"); assert.equal(JSON.stringify(off).includes("CLI-NOTE"), false, "read_memory gives no text while OFF");
  assert.equal(state.pendingApprovals.size, 0);
});
