import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { createGateStore } from "../server/workflow-gates/store.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";
import { recoveryPath, publishEndReceipt } from "../server/leader-common/process-receipts.ts";

async function crashedPlanner(f: Awaited<ReturnType<typeof fixedServer>>, keepReceipt: boolean) {
  f.worker({ plan: plan(), delay: 400 });
  const start = await f.tool("begin_planning", { expected: null, brief: "Plan" }); assert.equal(start.ok, true, start.text);
  const crash = f.journal(); assert.equal(crash.executions[0].processEnded, false);
  assert.equal(f.c.tab("fixed").recoveryRuns.find((entry: any) => entry.runId === start.value.runId).stuck, false, "live work is not a stuck run");
  await f.ended(start.value.runId);
  const run = crash.executions[0], identity = { runId: run.id, tabId: "fixed", taskId: null };
  const receiptPath = recoveryPath(join(f.server.data, "logs"), identity), receipt = readFileSync(receiptPath);
  await f.restart(() => {
    writeFileSync(join(f.server.data, "executions", "fixed.json"), JSON.stringify(crash));
    if (!keepReceipt) unlinkSync(receiptPath);
  });
  return { run, identity, receiptPath, receipt };
}
async function recover(f: Awaited<ReturnType<typeof fixedServer>>, type: string, run: any, extras: any = {}) {
  const requestId = `recover-${type}-${f.c.messages.length}`, before = f.c.messages.length;
  f.c.send({ type, requestId, tabId: "fixed", runId: run.id, taskId: run.taskId, planVersion: run.planVersion, expected: f.expected(), reason: "Owner inspected this run", ...extras });
  return f.c.wait(() => f.c.messages.slice(before).find((entry) => entry.requestId === requestId), type);
}

test("A4 F-22 startup receipt reconciles a crashed first Planner and a NEW tab can plan", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true, secondTab: true });
  try {
    const { run } = await crashedPlanner(f, true);
    assert.equal(f.task(), null);
    const recovered = f.journal().executions[0];
    assert.equal(recovered.processEnded, true); assert.equal(recovered.status, "failed"); assert.equal(recovered.consumed, false);
    assert.equal(f.journal().activeExecutionId, null);
    const state = f.c.tab("fixed").recoveryRuns.find((entry: any) => entry.runId === run.id);
    assert.equal(state.receiptExists, true); assert.equal(state.processEnded, true); assert.equal(state.canAbandon, true);
    const abandoned = await recover(f, "abandonTaskExecution", run);
    assert.equal(abandoned.type, "taskRecoveryResult", JSON.stringify(abandoned));
    assert.equal(f.journal().executions[0].consumed, true); assert.equal(f.task(), null);
    const fresh = await f.tool("begin_planning", { expected: null, brief: "New tab planning" }, "fixed-second");
    assert.equal(fresh.ok, true, fresh.text); await f.ended(fresh.value.runId, "fixed-second");
  } finally { await f.close(); }
});

test("A4 owner recovery refuses page-supplied facts and receiptless reconciliation; release stays unknown and recoverable", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true, secondTab: true });
  try {
    const { run, receiptPath, receipt } = await crashedPlanner(f, false);
    const held = f.journal(); assert.equal(held.executions[0].processEnded, false);
    assert.equal(f.c.tab("fixed").recoveryRuns[0].canAbandon, false);
    const blocked = await f.tool("begin_planning", { expected: null, brief: "Held" }, "fixed-second");
    assert.equal(blocked.ok, false); assert.match(blocked.text, /not been confirmed ended/);
    for (const type of ["recheckTaskExecution", "stopTaskExecution", "reconcileTaskExecution", "abandonTaskExecution", "releaseUnknownTaskExecution"]) {
      const forged = await recover(f, type, run, { processEnded: true, receipt: { processEnded: true }, confirm: "release may leave a process running and editing files" });
      assert.equal(forged.type, "error", `${type} must reject trusted facts`);
    }
    const noReceipt = await recover(f, "reconcileTaskExecution", run); assert.equal(noReceipt.type, "error"); assert.match(noReceipt.message, /matching durable/);
    assert.deepEqual(f.journal(), held);
    const wrong = await recover(f, "recheckTaskExecution", run, { taskId: "wrong", planVersion: 1 });
    assert.equal(wrong.type, "error"); assert.match(wrong.message, /Stale recovery/);
    const recheck = await recover(f, "recheckTaskExecution", run); assert.equal(recheck.type, "taskRecoveryResult");
    assert.equal(recheck.result.state, "unknown");
    const stop = await recover(f, "stopTaskExecution", run); assert.equal(stop.type, "taskRecoveryResult"); assert.equal(stop.result.state, "unknown");
    const refusedRelease = await recover(f, "releaseUnknownTaskExecution", run, { confirm: "release may leave a process running and editing files" });
    assert.equal(refusedRelease.type, "error");
    assert.match(refusedRelease.message, /OFF in Settings > Gates/);
    assert.deepEqual(f.journal(), held);
    assert.equal(f.c.tab("fixed").recoveryRuns[0].ownerReleased, false);
    const gates = createGateStore(f.server.data);
    for (const type of ["setTabGateOverride", "setGlobalGateDefault"]) {
      const requestId = `recover-gate-${type}`;
      f.c.send({ type, requestId, tabId: "fixed", gateId: "interrupted-work-hold", enabled: false,
        revision: gates.read("fixed").policy.revision, ...(type === "setTabGateOverride" ? { expected: null } : {}),
        confirmation: { confirmed: true, consequence: GATE_CATALOG.find(({ id }) => id === "interrupted-work-hold")!.offConsequence } });
      const changed = await f.c.wait(() => f.c.messages.find((entry) => entry.requestId === requestId), requestId);
      console.log("A5c interrupted gate change:", type, JSON.stringify(changed));
      assert.equal(changed.type, "workflowGates", JSON.stringify(changed));
    }
    assert.equal((await recover(f, "releaseUnknownTaskExecution", run)).type, "error", "owner confirmation is required");
    const released = await recover(f, "releaseUnknownTaskExecution", run, { confirm: "release may leave a process running and editing files" });
    assert.equal(released.type, "taskRecoveryResult", JSON.stringify(released)); assert.equal(released.result.processEnded, false);
    assert.deepEqual(f.journal(), held, "release changes no process-end or evidence facts");
    await f.c.wait(() => f.c.tab("fixed").recoveryRuns[0].ownerReleased === true, "release badge published");
    const fresh = await f.tool("begin_planning", { expected: null, brief: "New tab after explicit release" }, "fixed-second");
    assert.equal(fresh.ok, true, fresh.text); await f.ended(fresh.value.runId, "fixed-second");
    writeFileSync(receiptPath, receipt);
    const reconciled = await recover(f, "reconcileTaskExecution", run);
    assert.equal(reconciled.type, "taskRecoveryResult", JSON.stringify(reconciled));
    assert.equal(f.journal().executions[0].processEnded, true); assert.equal(f.journal().executions[0].status, "failed");
    assert.equal(f.task(), null, "recovery never invents a first task or accepted report");
  } finally { await f.close(); }
});

test("A4 removing a tab cannot clear the app-wide unknown-run brake", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true, secondTab: true });
  try {
    await crashedPlanner(f, false);
    f.c.send({ type: "selectTab", tabId: "fixed-second" });
    await f.c.wait(() => f.c.state().selectedTabId === "fixed-second", "new tab selected");
    f.c.send({ type: "removeTab", tabId: "fixed" });
    await f.c.wait(() => !f.c.tab("fixed"), "old tab removed");
    const next = await f.tool("begin_planning", { expected: null, brief: "Must remain held" }, "fixed-second");
    assert.equal(next.ok, false); assert.match(next.text, /not been confirmed ended/);
  } finally { await f.close(); }
});

test("A4 recovery keeps an archived task run recoverable without mutating the archive", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true });
  try {
    const task = await f.planning();
    await f.approve(); // Finish is only for a plan the owner approved; an unapproved plan is ended with Discard (round 9)
    const { GATE_CATALOG } = await import("../server/workflow-gates/catalog.ts");
    for (const gateId of ["scope-approval", "required-checks", "ordinary-review", "completed-shipping", "settled-executions"]) {
      const gate = GATE_CATALOG.find((entry) => entry.id === gateId)!;
      const before = f.c.messages.length, requestId = `archive-gate-${gateId}`;
      f.c.send({ type: "setTabGateOverride", requestId, tabId: "fixed", expected: f.expected(),
        revision: f.task().policySnapshot.revision, gateId, enabled: false, confirmation: { confirmed: true, consequence: gate.offConsequence } });
      const result = await f.c.wait(() => f.c.messages.slice(before).find((entry) => entry.requestId === requestId), gateId);
      assert.equal(result.type, "workflowGates", JSON.stringify(result));
    }
    const archived = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "Owner chose gates off" });
    assert.equal(archived.ok, true, archived.text); assert.equal(f.task(), null);
    const original = await f.tool("get_task_archive", { kind: "task", id: task.id }); assert.equal(original.ok, true, original.text);
    const run = { ...f.journal().executions[0], id: "archived-unknown", tabId: "fixed", taskId: task.id, planVersion: task.planVersion,
      role: "planner", selectedSlot: "planner", assignment: { cli: "codex", model: "gpt-6.1-sol", effort: "medium" }, selectionReason: "Retained archived run",
      kind: "planning", status: "interrupted", processEnded: false, consumed: false, logPath: null };
    await f.restart(() => writeFileSync(join(f.server.data, "executions", "fixed.json"), JSON.stringify({ version: 1, activeExecutionId: run.id, executions: [run] })));
    const released = await recover(f, "releaseUnknownTaskExecution", run, { confirm: "release may leave a process running and editing files" });
    assert.equal(released.type, "taskRecoveryResult", JSON.stringify(released)); assert.equal(released.result.processEnded, false);
    publishEndReceipt(join(f.server.data, "logs"), { pid: 100, rootCreated: 1, rootExitedAt: 2, known: [], run: { runId: run.id, tabId: "fixed", taskId: task.id } });
    const ended = await recover(f, "abandonTaskExecution", run); assert.equal(ended.type, "taskRecoveryResult", JSON.stringify(ended));
    assert.equal(f.journal().executions[0].consumed, true); assert.equal(f.journal().executions[0].processEnded, true);
    const unchanged = await f.tool("get_task_archive", { kind: "task", id: task.id }); assert.equal(unchanged.ok, true, unchanged.text);
    assert.deepEqual(unchanged.value, original.value, "recovery never changes archived accepted evidence");
  } finally { await f.close(); }
});
