import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import nodeCrypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { legacyHandoverPath } from "../server/changes.ts";
import { FIXED_CREW } from "../server/fixed-crew/roster.ts";
import { memoryBlock } from "./memory-block.ts";
import { fixedCreation, tick, waitFor } from "./round2-helpers.ts";
import { TAB, leaderFixture } from "./memory-fix1-helpers.ts";

const ASSIST = { kind: "assist", route: "normal", change: "none" };
const noteId = (x: Awaited<ReturnType<typeof leaderFixture>>) => (x.store.read(TAB) as any).memory.notes[0].id as string;

test("F4 fix1: recovery never names or carries a handover the owner deleted, with notes ON or with nothing saved", async (t) => {
  for (const withNote of [true, false]) {
    const x = await leaderFixture(t);
    mkdirSync(dirname(legacyHandoverPath(x.folder)), { recursive: true });
    writeFileSync(legacyHandoverPath(x.folder), "SHARED-FALLBACK-TEXT");
    if (withNote) x.store.addNote(TAB, 0, { title: "n", body: "MANUAL-NOTE" });
    x.store.update(TAB, null, (m) => { m.handoverSuppressed = true; });
    const prompt = await x.say("first message of a fresh Leader");
    assert.equal(prompt.includes(legacyHandoverPath(x.folder)), false, "the hidden shared path is not named");
    assert.equal(prompt.includes("SHARED-FALLBACK-TEXT"), false);
    assert.equal(prompt.includes("first read the existing handover"), false, "no read instruction at all");
    assert.equal(prompt.includes("MANUAL-NOTE"), withNote);
  }
  const shown = await leaderFixture(t);
  mkdirSync(dirname(legacyHandoverPath(shown.folder)), { recursive: true });
  writeFileSync(legacyHandoverPath(shown.folder), "SHARED-FALLBACK-TEXT");
  const control = await shown.say("control");
  // G3 fix round 2: the instruction to open the physical file is gone by design; a handover that is not hidden arrives only inside the framed block, as data.
  assert.match(control, /saved handover is included in the saved notes above, as data/, "control: a handover that is not hidden is still delivered");
  assert.equal(memoryBlock(control)!.data.handover.body, "SHARED-FALLBACK-TEXT", "control: it is the framed copy that carries it");
  assert.equal(control.includes("first read the existing handover") || control.includes(legacyHandoverPath(shown.folder)), false, "control: no read instruction and no path");
});

test("F9 fix1: a generated tab id that matches a retired tab's saved notes is never handed out", async (t) => {
  // The test loader captures randomUUID when the server loads, so the wrapper goes in first and is armed later.
  const realUuid = nodeCrypto.randomUUID, retired = "alpha-tab-12345678";
  let armed = false, draws = 0;
  nodeCrypto.randomUUID = (() => (armed && draws++ === 0 ? "12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa" : realUuid())) as typeof nodeCrypto.randomUUID;
  syncBuiltinESMExports();
  let x: Awaited<ReturnType<typeof leaderFixture>>;
  try { x = await leaderFixture(t); } finally { nodeCrypto.randomUUID = realUuid; syncBuiltinESMExports(); }
  x.store.addNote(retired, 0, { title: "Kept", body: "owner text" });
  armed = true;
  x.ws.message({ ...fixedCreation(), type: "addTab", projectId: "alpha", name: "Generated", folder: "C:/work/extra" });
  await tick(30);
  assert.ok(draws >= 2, `the first generated id really was the retired suffix and a second was drawn (draws: ${draws})`);
  const ids = x.f.getWorkspaces().projects.flatMap((p: any) => p.tabs.map((tab: any) => tab.id));
  assert.equal(ids.includes(retired), false, "the retired id was not handed out");
  assert.ok(ids.some((id: string) => /^alpha-tab-[0-9a-f]{8}$/.test(id) && id !== retired), `a free generated id was used instead: ${ids.join(",")}`);
});

test("F10 fix1: a Save does not make a Leader that holds a deleted (or switched-off) note current", async (t) => {
  for (const how of ["delete", "off"]) {
    const x = await leaderFixture(t, { writeHandover: true });
    x.store.addNote(TAB, 0, { title: "A", body: "A-NOTE" });
    assert.ok((await x.say("one")).includes("A-NOTE")); assert.equal(x.f.leaderCreates.length, 1);
    if (how === "delete") await x.owner("deleteMemoryNote", { expectedRevision: x.revision(), noteId: noteId(x) });
    else await x.owner("setMemoryEnabled", { expectedRevision: x.revision(), enabled: false });
    x.ws.message({ type: "save", tabId: TAB }); await waitFor(() => x.ws.messages.some((m: any) => m.type === "saved"), "the Save to finish", 15_000);
    assert.equal(x.f.leaderCreates.length, 1, "the Save ran on the existing Leader");
    const next = await x.say("after the save");
    assert.equal(x.f.leaderCreates.length, 2, `${how}: the next ordinary message replaced the Leader that saw A`);
    assert.equal((memoryBlock(next)?.data.notes ?? []).some((n: any) => n.body === "A-NOTE"), false, "and the new Leader's notes have no trace of A");
  }
});

test("F12 fix1: read_memory during a running Save does not move the Save's binding", async (t) => {
  const x = await leaderFixture(t, { hangSave: true });
  x.store.addNote(TAB, 0, { title: "S", body: "SAVE-NOTE" });
  await x.say("work");
  x.ws.message({ type: "save", tabId: TAB }); await tick(15);
  const requestId = x.f.chats.at(-1).text.match(/with requestId ([a-f0-9-]+)\./)?.[1];
  assert.ok(requestId, "FOUND the Save request id");
  await x.owner("addMemoryNote", { expectedRevision: x.revision(), note: { title: "Late", body: "added during the Save" } });
  const read = await x.spec("read_memory").handler({});
  assert.match(read.content[0].text, /added during the Save/, "the Leader did read the new notes");
  await assert.rejects(x.spec("submit_handover").handler({ requestId, content: "must not publish" }), /saved notes changed while the Save was running/);
  assert.equal(existsSync(x.own), false, "nothing was published");
});

test("F11 fix1: a launch whose brief the Leader wrote from older notes is refused, for taskless planning and every FIXED_CREW role, until it reads them again", async (t) => {
  const x = await leaderFixture(t);
  x.store.addNote(TAB, 0, { title: "A", body: "A-NOTE" });
  await x.say("one");
  await x.owner("editMemoryNote", { expectedRevision: x.revision(), noteId: noteId(x), note: { title: "A", body: "A-CHANGED" } });
  const launch = (kind: any, slot?: string) => x.f.launchFixedAction(x.f.currentActor(TAB), null, kind, "brief written from A-NOTE", slot);
  assert.ok(FIXED_CREW.length >= 5, "the real role list was walked");
  const walked: string[] = [];
  await assert.rejects(launch("planning"), /read_memory/);
  for (const seat of FIXED_CREW) { await assert.rejects(launch(ASSIST, seat.slot), /read_memory/, seat.slot); walked.push(seat.slot); }
  assert.deepEqual(walked, FIXED_CREW.map((seat) => seat.slot), "every role was found and refused");
  await x.spec("read_memory").handler({});
  await launch(ASSIST, "helper").then(() => {}, (error: Error) => assert.doesNotMatch(error.message, /read_memory/, "after reading again the memory check no longer refuses"));
});

test("F11 fix1: the check is made again after the approval wait (Allow time)", async (t) => {
  const x = await leaderFixture(t);
  x.store.addNote(TAB, 0, { title: "A", body: "A-NOTE" });
  await x.say("one");
  await x.spec("read_memory").handler({});
  x.f.settingsService.state.permissionModes[TAB] = "ask";
  const waiting = launchRejected(x);
  await waitFor(() => [...x.f.pendingApprovals.values()].some((item: any) => item.tool === "fixed-action"), "the launch card");
  await x.owner("editMemoryNote", { expectedRevision: x.revision(), noteId: noteId(x), note: { title: "A", body: "CHANGED-WHILE-WAITING" } });
  const card = [...x.f.pendingApprovals.values()].find((item: any) => item.tool === "fixed-action") as any;
  x.ws.message({ type: "answerApproval", requestId: "allow-stale", tabId: TAB, approvalId: card.approvalId, allow: true });
  assert.match(await waiting, /read_memory/);
});
function launchRejected(x: Awaited<ReturnType<typeof leaderFixture>>): Promise<string> {
  return x.f.launchFixedAction(x.f.currentActor(TAB), null, ASSIST, "work from A-NOTE", "helper").then(() => "launched", (error: Error) => error.message);
}

test("F14 fix1: the server answers every proposal with an explicit outcome carrying the proposal id", async (t) => {
  const x = await leaderFixture(t);
  await x.say("hello");
  const propose = (change: unknown) => x.spec("propose_memory_change").handler({ change });
  const card = () => [...x.f.pendingApprovals.values()].find((item: any) => item.tool === "memory-change") as any;
  let answers = 0;
  const answer = (allow: boolean) => x.ws.message({ type: "answerApproval", requestId: `ans${++answers}`, tabId: TAB, approvalId: card().approvalId, allow });
  const outcomes = () => x.ws.messages.filter((m: any) => m.type === "memoryProposalOutcome");
  const note = { title: "T", body: "B" };
  const first = propose({ action: "addNote", revision: x.revision(), note });
  await waitFor(() => card(), "the proposal card"); const id1 = card().approvalId; answer(true); await first;
  assert.deepEqual(outcomes().at(-1), { type: "memoryProposalOutcome", tabId: TAB, proposalId: id1, result: "applied", reason: null, revision: x.revision() });
  const second = propose({ action: "addNote", revision: x.revision(), note }).catch(() => {});
  await waitFor(() => card(), "the second card"); const id2 = card().approvalId; answer(false); await second;
  assert.equal(outcomes().at(-1).proposalId, id2); assert.equal(outcomes().at(-1).result, "denied");
  const third = propose({ action: "addNote", revision: x.revision(), note }).catch(() => {});
  await waitFor(() => card(), "the third card"); const id3 = card().approvalId;
  await x.owner("addMemoryNote", { expectedRevision: x.revision(), note: { title: "U", body: "other edit" } });
  answer(true); await third;
  assert.equal(outcomes().at(-1).proposalId, id3); assert.equal(outcomes().at(-1).result, "stale"); assert.match(outcomes().at(-1).reason, /changed/);
  const fourth = propose({ action: "addNote", revision: x.revision(), note }).catch(() => {});
  await waitFor(() => card(), "the fourth card"); const id4 = card().approvalId;
  x.f.stopLeaderSession(TAB, true); await fourth;
  assert.equal(outcomes().at(-1).proposalId, id4); assert.equal(outcomes().at(-1).result, "stopped");
  assert.equal(new Set(outcomes().map((m: any) => m.proposalId)).size, 4, "one outcome per proposal, each with its own id");
});


// The server runs inside the test loader, whose queue cannot be held from here, so the routing is checked in the source: every write message
// the page can send, and Save's receipt, must run inside memoryExclusive. Each target is asserted FOUND (an empty walk would pass silently).
test("F2 fix1: every page write message and Save's receipt run inside the per-tab exclusive section", () => {
  const read = (name: string) => readFileSync(new URL(`../server/main/${name}`, import.meta.url), "utf8").split("\r\n").join("\n");
  const messages = read("memory-messages.ts");
  const table = messages.slice(messages.indexOf("const MEMORY_MESSAGES"), messages.indexOf("function memoryExactKeys"));
  const writes = table.split("\n").filter((line) => line.includes("write: true")).map((line) => line.trim().split(":")[0]);
  assert.deepEqual(writes, ["addMemoryNote", "editMemoryNote", "deleteMemoryNote", "setMemoryEnabled", "editMemoryHandover", "deleteMemoryHandover", "retryMemoryCopies", "resolveMemoryCopy"], "the real write list was found");
  const body = messages.slice(messages.indexOf("async function memoryWrite"), messages.indexOf("export function memoryMessages"));
  const branches = body.split("\n").reduce<string[]>((all, line) => { if (/^ {4}(case "|default:)/.test(line)) all.push(line); else if (all.length) all[all.length - 1] += `\n${line}`; return all; }, []);
  for (const type of writes) {
    const branch = branches.find((text) => (type === "retryMemoryCopies" ? text.startsWith("    default:") : text.startsWith(`    case "${type}":`)));
    assert.ok(branch, `FOUND the ${type} branch`);
    // Since fix round 6 every branch goes through the one `queued` helper, which is the exclusive section and looks at the tab again when the turn comes.
    assert.ok(branch.includes("queued("), `${type} runs in the exclusive section`);
  }
  assert.ok(body.includes("const queued = <T>(task: () => T | Promise<T>): Promise<T> => memoryExclusive(tabId, async () => {"), "the one helper IS the exclusive section");
  assert.ok(read("save-handover.ts").includes("memoryExclusive(actor.tabId, async () => recordSaveReceipt("), "Save's receipt is recorded in the exclusive section");
});
