import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, state } from "./pack-a-fix8-fixture.ts";
import { confirmation } from "./pack-a-policy-fixture.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { revisePlan } from "../server/fixed-crew/task-plan.ts";
import { assertTaskComplete } from "../server/fixed-crew/task-completion.ts";
import { ownerRecoverExecution, recoveryState } from "../server/main/task-execution-recovery.ts";
import { publishEndReceipt } from "../server/leader-common/process-receipts.ts";

for (const gate of ["verified-execution", "current-evidence"] as const) for (const who of ["leader", "owner"]) for (const retry of [false, true]) {
  test(`S3 ${who}${retry ? " retry" : ""}: ${gate} OFF verify then ON can reconcile consumed success and revise`, async (t) => {
    const f = await setup(t, { shipping: [] });
    f.store.changeTabPolicy(f.expected(), gate, false, confirmation(gate), f.actors.owner);
    f.approve(); f.run("build"); f.run("check", { checkName: "unit" }); f.run("review");
    if (gate === "current-evidence") writeFileSync(join(f.project, "a.txt"), "two");
    const id = f.action("build"), run = f.get().executions.at(-1)!;
    f.apply({ type: "start", executionId: id });
    f.apply({ type: "result", executionId: id, taskId: f.get().id, planVersion: f.get().planVersion,
      role: run.role, success: true, processEnd: "confirmed", evidence: gate === "verified-execution" ? [] : ["a.txt"] }, f.store.actor(run.role, run.sessionId));
    if (gate === "current-evidence") writeFileSync(join(f.project, "a.txt"), "one");
    const record = f.journalRun(id), log = join(f.root, `${id}.log`);
    writeFileSync(log, `CC_REPORT_BEGIN\n${JSON.stringify({ version: 1, runId: id, taskId: f.get().id, planVersion: 1,
      evidence: ["a.txt"], plan: null, findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [] })}\nCC_REPORT_END\n`);
    record.logPath = log;
    const journal = executionJournal(f.root, f.tab.id);
    Object.assign(journal.executions.find((entry) => entry.id === id)!, record); saveJournal(f.root, f.tab.id, journal);
    state.runRecords.set(id, { tabId: f.tab.id, seatKey: `${f.tab.id}.${run.role}`, status: "done", logPath: log } as any);
    await f.tool("verify_task_evidence", { expected: f.expected(), runId: id });
    assert.equal(f.get().executions.at(-1)!.verified, false);
    assert.equal(executionJournal(f.root, f.tab.id).executions.at(-1)!.consumed, true);
    f.store.changeTabPolicy(f.expected(), gate, true, undefined, f.actors.owner);
    f.approve();
    const plan = { ...f.plan, scope: "Continue after switching gate ON" };
    assert.throws(() => revisePlan(f.get(), plan), /Reconcile executions/);
    assert.throws(() => assertTaskComplete(f.get()), /Unresolved or unverified task execution/);
    const reconcile = () => f.tool("reconcile_task_execution", { expected: f.expected(), runId: id, reason: "Abandon evidence accepted while gate was OFF" });
    for (const patch of [{ planVersion: 2 }, { kind: "commit" }]) {
      const original = executionJournal(f.root, f.tab.id), changed = structuredClone(original);
      Object.assign(changed.executions.at(-1)!, patch); saveJournal(f.root, f.tab.id, changed);
      await assert.rejects(reconcile, /does not match/, "other plan versions and Git provenance must stay refused");
      saveJournal(f.root, f.tab.id, original);
    }
    if (who === "owner") {
      publishEndReceipt(join(f.root, "logs"), { pid: 12345, rootCreated: 1, known: [], run: { runId: id, tabId: f.tab.id, taskId: f.get().id } });
      assert.equal(recoveryState(f.tab.id).find((entry) => entry.runId === id)?.canAbandon, true, "owner recovery must offer this consumed worker");
      const original = executionJournal(f.root, f.tab.id), held = structuredClone(original), before = f.get();
      held.executions.push({ ...held.executions[0], id: "other-reservation", consumed: false, status: "reserved", processEnded: false });
      held.activeExecutionId = "other-reservation"; saveJournal(f.root, f.tab.id, held);
      await assert.rejects(() => ownerRecoverExecution({ tabId: f.tab.id, runId: id, taskId: before.id, planVersion: 1,
        expected: f.expected() }, "reconcile", "Must preserve the other reservation"), /Another execution owns the active reservation/);
      assert.deepEqual(executionJournal(f.root, f.tab.id), held, "owner recovery must never steal another reservation");
      assert.deepEqual(f.get(), before);
      saveJournal(f.root, f.tab.id, original);
    }
    const recover = () => who === "leader" ? reconcile() : ownerRecoverExecution({ tabId: f.tab.id, runId: id,
      taskId: f.get().id, planVersion: 1, expected: f.expected() }, "abandon", "Abandon evidence accepted while gate was OFF");
    if (retry) {
      const apply = f.store.apply;
      t.after(() => { f.store.apply = apply; });
      f.store.apply = () => { f.store.apply = apply; throw new Error("Injected reconciliation task publication failure"); };
      await assert.rejects(recover, /Injected reconciliation task publication failure/);
      const held = executionJournal(f.root, f.tab.id);
      assert.equal(held.activeExecutionId, id, "failed publication must retain the exact reservation");
      assert.equal(held.executions.at(-1)!.consumed, false, "retry brake must release consumption of unverified evidence");
    }
    await assert.doesNotReject(recover, "consumed success-unverified worker must be recoverable after gate ON");
    assert.equal(f.get().executions.at(-1)!.status, "failed");
    assert.equal(f.get().executions.at(-1)!.verified, false);
    assert.doesNotThrow(() => revisePlan(f.get(), plan));
    f.approve();
    assert.doesNotThrow(() => assertTaskComplete(f.get()));
    f.apply({ type: "plan", plan }, f.actors.planner);
    assert.equal(f.get().planVersion, 2);
  });
}

test("S3 verified consumed worker remains refused", async (t) => {
  const f = await setup(t); f.approve(); const id = f.run("build");
  f.journalRun(id);
  const journal = executionJournal(f.root, f.tab.id); journal.executions.at(-1)!.consumed = true; saveJournal(f.root, f.tab.id, journal);
  await assert.rejects(() => f.tool("reconcile_task_execution", { expected: f.expected(), runId: id, reason: "Must refuse accepted evidence" }), /No interrupted execution or finalization brake/);
  assert.equal(f.get().executions.at(-1)!.verified, true);
  assert.equal(recoveryState(f.tab.id).some((entry) => entry.runId === id), false);
});


for (const kind of ["checkpoint", "commit", "push", "publish"] as const) for (const who of ["leader", "owner"]) {
  test(`S3 ${who}: consumed success-unverified ${kind} is refused without journal changes`, async (t) => {
    const f = await setup(t, { shipping: ["commit", "push"] });
    f.approve(); f.run("build"); f.run("check", { checkName: "unit" }); f.run("review");
    const id = f.action(kind === "publish" ? "commit" : kind); f.finish(id);
    if (kind === "publish") {
      // New plans cannot publish. Seed a matching persisted legacy task record
      // and expose that exact record through the store's read boundary.
      const task = f.get(), get = f.store.get;
      task.executions.at(-1)!.kind = kind;
      writeFileSync(join(f.root, "tasks", `${f.tab.id}.json`), JSON.stringify(task));
      f.store.get = (tabId) => tabId === f.tab.id ? structuredClone(task) : get(tabId);
      t.after(() => { f.store.get = get; });
    }
    f.journalRun(id);
    const journal = executionJournal(f.root, f.tab.id);
    journal.executions.at(-1)!.consumed = true; saveJournal(f.root, f.tab.id, journal);
    publishEndReceipt(join(f.root, "logs"), { pid: 12345, rootCreated: 1, known: [], run: { runId: id, tabId: f.tab.id, taskId: f.get().id } });
    const beforeTask = f.get(), beforeJournal = executionJournal(f.root, f.tab.id);
    const taskRun = beforeTask.executions.at(-1)!;
    assert.equal(taskRun.kind, kind, "Git kind must be in the task record, not just the journal");
    assert.equal(taskRun.status, "success"); assert.equal(taskRun.verified, false);
    assert.equal(beforeJournal.activeExecutionId, null);
    const recover = () => who === "leader"
      ? f.tool("reconcile_task_execution", { expected: f.expected(), runId: id, reason: "Must refuse consumed Git result" })
      : ownerRecoverExecution({ tabId: f.tab.id, runId: id, taskId: beforeTask.id, planVersion: 1, expected: f.expected() }, "abandon", "Must refuse consumed Git result");
    await assert.rejects(recover, (error: Error) => {
      assert.doesNotMatch(error.message, /does not match the current task identity/);
      assert.equal(error.message, who === "leader" ? "No interrupted execution or finalization brake to reconcile." : "Stale recovery run, task or plan identity.", "consumed Git result must fail at the recovery guard");
      return true;
    });
    assert.deepEqual(executionJournal(f.root, f.tab.id), beforeJournal, "Git refusal must not interrupt, unconsume or hold a reservation");
    assert.deepEqual(f.get(), beforeTask, "Git refusal must not change the task");
  });
}
