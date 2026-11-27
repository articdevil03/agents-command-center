import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import { assertTaskGate, taskNextStep } from "../server/fixed-crew/task-gates.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";
import { createTaskStore } from "../server/fixed-crew/task-store.ts";

test("M3 refusal and Next step agree at every missing rough step", (t) => {
  const f = fixture(t, { visibleWork: true }); f.approve();
  const check = (pattern: RegExp) => {
    const task = f.get(), next = taskNextStep(task);
    assert.match(next, pattern);
    for (const kind of ["polish", "review"] as const) assert.throws(() => assertTaskGate(task, { kind, route: "normal", change: "none" }), (error: Error) => {
      assert.match(error.message, pattern); assert.ok(error.message.includes(next), "refusal uses the same next step"); return true;
    });
  };
  check(/^Run and verify the rough first/);
  f.run("rough"); check(/^Run the visual check/);
  f.run("visualCheck"); check(/^The Leader still has to inspect the rough\. Run and verify that inspection next\./);
  f.run("inspect"); check(/^Approve the rough/);
  f.apply({ type: "approveRough", roughRevision: f.get().roughRevision! }, f.actors.owner);
  f.run("polish"); f.run("check", { checkName: "unit" });
  const review = f.action("review"); f.finish(review);
  f.verify(review, { findings: [{ id: "fix-me", executionId: review, text: "Visible defect", real: true, minimal: false }] });
  f.apply({ type: "triage", decisions: [{ findingId: "fix-me", outcome: "FIX", reason: "Wrong behaviour" }] }, f.actors.planner);
  f.run("checkpoint"); const fix = f.action("fix", { batch: ["fix-me"] }); f.finish(fix); f.verify(fix);
  assert.equal(f.get().stage, "fix");
  {
    f.store.changeTabPolicy(f.expected(), "fresh-independent-session", false, { confirmed: true,
      consequence: GATE_CATALOG.find((gate) => gate.id === "fresh-independent-session")!.offConsequence }, f.actors.owner);
    f.approve(); check(/^Run and verify the rough first/);
  }
  f.apply({ type: "plan", plan: { ...f.plan, scope: "Updated scope" } }, f.actors.planner); f.approve();
  assert.equal(f.get().stage, "planned"); check(/^Run and verify the rough first/);
  const stale = fixture(t, { visibleWork: true }); stale.approve(); stale.run("rough");
  writeFileSync(join(stale.project, "a.txt"), "new revision");
  stale.approve();
  const task = stale.get(); assert.notEqual(task.revision.digest, task.roughRevision);
  assert.match(taskNextStep(task), /^Run and verify the rough first/);
  assert.throws(() => assertTaskGate(task, { kind: "polish", route: "normal", change: "none" }), /Run and verify the rough first/);
});

test("M3 a reconciled planned stage with a saved rough needs a new rough after a gate change", (t) => {
  const f = fixture(t, { visibleWork: true }); f.approve(); f.run("rough"); f.run("visualCheck"); f.run("inspect");
  f.apply({ type: "approveRough", roughRevision: f.get().roughRevision! }, f.actors.owner);
  const id = f.action("polish"); f.finish(id, { processEnd: "unknown" });
  const store = createTaskStore(f.root, () => f.project), get = () => store.get("tab1")!;
  let sequence = 0;
  const expected = () => ({ tabId: "tab1", taskId: get().id, planVersion: get().planVersion, recordRevision: get().recordRevision, requestId: `restart-${++sequence}` });
  const leader = store.actor("leader"), owner = store.actor("owner");
  assert.equal(get().stage, "interrupted");
  store.apply(expected(), { type: "reconcile", executionId: id, processEnd: "confirmed", reason: "Abandon the unsettled polish" }, leader);
  assert.equal(get().stage, "planned"); assert.ok(get().roughRevision);
  store.changeTabPolicy(expected(), "fresh-independent-session", false, { confirmed: true,
    consequence: GATE_CATALOG.find((gate) => gate.id === "fresh-independent-session")!.offConsequence }, owner);
  store.apply(expected(), { type: "approvePlan" }, owner);
  assert.match(taskNextStep(get()), /^Run and verify the rough first/);
  assert.throws(() => store.apply(expected(), { type: "action", action: { kind: "polish", route: "normal", change: "none" }, sessionId: "new-worker", batch: [] }, leader), /Run and verify the rough first/);
});
