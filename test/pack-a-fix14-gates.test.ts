import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { policyFixture, confirmation } from "./pack-a-policy-fixture.ts";
import { revisePlan } from "../server/fixed-crew/task-plan.ts";
import { taskNextStep } from "../server/fixed-crew/task-gates.ts";
import { assertTaskComplete } from "../server/fixed-crew/task-completion.ts";

for (const gate of ["verified-execution", "current-evidence"] as const) {
  test(`S1 ${gate} OFF permits revision and completion after real unverified verify`, (t) => {
    const f = policyFixture(t);
    f.store.changeTabPolicy(f.expected(), gate, false, confirmation(gate), f.actors.owner);
    f.approve();
    // Existing accepted checks/review cover "one". Produce a stale build at "two",
    // then restore "one" so only this new run lacks current evidence.
    if (gate === "current-evidence") writeFileSync(join(f.project, "a.txt"), "two");
    const id = f.action("build"), run = f.get().executions.find((entry) => entry.id === id)!;
    f.apply({ type: "start", executionId: id });
    f.apply({ type: "result", executionId: id, taskId: f.get().id, planVersion: f.get().planVersion,
      role: run.role, success: true, processEnd: "confirmed", evidence: gate === "verified-execution" ? [] : ["a.txt"] },
      f.store.actor(run.role, run.sessionId));
    if (gate === "current-evidence") writeFileSync(join(f.project, "a.txt"), "one");
    f.verify(id);
    const task = f.get(), ended = task.executions.find((entry) => entry.id === id)!;
    assert.equal(ended.status, "success"); assert.equal(ended.verified, false);
    assert.equal(ended.processEnd, "confirmed");
    assert.ok(task.gateSkips!.some((skip) => skip.gateId === gate && skip.operation === "verify"), "verify must record the actual OFF bypass");
    assert.doesNotMatch(taskNextStep(task), /verify_task_evidence|reconcile_task_execution/, "OFF must not send the Leader to consumed-run recovery");
    assert.doesNotThrow(() => assertTaskComplete(task), "OFF must not refuse completion for legitimate unverified success");
    const plan = { ...f.plan, scope: `Revised with ${gate} OFF` };
    assert.doesNotThrow(() => revisePlan(task, plan), "OFF must allow plan revision after legitimate unverified success");
    // Restore only the switch in a detached record to exercise the ON decision
    // against exactly the same success-unverified run, without fabricating it.
    const on = structuredClone(task); on.policySnapshot!.gates[gate] = true;
    assert.throws(() => revisePlan(on, plan), new RegExp(id.slice(0, 8)), "both ON must retain the revision hold");
    assert.match(taskNextStep(on), new RegExp(id.slice(0, 8)));
    assert.throws(() => assertTaskComplete(on), /Unresolved or unverified task execution/);
    f.apply({ type: "plan", plan }, f.actors.planner);
    assert.equal(f.get().planVersion, task.planVersion + 1, "public plan setter must allow the OFF state");
  });
}


test("S1 completion records current-evidence OFF before any verification attempt", (t) => {
  const f = policyFixture(t);
  f.store.changeTabPolicy(f.expected(), "current-evidence", false, confirmation("current-evidence"), f.actors.owner);
  f.approve(); const id = f.action("build"); f.finish(id);
  assert.equal(f.get().gateSkips!.length, 0, "control: no earlier bypass can supply the marker");
  f.apply({ type: "stage", stage: "complete" });
  const task = f.get();
  assert.equal(task.finishedWithGatesOff, true, "completion must visibly record its OFF bypass");
  assert.ok(task.gateSkips!.some((skip) => skip.gateId === "current-evidence" && skip.operation === "complete"));
  assert.equal(task.executions.find((run) => run.id === id)!.verified, false, "completion must not fabricate verification");
});

test("S1 settled-executions OFF does not strand a failed unknown run", (t) => {
  const f = policyFixture(t);
  f.store.changeTabPolicy(f.expected(), "settled-executions", false, confirmation("settled-executions"), f.actors.owner);
  f.approve(); const id = f.action("build"); f.finish(id, { success: false, processEnd: "unknown" });
  const plan = { ...f.plan, scope: "Revised after real settlement" };
  assert.throws(() => f.apply({ type: "plan", plan }, f.actors.planner), new RegExp(id.slice(0, 8)));
  f.apply({ type: "reconcile", executionId: id, processEnd: "confirmed", reason: "Confirmed the failed worker ended" });
  f.apply({ type: "plan", plan }, f.actors.planner);
  assert.equal(f.get().planVersion, 2);
});
