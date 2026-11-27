import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createMemoryStore, memoryStoreFor } from "../server/memory/store.ts";
import { handoverPath } from "../server/changes.ts";
import { publishFile } from "../server/memory/publish.ts";
import { sha256 } from "../server/memory/schema.ts";
import { loadFixed, connect, tick } from "./round2-helpers.ts";

const TAB = "alpha-dev", NOTE = { title: "Owner note", body: "Line one\nLine two ☃" };
const ALL = ["listMemory", "getMemory", "addMemoryNote", "editMemoryNote", "deleteMemoryNote", "setMemoryEnabled", "editMemoryHandover", "deleteMemoryHandover", "retryMemoryCopies", "resolveMemoryCopy"];
let seq = 0;
async function fixture(t: any) {
  const f = await loadFixed({ skipHealth: true }), ws = connect(f), store = memoryStoreFor(f.testRoot);
  t.after(async () => { for (const id of [...f.leaders.keys()]) f.stopLeaderSession(id, true); await f.getQueue(); });
  ws.message({ type: "selectTab", tabId: TAB }); await tick(5);
  const folder = f.stateMessage().projects[0].tabs[0].folder, own = handoverPath(folder, TAB);
  const file = join(f.testRoot, "config", "memory", `tab-${TAB}.json`);
  // Send one message and return the answer that carries its request id (a reply or an error).
  const send = async (type: string, extra: Record<string, unknown> = {}, from = ws) => {
    const requestId = `mem${++seq}`;
    from.message({ type, requestId, tabId: TAB, ...extra }); await tick(8);
    return from.messages.findLast((m: any) => m.requestId === requestId) as any;
  };
  const revision = () => (store.read(TAB) as any).memory.revision as number;
  return { f, ws, store, folder, own, file, send, revision };
}
const expectError = (reply: any, pattern: RegExp) => { assert.equal(reply?.type, "error", JSON.stringify(reply)); assert.match(reply.message, pattern); };

test("MM owner: only an admitted owner connection can use any memory message (all ten types FOUND)", async (t) => {
  const x = await fixture(t);
  const replies: any[] = [], rogue: any = { readyState: 1, send: (raw: string) => replies.push(JSON.parse(raw)) };
  let found = 0;
  for (const type of ALL) {
    found++;
    await x.f.handleMessage(rogue, JSON.stringify({ type, requestId: `rogue${found}`, tabId: TAB, expectedRevision: 0, note: NOTE }));
  }
  assert.equal(found, ALL.length);
  assert.equal(replies.length, ALL.length, "every rogue message was answered");
  for (const reply of replies) expectError(reply, /authenticated owner page connection is required/);
  assert.equal(existsSync(x.file), false, "a refused connection wrote nothing");
});

test("MM owner: exact keys and a request id, for every message type, and the write is refused without changing bytes", async (t) => {
  const x = await fixture(t);
  x.store.addNote(TAB, 0, NOTE);
  const before = readFileSync(x.file);
  const valid: Record<string, Record<string, unknown>> = {
    listMemory: {}, getMemory: {}, addMemoryNote: { expectedRevision: 1, note: NOTE }, editMemoryNote: { expectedRevision: 1, noteId: "n", note: NOTE },
    deleteMemoryNote: { expectedRevision: 1, noteId: "n" }, setMemoryEnabled: { expectedRevision: 1, enabled: false },
    editMemoryHandover: { expectedRevision: 1, sourceHash: sha256("x"), content: "c" }, deleteMemoryHandover: { expectedRevision: 1, sourceHash: sha256("x") },
    retryMemoryCopies: { expectedRevision: 1 }, resolveMemoryCopy: { expectedRevision: 1, pendingId: "p" },
  };
  let walked = 0;
  for (const type of ALL) {
    walked++;
    const body = valid[type];
    if (type === "listMemory") { x.ws.message({ type, requestId: "extra", ...body, tabId: TAB }); } else x.ws.message({ type, requestId: "extra", tabId: TAB, ...body, sneaky: true });
    await tick(5);
    expectError(x.ws.messages.findLast((m: any) => m.requestId === "extra"), /exactly these fields/);
    if (type !== "listMemory" && type !== "getMemory") {
      const missing = Object.keys(body)[0];
      const { [missing]: _, ...rest } = body as any;
      x.ws.message({ type, requestId: "short", tabId: TAB, ...rest }); await tick(5);
      expectError(x.ws.messages.findLast((m: any) => m.requestId === "short"), /exactly these fields/);
    }
    x.ws.message({ type, tabId: TAB, ...body }); await tick(5);
    assert.equal(x.ws.messages.findLast((m: any) => m.type === "error").message, "Invalid task identity", `${type}: a request id is required`);
  }
  assert.equal(walked, ALL.length);
  assert.deepEqual(readFileSync(x.file), before, "refused messages left the file byte for byte");
});

test("MM owner: a write needs the selected tab, a known tab and the revision the page saw", async (t) => {
  const x = await fixture(t);
  const other = x.f.stateMessage().projects[0].tabs[1].id;
  x.store.addNote(TAB, 0, NOTE); // the page below still holds revision 0
  const reply = (type: string, tabId: string, extra: any) => { const requestId = `scope${++seq}`; x.ws.message({ type, requestId, tabId, ...extra }); return tick(8).then(() => x.ws.messages.findLast((m: any) => m.requestId === requestId)); };
  expectError(await reply("addMemoryNote", other, { expectedRevision: 0, note: NOTE }), /Select this tab before changing its saved notes/);
  expectError(await reply("addMemoryNote", "no-such-tab", { expectedRevision: 0, note: NOTE }), /Unknown tab/);
  expectError(await reply("addMemoryNote", "Bad Id!", { expectedRevision: 0, note: NOTE }), /Unknown tab for memory/);
  assert.equal(existsSync(join(x.f.testRoot, "config", "memory", `tab-${other}.json`)), false, "the other tab got nothing");
  const stale = await x.send("addMemoryNote", { expectedRevision: 0, note: { title: "late", body: "late" } });
  expectError(stale, /changed since you opened them/);
  assert.equal((x.store.read(TAB) as any).memory.notes.length, 1);
  expectError(await x.send("addMemoryNote", { expectedRevision: -1, note: NOTE }), /whole number/);
});

test("MM owner: every action works through the real dispatcher with request ids, generated ids and the new revision", async (t) => {
  const x = await fixture(t);
  const added = await x.send("addMemoryNote", { expectedRevision: 0, note: NOTE });
  assert.equal(added.type, "memory"); assert.equal(added.ok, true); assert.equal(added.revision, 1); assert.equal(added.notes.length, 1);
  const noteId = added.notes[0].id;
  assert.match(noteId, /^[a-f0-9-]{36}$/, "the id is generated by the app");
  assert.equal(added.notes[0].body, NOTE.body, "line breaks and Unicode are exact");
  expectError(await x.send("addMemoryNote", { expectedRevision: 1, note: { id: "mine", ...NOTE } }), /exactly a title and text/);
  const edited = await x.send("editMemoryNote", { expectedRevision: 1, noteId, note: { title: "Edited", body: "New body" } });
  assert.equal(edited.revision, 2); assert.equal(edited.notes[0].title, "Edited");
  expectError(await x.send("editMemoryNote", { expectedRevision: 2, noteId: "invented", note: NOTE }), /no longer exists/);
  const off = await x.send("setMemoryEnabled", { expectedRevision: 2, enabled: false });
  assert.equal(off.enabled, false); assert.equal(off.revision, 3);
  assert.equal((createMemoryStore(x.f.testRoot).read(TAB) as any).memory.enabled, false, "OFF is on disk, seen by a fresh store");
  const got = await x.send("getMemory");
  assert.equal(got.type, "memory"); assert.equal(got.enabled, false); assert.equal(got.revision, 3); assert.equal(got.removed, false); assert.equal(got.tabName, "Development");
  x.ws.message({ type: "listMemory", requestId: "list1" }); await tick(8);
  const tabs = x.ws.messages.findLast((m: any) => m.requestId === "list1").tabs;
  const mine = tabs.find((entry: any) => entry.tabId === TAB);
  assert.deepEqual([mine.noteCount, mine.enabled, mine.removed, mine.tabName], [1, false, false, "Development"]);
  assert.equal(tabs.find((entry: any) => entry.tabId === "beta-dev").noteCount, 0, "a live tab with no file is listed without writing one");
  assert.equal(existsSync(join(x.f.testRoot, "config", "memory", "tab-beta-dev.json")), false);
  const gone = await x.send("deleteMemoryNote", { expectedRevision: 3, noteId });
  assert.equal(gone.revision, 4); assert.deepEqual(gone.notes, []);
});

test("MM owner: handover edit, delete, retry and resolve through the page, with the project copy and results", async (t) => {
  const x = await fixture(t);
  await publishFile(x.own, "# first\n", () => {});
  const seen = (await x.send("getMemory")).handover;
  assert.equal(seen.state, "present"); assert.equal(seen.content, "# first\n");
  const edited = await x.send("editMemoryHandover", { expectedRevision: 0, sourceHash: seen.hash, content: "# second ☃\r\n" });
  assert.equal(edited.ok, true); assert.equal(edited.changeResult.project.status, "saved");
  assert.equal(readFileSync(x.own, "utf8"), "# second ☃\r\n");
  expectError(await x.send("editMemoryHandover", { expectedRevision: x.revision(), sourceHash: seen.hash, content: "again" }), /changed since you opened it/);
  const second = (await x.send("getMemory")).handover;
  const deleted = await x.send("deleteMemoryHandover", { expectedRevision: x.revision(), sourceHash: second.hash });
  assert.equal(deleted.changeResult.project.status, "deleted"); assert.equal(existsSync(x.own), false);
  assert.equal((await x.send("getMemory")).handover.suppressed, true, "a deleted handover stays gone");
  x.store.update(TAB, null, (m) => { m.pendingCopies.push({ id: "p1", kind: "project", action: "delete", path: join(x.folder, "gone.txt"), expectHash: null, reason: "failed", at: "2026-11-26T00:00:00.000Z" }, { id: "p2", kind: "project", action: "delete", path: join(x.folder, "gone2.txt"), expectHash: null, reason: "failed", at: "2026-11-26T00:00:00.000Z" }); });
  const retried = await x.send("retryMemoryCopies", { expectedRevision: x.revision() });
  assert.equal(retried.ok, true); assert.equal(retried.retry.results.length, 2); assert.deepEqual(retried.pendingCopies, []);
  x.store.update(TAB, null, (m) => { m.pendingCopies.push({ id: "p3", kind: "project", action: "delete", path: join(x.folder, "gone3.txt"), expectHash: null, reason: "failed", at: "2026-11-26T00:00:00.000Z" }); });
  const resolved = await x.send("resolveMemoryCopy", { expectedRevision: x.revision(), pendingId: "p3" });
  assert.deepEqual(resolved.pendingCopies, []);
  expectError(await x.send("resolveMemoryCopy", { expectedRevision: x.revision(), pendingId: "p3" }), /no longer exists/);
});

test("MM owner: a removed tab's notes stay readable and deletable by the owner and nothing else reaches them", async (t) => {
  const x = await fixture(t);
  x.store.addNote("ghost-tab", 0, { title: "Ghost note", body: "kept after the tab was removed" });
  x.store.update("ghost-tab", null, (m) => { m.pendingCopies.push({ id: "gp", kind: "project", action: "delete", path: "somewhere", expectHash: null, reason: "x", at: "2026-11-26T00:00:00.000Z" }); });
  const ask = async (type: string, extra: any = {}) => { const requestId = `ghost${++seq}`; x.ws.message({ type, requestId, tabId: "ghost-tab", ...extra }); await tick(8); return x.ws.messages.findLast((m: any) => m.requestId === requestId); };
  const got = await ask("getMemory");
  assert.equal(got.removed, true); assert.equal(got.tabName, "(removed tab)"); assert.equal(got.notes[0].body, "kept after the tab was removed"); assert.deepEqual(got.handover, { state: "retired" });
  x.ws.message({ type: "listMemory", requestId: "list2" }); await tick(8);
  assert.equal(x.ws.messages.findLast((m: any) => m.requestId === "list2").tabs.find((e: any) => e.tabId === "ghost-tab").removed, true);
  for (const [type, extra] of [["addMemoryNote", { expectedRevision: 2, note: NOTE }], ["setMemoryEnabled", { expectedRevision: 2, enabled: false }],
    ["editMemoryHandover", { expectedRevision: 2, sourceHash: sha256("x"), content: "c" }], ["retryMemoryCopies", { expectedRevision: 2 }]] as const) {
    expectError(await ask(type, extra), /removed\. Its saved notes can only be read or deleted/);
  }
  const noteId = got.notes[0].id;
  assert.equal((await ask("resolveMemoryCopy", { expectedRevision: 2, pendingId: "gp" })).ok, true);
  assert.deepEqual((await ask("deleteMemoryNote", { expectedRevision: 3, noteId })).notes, []);
  expectError(await ask("getMemory", {}).then(() => ask("addMemoryNote", { expectedRevision: 4, note: NOTE })), /removed/);
  x.ws.message({ type: "getMemory", requestId: "nofile", tabId: "never-existed" }); await tick(8);
  expectError(x.ws.messages.findLast((m: any) => m.requestId === "nofile"), /Unknown tab/);
});

test("MM owner: a successful write tells EVERY connected page (summary only, no note text) and updates the state message", async (t) => {
  const x = await fixture(t), other = connect(x.f);
  const before = other.messages.length;
  await x.send("addMemoryNote", { expectedRevision: 0, note: { title: "Secret title", body: "SECRET-BODY-TEXT" } });
  const heard = other.messages.slice(before);
  const changed = heard.find((m: any) => m.type === "memoryChanged");
  assert.ok(changed, "the other page was told");
  assert.deepEqual([changed.tabId, changed.revision, changed.noteCount, changed.enabled], [TAB, 1, 1, true]);
  const state = heard.findLast((m: any) => m.type === "state");
  assert.ok(state && state.memory.revision === 1 && state.memory.noteCount === 1, JSON.stringify(state?.memory));
  assert.equal(JSON.stringify(heard).includes("SECRET-BODY-TEXT"), false, "a broadcast carries a summary, never the note text");
  const refused = other.messages.length;
  await x.send("addMemoryNote", { expectedRevision: 0, note: NOTE });
  assert.equal(other.messages.slice(refused).some((m: any) => m.type === "memoryChanged"), false, "a refused write is not announced");
});

test("MM owner: while a reply is running, the answer says plainly that it keeps what it started with", async (t) => {
  const x = await fixture(t);
  x.f.activeLeaderTurns.add(TAB);
  const reply = await x.send("addMemoryNote", { expectedRevision: 0, note: NOTE });
  assert.match(reply.notice, /already running keeps what it started with/);
  x.f.activeLeaderTurns.delete(TAB);
  const quiet = await x.send("setMemoryEnabled", { expectedRevision: 1, enabled: true });
  assert.equal(quiet.notice, null);
});
