import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import { journalDiscardRefusal } from "../server/fixed-crew/task-discard.ts";
import { recoveryPath } from "../server/leader-common/process-receipts.ts";

// Round 10: a discard is all or nothing (W1), a dead Planner run says so (W4a), and the Leader is told why its plan identity is gone (W4b).
const owner = async (f: any, type: string, id: string, ids: any = f.task(), extra: any = {}) => {
  f.c.send({ type: "selectTab", tabId: "fixed" }); await f.c.wait(() => f.c.state().selectedTabId === "fixed", "tab selected");
  f.c.send({ type, tabId: "fixed", requestId: id, taskId: ids.id ?? ids.taskId, planVersion: ids.planVersion, recordRevision: ids.recordRevision, ...extra });
  return f.c.wait(() => f.c.messages.find((m: any) => m.requestId === id), "reply " + id);
};
const scratchOf = (f: any) => join(f.server.work, ".command-center-scratch");
const run = (over: any = {}) => ({ id: "old-run", tabId: "tab1", taskId: null, planVersion: 0, role: "planner", kind: "planning", status: "done", processEnded: true, consumed: false, ...over });

test("DS1 the review sequence: an old unaccepted first-plan run (no task id) does not block discarding the new plan; the Leader is told why", { timeout: 170000 }, async () => {
  const f = await fixedServer({});
  try {
    f.worker({ plan: plan() });
    const old = await f.tool("begin_planning", { expected: null, brief: "First try" }); assert.equal(old.ok, true, old.text);
    await f.ended(old.value.runId); // ended done and the Leader never accepted it
    assert.equal(f.journal().executions[0].taskId, null);
    await f.planning(); // a later Planner run creates task v1
    const task = f.task(); assert.equal(task.planVersion, 1); assert.equal(task.ownerScopeApproval, null);
    f.c.send({ type: "getFixedTask", tabId: "fixed", requestId: "ds1-card" });
    const card = await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "ds1-card"), "card");
    assert.equal(card.task.discardable, true, "the old unaccepted run does not make the card a dead Discard"); assert.equal(card.task.discardBlocked, null);
    const done = await owner(f, "discardFixedPlan", "ds1-discard");
    assert.equal(done.type, "fixedTaskResult", JSON.stringify(done));
    assert.equal(f.task(), null, "archived, the tab is empty");
    await f.tool("get_fixed_task");
    await f.c.wait(() => !existsSync(scratchOf(f)) || undefined, "scratch gone");
    // W4b: the Leader still holds the old identity. Its next tool call says why, in plain words.
    const stale = await f.tool("begin_planning", { expected: { taskId: task.id, planVersion: 1, recordRevision: task.recordRevision }, brief: "Revise" });
    assert.equal(stale.ok, false); assert.match(stale.text, /The owner discarded this plan\./);
    // The same message on the owner approve path (store apply), not a bare identity error.
    const late = await owner(f, "approveFixedPlan", "ds1-late", { id: task.id, planVersion: 1, recordRevision: task.recordRevision });
    assert.equal(late.type, "error"); assert.match(late.message, /The owner discarded this plan\./);
    // Anything else stays the plain identity error: an unrelated id is not "discarded".
    const other = await f.tool("begin_planning", { expected: { taskId: "11111111-1111-4111-8111-111111111111", planVersion: 1, recordRevision: 1 }, brief: "Revise" });
    assert.equal(other.ok, false); assert.doesNotMatch(other.text, /discarded/);
  } finally { await f.close(); }
});

test("DS2 forced archive failure AFTER the flag: the flag is rolled back and the plan is still approvable; nothing is half discarded", (t) => {
  const f = fixture(t); const file = join(f.root, "tasks/tab1.json");
  const before = f.get(), bytes = readFileSync(file);
  // The journal passes every pre-check (a consumed accepting Planner run) but is not what is on disk, so the archive itself refuses AFTER the flag was published.
  const journal: any = { version: 1, activeExecutionId: null, executions: [run({ id: "planner-session", taskId: before.id, planVersion: 1, consumed: true })] };
  const ids = { tabId: "tab1", taskId: before.id, planVersion: before.planVersion, recordRevision: before.recordRevision };
  assert.throws(() => f.store.discard(ids, "Plan discarded by the owner", f.actors.owner, journal), /Journal disk\/cache source mismatch/);
  assert.equal(f.get().planDiscarded, undefined, "flag cleared in the cache");
  assert.equal(f.get().recordRevision, before.recordRevision, "same record revision: the card the owner is looking at is still current");
  assert.deepEqual(readFileSync(file), bytes, "the file on disk is byte for byte what it was before the discard");
  assert.doesNotThrow(() => f.approve(), "Approve still works after the failed discard");
  assert.ok(f.get().ownerScopeApproval);
});

test("DS3 an unsettled journal run refuses the discard BEFORE any change, with the real reason", (t) => {
  const f = fixture(t); const file = join(f.root, "tasks/tab1.json");
  const before = f.get(), bytes = readFileSync(file);
  const journal: any = { version: 1, activeExecutionId: null, executions: [run({ status: "interrupted", processEnded: false })] };
  const ids = { tabId: "tab1", taskId: before.id, planVersion: before.planVersion, recordRevision: before.recordRevision };
  assert.throws(() => f.store.discard(ids, "Plan discarded by the owner", f.actors.owner, journal), /cannot be discarded yet.*Recover or abandon/);
  assert.deepEqual(readFileSync(file), bytes, "no flag was ever published");
  assert.match(journalDiscardRefusal(f.root, before, journal)!, /Journal has active, unended, interrupted or unconsumed successful work/);
  // A live Planner run is the separate "being written" state, and unaccepted done reports are counted as discarded.
  assert.equal(journalDiscardRefusal(f.root, before, { ...journal, executions: [run({ status: "running", processEnded: false })] }), null);
  const accepted = run({ id: "planner-session", taskId: before.id, planVersion: 1, consumed: true });
  assert.equal(journalDiscardRefusal(f.root, before, { version: 1, activeExecutionId: null, executions: [accepted, run()] } as any), null, "an unaccepted done run with no task id is cleaned up, not a blocker");
  assert.equal(journalDiscardRefusal(f.root, before, { version: 1, activeExecutionId: null, executions: [accepted, run({ taskId: before.id, planVersion: 1 })] } as any), null, "so is this task's own");
});

test("DS4 a dead Planner run (interrupted after a restart) is not 'a plan is being written': Discard says to recover or abandon it", { timeout: 170000 }, async () => {
  const f = await fixedServer({ nativeProcess: true });
  try {
    await f.planning();
    f.worker({ plan: { ...plan(), scope: "Plan revision 2" }, delay: 400 });
    const revision = await f.tool("begin_planning", { expected: f.expected(), brief: "Revise" }); assert.equal(revision.ok, true, revision.text);
    const crash = f.journal(); assert.equal(crash.executions.find((r: any) => r.id === revision.value.runId).processEnded, false);
    await f.ended(revision.value.runId);
    const identity = { runId: revision.value.runId, tabId: "fixed", taskId: f.task().id };
    const receiptPath = recoveryPath(join(f.server.data, "logs"), identity);
    await f.restart(() => { writeFileSync(join(f.server.data, "executions", "fixed.json"), JSON.stringify(crash)); if (existsSync(receiptPath)) unlinkSync(receiptPath); });
    const dead = f.journal().executions.find((r: any) => r.id === revision.value.runId);
    assert.ok(!["reserved", "running"].includes(dead.status), "the run is dead: " + dead.status);
    assert.equal(f.journal().activeExecutionId, revision.value.runId, "it still holds the active slot");
    const reply = await owner(f, "discardFixedPlan", "ds4-discard");
    assert.equal(reply.type, "error"); assert.match(reply.message, /The Planner run was interrupted\. Recover or abandon it first, then discard\./);
    assert.doesNotMatch(reply.message, /Wait for it to end/);
    assert.ok(f.task(), "nothing was discarded");
  } finally { await f.close(); }
});
