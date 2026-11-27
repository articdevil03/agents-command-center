import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";
import { recoveryPath } from "../server/leader-common/process-receipts.ts";
type Fixture = Awaited<ReturnType<typeof fixedServer>>;
let sequence = 0;
async function message(f: Fixture, type: string, args: any = {}, tabId = "fixed") {
  const requestId = "fix1-" + ++sequence, from = f.c.messages.length;
  f.c.send({ type, requestId, tabId, ...args });
  return f.c.wait(() => f.c.messages.slice(from).find((m) => m.requestId === requestId), type);
}
async function gate(f: Fixture, gateId: string, enabled: boolean, tabId = "fixed") {
  f.c.send({ type: "selectTab", tabId });
  await f.c.wait(() => f.c.state().selectedTabId === tabId, "selected");
  const current = await message(f, "getWorkflowGates", {}, tabId);
  const reply = await message(f, "setTabGateOverride", { gateId, enabled, revision: current.revision, expected: f.expected(tabId),
    ...(enabled ? {} : { confirmation: { confirmed: true, consequence: GATE_CATALOG.find((g) => g.id === gateId)!.offConsequence } }) }, tabId);
  assert.equal(reply.type, "workflowGates", JSON.stringify(reply));
}
async function release(f: Fixture, run: any) {
  return message(f, "releaseUnknownTaskExecution", { runId: run.id, taskId: run.taskId, planVersion: run.planVersion, expected: f.expected(),
    reason: "Owner accepts unknown run", confirm: "release may leave a process running and editing files" });
}
async function crash(f: Fixture, kind: "planning" | "build") {
  f.worker({ ...(kind === "planning" ? { plan: plan() } : {}), hold: true });
  const result = kind === "build" ? await f.action("build") : await f.tool("begin_planning", { expected: null, brief: "Plan" });
  assert.equal(result.ok, true, result.text);
  const journal = f.journal(), run = journal.executions.find((r: any) => r.id === result.value.runId);
  const task = f.task();
  assert.equal(run.processEnded, false, "capture the crash snapshot while the controlled worker is still live");
  const releaseWorker = join(f.server.temp, "release-worker"); writeFileSync(releaseWorker, "release");
  await f.ended(run.id);
  unlinkSync(releaseWorker);
  const receipt = recoveryPath(join(f.server.data, "logs"), { runId: run.id, tabId: "fixed", taskId: run.taskId });
  await f.restart(() => {
    writeFileSync(join(f.server.data, "executions", "fixed.json"), JSON.stringify(journal));
    if (task) writeFileSync(join(f.server.data, "tasks", "fixed.json"), JSON.stringify(task));
    unlinkSync(receipt);
  });
  return run;
}
test("released interrupted task continues through real action, start, verification and finish, with unknown history retained", { timeout: 120000 }, async () => {
  const f = await fixedServer({ shipping: [], git: true });
  try {
    await f.planning(); await f.approve(); const run = await crash(f, "build");
    const allOn = await release(f, run);
    assert.equal(allOn.type, "error", "process gates ON refuse an owner release");
    assert.match(allOn.message, /matching process gates OFF/);
    await gate(f, "settled-executions", false);
    const interruptedOn = await release(f, run);
    assert.equal(interruptedOn.type, "error", "an interrupted task also requires Interrupted work hold OFF");
    assert.match(interruptedOn.message, /matching process gates OFF/);
    await gate(f, "interrupted-work-hold", false); await gate(f, "settled-executions", true);
    const settledOn = await release(f, run);
    assert.equal(settledOn.type, "error", "an interrupted task also requires Settled executions OFF");
    assert.match(settledOn.message, /matching process gates OFF/);
    for (const id of ["interrupted-work-hold", "settled-executions", "ordinary-review", "required-checks"]) await gate(f, id, false);
    assert.equal((await release(f, run)).type, "taskRecoveryResult");
    await f.approve();
    await gate(f, "settled-executions", true);
    const refused = await f.action("build"); assert.equal(refused.ok, false); assert.match(refused.text, /Reconcile|interrupted/);
    const finishHeld = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "Must refuse ON" }); assert.equal(finishHeld.ok, false);
    await gate(f, "settled-executions", false);
    const stale = await f.action("build"); assert.equal(stale.ok, false, "old revision release cannot authorize new policy");
    assert.equal((await release(f, run)).type, "taskRecoveryResult"); await f.approve();
    const checkpoint = await f.action("checkpoint"); assert.equal(checkpoint.ok, true, checkpoint.text);
    const checkpointVerified = await f.verify(checkpoint.value.runId); assert.equal(checkpointVerified.ok, true, checkpointVerified.text);
    f.worker({ write: "continued" }); const next = await f.action("build"); assert.equal(next.ok, true, next.text); await f.ended(next.value.runId);
    const verified = await f.verify(next.value.runId); assert.equal(verified.ok, true, verified.text);
    assert.equal(f.task().executions.find((e: any) => e.id === run.id).processEnd, "unknown");
    for (const id of ["interrupted-work-hold", "settled-executions"]) {
      const skip = f.task().gateSkips.find((s: any) => s.gateId === id && s.operation === "build"); assert.ok(skip, id);
      assert.equal(skip.authorization[0].executionId, run.id); assert.equal(skip.authorization[0].policyRevision, f.task().policySnapshot.revision);
    }
    const done = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "Owner chose gates OFF" }); assert.equal(done.ok, true, done.text);
    const retained = f.journal().executions.find((r: any) => r.id === run.id); assert.ok(retained); assert.equal(retained.processEnded, false);
    const archive = await f.tool("get_task_archive", { kind: "task", id: run.taskId }); assert.equal(archive.ok, true, archive.text);
    assert.equal(archive.value.task.finishedWithGatesOff, true); assert.ok(archive.value.task.gateSkips.some((s: any) => s.operation === "complete"));
  } finally { await f.close(); }
});
test("missing role uses real Leader assignment only with Assigned position OFF", { timeout: 120000 }, async () => {
  const f = await fixedServer({ assignments: { coder: null } });
  try {
    await f.planning(); await f.approve();
    assert.equal((await f.action("build")).ok, false);
    await gate(f, "assigned-position", false); await f.approve(); f.worker({});
    const next = await f.action("build"); assert.equal(next.ok, true, next.text); await f.ended(next.value.runId);
    const leader = f.c.tab("fixed").fixedCrew.preferences.leader.assignment;
    assert.deepEqual(next.value.assignment, leader); assert.match(next.value.reason, /Leader assignment/);
    const task = f.task(), skip = task.gateSkips.find((s: any) => s.gateId === "assigned-position");
    assert.deepEqual(skip.authorization.assignment, leader); assert.equal(skip.authorization.role, "coder");
    assert.deepEqual(task.executions.find((e: any) => e.id === next.value.runId).assignment, leader);
    assert.deepEqual(f.journal().executions.find((e: any) => e.id === next.value.runId).assignment, leader);
    assert.equal(f.c.tab("fixed").runs.find((r: any) => r.id === next.value.runId).model, leader.model, "real runtime displays actual assignment");
    assert.equal((await f.verify(next.value.runId)).ok, true);
    await gate(f, "assigned-position", true); await f.approve(); assert.equal((await f.action("build")).ok, false);
  } finally { await f.close(); }
});
test("first Planner release lifts another tab's launch brake only for matching OFF policy", { timeout: 120000 }, async () => {
  const f = await fixedServer({ secondTab: true });
  try {
    const run = await crash(f, "planning"); await gate(f, "interrupted-work-hold", false);
    assert.equal((await release(f, run)).type, "taskRecoveryResult");
    const released = () => f.c.tab("fixed").recoveryRuns.find((r: any) => r.runId === run.id)?.ownerReleased;
    await f.c.wait(() => released() === true, "current release badge");
    const open = await f.tool("begin_planning", { expected: null, brief: "Allowed after release" }, "fixed-second"); assert.equal(open.ok, true, open.text); await f.ended(open.value.runId, "fixed-second");
    await gate(f, "interrupted-work-hold", true);
    await f.c.wait(() => !f.c.tab("fixed").offGates.includes("interrupted-work-hold"), "gate ON published");
    assert.equal(released(), false, "a gate ON re-arms recovery and invalidates the release badge");
    const held = await f.tool("begin_planning", { expected: null, brief: "Gate ON re-arms" }, "fixed-second"); assert.equal(held.ok, false); assert.match(held.text, /not been confirmed ended/);
    await gate(f, "interrupted-work-hold", false);
    await f.c.wait(() => f.c.tab("fixed").offGates.includes("interrupted-work-hold"), "gate OFF published");
    assert.equal(released(), false, "a stale release must not hide the page's release action");
    assert.equal((await f.tool("begin_planning", { expected: null, brief: "Old release stale" }, "fixed-second")).ok, false);
    assert.equal((await release(f, run)).type, "taskRecoveryResult");
    await f.c.wait(() => released() === true, "renewed release badge");
    const renewed = await f.tool("begin_planning", { expected: null, brief: "Allowed after renewed release" }, "fixed-second");
    assert.equal(renewed.ok, true, renewed.text); await f.ended(renewed.value.runId, "fixed-second");
  } finally { await f.close(); }
});
for (const changeOwn of [false, true]) test("first Planner effective policy freshness, own change=" + changeOwn, { timeout: 120000 }, async () => {
  const f = await fixedServer({ secondTab: true });
  try {
    f.worker({ plan: plan() }); const run = await f.tool("begin_planning", { expected: null, brief: "Plan" }); assert.equal(run.ok, true, run.text); await f.ended(run.value.runId);
    await gate(f, "ordinary-review", false, changeOwn ? "fixed" : "fixed-second");
    const accepted = await f.tool("accept_planner_report", { expected: null, runId: run.value.runId });
    assert.equal(accepted.ok, !changeOwn, accepted.text); if (changeOwn) assert.match(accepted.text, /stale policy revision/);
  } finally { await f.close(); }
});

test("released interrupted task can finish directly before any launch has recorded its skip", { timeout: 120000 }, async () => {
  const f = await fixedServer({ shipping: [] });
  try {
    await f.planning(); await f.approve(); const run = await crash(f, "build");
    for (const id of ["interrupted-work-hold", "settled-executions", "ordinary-review", "required-checks"]) await gate(f, id, false);
    assert.equal((await release(f, run)).type, "taskRecoveryResult"); await f.approve();
    assert.equal((f.task().gateSkips ?? []).some((s: any) => s.gateId === "settled-executions"), false, "no prior action skip masks completion hook");
    const done = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "Explicit owner release" });
    assert.equal(done.ok, true, done.text); assert.equal(f.journal().executions.find((r: any) => r.id === run.id).processEnded, false);
  } finally { await f.close(); }
});

test("Git rechecks the durable release after each boundary call, even with saved skips", { timeout: 120000 }, async () => {
  const f = await fixedServer({ shipping: [], git: true });
  try {
    await f.planning(); await f.approve(); const run = await crash(f, "build");
    for (const id of ["interrupted-work-hold", "settled-executions"]) await gate(f, id, false);
    assert.equal((await release(f, run)).type, "taskRecoveryResult"); await f.approve();
    const releaseFile = recoveryPath(join(f.server.data, "logs"), { runId: run.id, tabId: "fixed", taskId: run.taskId }, "release");
    writeFileSync(join(f.server.temp, "git-options.json"), JSON.stringify({ removeOwnerRelease: releaseFile }));
    const result = await f.action("checkpoint");
    assert.equal(result.ok, false, "a saved skip does not replace the current durable owner release");
    assert.match(result.text, /interrupted|Reconcile/);
  } finally { await f.close(); }
});

test("unassigned first Planner also uses the tab Leader only while Assigned position is OFF", { timeout: 120000 }, async () => {
  const f = await fixedServer({ assignments: { planner: null } });
  try {
    const denied = await f.tool("begin_planning", { expected: null, brief: "No assigned Planner" }); assert.equal(denied.ok, false);
    await gate(f, "assigned-position", false); const task = await f.planning();
    const actual = f.journal().executions.find((run: any) => run.kind === "planning").assignment;
    const skip = task.gateSkips.find((s: any) => s.gateId === "assigned-position" && s.operation === "planning");
    assert.deepEqual(skip.authorization.assignment, actual); assert.equal(skip.authorization.role, "planner");
  } finally { await f.close(); }
});
