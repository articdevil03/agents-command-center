import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import { revisePlan } from "../server/fixed-crew/task-plan.ts";
import { transitionTask } from "../server/fixed-crew/task-transitions.ts";
import { taskNextStep } from "../server/fixed-crew/task-gates.ts";
import { assertTaskComplete } from "../server/fixed-crew/task-completion.ts";

test("S1 plan revision holds unverified success until real reconciliation", (t) => {
  const f = fixture(t); f.approve();
  const id = f.action("check"); f.finish(id);
  const plan = { ...f.plan, scope: "Revised scope" }, task = f.get();
  const refusal = new RegExp(`Reconcile executions before revising the plan.*${id.slice(0, 8)}`);
  assert.throws(() => revisePlan(task, plan), refusal, "unverified success must block plan revision");
  assert.throws(() => transitionTask(task, { type: "plan", plan }, f.actors.planner), refusal);
  assert.throws(() => f.apply({ type: "plan", plan }, f.actors.planner), refusal);
  assert.throws(() => f.store.create("tab1", plan, f.seats, f.actors.planner), /already exists/);
  assert.throws(() => f.store.createFromOwnerScope("tab1", plan, f.seats, f.actors.leader, 1), /already exists/);
  assert.throws(() => f.store.recover("tab1", plan, f.seats, f.actors.planner), /Only the Planner can recover a blocked task/);
  assert.throws(() => f.apply({ type: "stage", stage: "complete" }), new RegExp(`Unresolved or unverified task execution.*${id.slice(0, 8)}`));
  for (const text of [taskNextStep(task), (() => { try { assertTaskComplete(task); } catch (e) { return (e as Error).message; } return ""; })()]) {
    assert.ok(text.includes(id.slice(0, 8)), text);
    assert.match(text, /verify_task_evidence/); assert.match(text, /reconcile_task_execution with a reason/);
  }
  f.apply({ type: "reconcile", executionId: id, processEnd: "confirmed", reason: "Report was refused; rerun with named checks" });
  f.apply({ type: "plan", plan }, f.actors.planner);
  assert.equal(f.get().planVersion, 2);
});

test("S1 unknown process end blocks, verified and failed-confirmed results do not", (t) => {
  for (const outcome of ["unknown", "verified", "failed"] as const) {
    const f = fixture(t); f.approve(); const id = f.action("build");
    f.finish(id, { success: outcome !== "failed", processEnd: outcome === "unknown" ? "unknown" : "confirmed" });
    if (outcome === "verified") f.verify(id);
    const plan = { ...f.plan, scope: "Changed" };
    if (outcome === "unknown") assert.throws(() => f.apply({ type: "plan", plan }, f.actors.planner), new RegExp(id.slice(0, 8)));
    else { f.apply({ type: "plan", plan }, f.actors.planner); assert.equal(f.get().planVersion, 2); }
  }
});

test("S1 run naming is bounded and next step does not displace active work", (t) => {
  const f = fixture(t); f.approve(); const id = f.action("build"); f.finish(id);
  const task = f.get(), run = task.executions[0];
  task.executions = Array.from({ length: 13 }, (_, i) => ({ ...run, id: `run${String(i).padStart(5, "0")}-tail` }));
  assert.throws(() => revisePlan(task, f.plan), (error: Error) => {
    assert.match(error.message, /run00009 and 3 more/); assert.doesNotMatch(error.message, /run00010/); return true;
  });
  assert.match(taskNextStep(task), /and 3 more/);
  task.executions[0].status = "reserved";
  assert.doesNotMatch(taskNextStep(task), /Runs:/);
  task.stage = "interrupted"; task.executions[0].status = "interrupted";
  assert.throws(() => assertTaskComplete(task), /Reconcile the interrupted task before completion\. Runs: run00000/);
});

// Full server entry point, including planning after triage, shares the same guard.
test("S1 accept_planner_report cannot strand an unverified run during replanning", { timeout: 120_000 }, async () => {
  const { fixedServer, plan } = await import("./fixed-crew-execution-helpers.ts");
  const f = await fixedServer();
  try {
    const submit = async (scope: string) => {
      f.worker({ plan: { ...plan(), scope } });
      const started = await f.tool("begin_planning", { expected: f.expected(), brief: "Return a revised plan" });
      assert.equal(started.ok, true, started.text); await f.ended(started.value.runId);
      return f.tool("accept_planner_report", { expected: f.expected(), runId: started.value.runId });
    };
    assert.equal((await submit("Original scope")).ok, true);
    await f.approve();
    f.worker({ report: { resolved: ["F1"] } });
    const start = await f.tool("request_task_action", { expected: f.expected(), kind: "build", brief: "Build" });
    assert.equal(start.ok, true, start.text); await f.ended(start.value.runId);
    const verify = await f.tool("verify_task_evidence", { expected: f.expected(), runId: start.value.runId });
    assert.equal(verify.ok, false, verify.text);
    assert.equal(f.task().executions.find((run: any) => run.id === start.value.runId).status, "success");
    assert.equal(f.task().executions.find((run: any) => run.id === start.value.runId).verified, false);
    const revised = await submit("New scope");
    assert.equal(revised.ok, false, revised.text);
    assert.ok(revised.text.includes(start.value.runId.slice(0, 8)), revised.text);
  } finally { await f.close(); }
});


test("S2 failed run with unknown process end independently blocks plan revision", (t) => {
  const f = fixture(t); f.approve(); const id = f.action("build");
  f.finish(id, { success: false, processEnd: "unknown" });
  const run = f.get().executions.find((entry) => entry.id === id)!;
  assert.equal(run.status, "failed"); assert.equal(run.processEnd, "unknown");
  const plan = { ...f.plan, scope: "Changed after failed run" };
  assert.throws(() => f.apply({ type: "plan", plan }, f.actors.planner),
    new RegExp(`Reconcile executions before revising the plan.*${id.slice(0, 8)}`),
    "failed run with unknown process end must block plan revision");
  f.apply({ type: "reconcile", executionId: id, processEnd: "confirmed", reason: "Confirmed failed worker ended" });
  f.apply({ type: "plan", plan }, f.actors.planner);
  assert.equal(f.get().planVersion, 2);
});
