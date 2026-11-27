import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { ChatStore } from "../server/chat-store.ts";
import { loadFixed, connect, tick, waitFor } from "./round2-helpers.ts";

// Final audit finding 4: Undo Clear restores the transcript saved before the Clear, so it must refuse when another window has written to the chat
// since (the transcript is no longer exactly "the Clear + 0"); it never erases that newer work.
const disk = (server: any, tabId = "alpha-dev") => new ChatStore(path.join(server.testRoot, "chats")).snapshot(tabId);
const rejected = (ws: any) => ws.messages.findLast((message: any) => message.type === "chatUndoRejected");

test("AF chat: window two chats after window one cleared: window one's Undo is refused and the new work is still on disk", async () => {
  const server = await loadFixed({ skipHealth: true }), one = connect(server), two = connect(server);
  one.message({ type: "chat", tabId: "alpha-dev", text: "old work" });
  await tick();
  await waitFor(() => !server.activeLeaderTurns.has("alpha-dev"), "the first answer ends");
  const before = disk(server);
  one.message({ type: "clear", tabId: "alpha-dev" });
  const cleared = disk(server);
  assert.equal(cleared.revision, before.revision + 1);
  two.message({ type: "chat", tabId: "alpha-dev", text: "fresh work from the other window" });
  await tick();
  await waitFor(() => !server.activeLeaderTurns.has("alpha-dev"), "the fresh answer ends");
  const fresh = disk(server);
  assert.ok(fresh.revision > cleared.revision, "the other window wrote to the transcript");
  const restoredBefore = one.messages.filter((message: any) => message.type === "chatRestored").length;
  one.message({ type: "undoClear", tabId: "alpha-dev" });
  assert.equal(rejected(one)?.tabId, "alpha-dev", "Undo was refused and said so");
  assert.equal(one.messages.filter((message: any) => message.type === "chatRestored").length, restoredBefore, "nothing was restored");
  assert.deepEqual(disk(server), fresh, "the transcript on disk is the fresh work, untouched");
  assert.ok(fresh.messages.some((message) => message.text.includes("fresh work from the other window")), "the other window's message is still there");
  assert.equal(server.pendingClearUndos.has("alpha-dev"), false, "the refused snapshot is not kept as a live Undo");
});

test("AF chat: a Leader session started after the Clear is NOT stopped by a refused Undo", async () => {
  const server = await loadFixed({ skipHealth: true }), one = connect(server), two = connect(server);
  one.message({ type: "chat", tabId: "alpha-dev", text: "old work" });
  await tick();
  await waitFor(() => !server.activeLeaderTurns.has("alpha-dev"), "the first answer ends");
  one.message({ type: "clear", tabId: "alpha-dev" });
  two.message({ type: "chat", tabId: "alpha-dev", text: "fresh work" });
  await tick();
  await waitFor(() => !server.activeLeaderTurns.has("alpha-dev"), "the fresh answer ends");
  assert.equal(server.leaders.has("alpha-dev"), true, "a fresh Leader exists");
  const stops = server.leaderHandles.map((handle: any) => handle.stopCalls);
  one.message({ type: "undoClear", tabId: "alpha-dev" });
  assert.equal(server.leaders.has("alpha-dev"), true, "the refused Undo left the Leader alone");
  assert.deepEqual(server.leaderHandles.map((handle: any) => handle.stopCalls), stops, "no stop call was made");
});

test("AF chat: control: an Undo with nothing written since the Clear still restores, from either window", async () => {
  const server = await loadFixed({ skipHealth: true }), one = connect(server), two = connect(server);
  one.message({ type: "chat", tabId: "alpha-dev", text: "keep this" });
  await tick();
  await waitFor(() => !server.activeLeaderTurns.has("alpha-dev"), "the answer ends");
  const before = disk(server);
  one.message({ type: "clear", tabId: "alpha-dev" });
  two.message({ type: "undoClear", tabId: "alpha-dev" });
  assert.deepEqual(disk(server), before);
  assert.equal(rejected(two), undefined);
});
