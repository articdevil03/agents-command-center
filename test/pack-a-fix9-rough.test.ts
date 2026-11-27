import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import { assertTaskGate, taskNextStep } from "../server/fixed-crew/task-gates.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";
import { STAGES } from "../server/fixed-crew/task-types.ts";

for (const inspection of [true, false]) test(`Q1 approved changed rough is never rerun, leader inspection ${inspection}`, (t) => {
  const f = fixture(t, { visibleWork: true });
  if (!inspection) f.store.changeTabPolicy(f.expected(), "leader-inspection", false, { confirmed: true,
    consequence: GATE_CATALOG.find((gate) => gate.id === "leader-inspection")!.offConsequence }, f.actors.owner);
  f.approve(); f.run("rough");
  if (inspection) { f.run("visualCheck"); f.run("inspect"); }
  f.apply({ type: "approveRough", roughRevision: f.get().roughRevision! }, f.actors.owner);
  const approval = f.get().ownerRoughApproval;
  writeFileSync(join(f.project, "a.txt"), "changed after owner approval");
  const stage = inspection ? "inspected" : "rough";
  f.approve(); // A later real event refreshes the content digest without changing the stage.
  assert.equal(f.get().stage, stage);
  assert.notEqual(f.get().revision.digest, f.get().roughRevision);
  assert.doesNotMatch(taskNextStep(f.get()), /Run and verify the rough first/, `${stage}: approved changed rough must not be rerun`);
  f.run("polish");
  assert.deepEqual(f.get().ownerRoughApproval, approval, "the real next action preserves owner approval");
});

test("P1 real polish edits retain approved rough and never suggest rerunning it through shipping", (t) => {
  const f = fixture(t, { visibleWork: true }); f.approve();
  f.run("rough"); f.run("visualCheck"); f.run("inspect");
  f.apply({ type: "approveRough", roughRevision: f.get().roughRevision! }, f.actors.owner);
  const approval = f.get().ownerRoughApproval;
  f.apply({ type: "stage", stage: "polish" });
  const polish = f.action("polish"); writeFileSync(join(f.project, "a.txt"), "polished"); f.finish(polish); f.verify(polish);
  assert.notEqual(f.get().revision.digest, f.get().roughRevision, "real polish changed covered files");
  const check = () => {
    assert.doesNotMatch(taskNextStep(f.get()), /the rough|rough before/i, `${f.get().stage}: approved rough must not be suggested again`);
    assert.deepEqual(f.get().ownerRoughApproval, approval);
  };
  check(); f.apply({ type: "stage", stage: "checks" }); f.run("check", { checkName: "unit" }); check();
  f.apply({ type: "stage", stage: "review" });
  const review = f.action("review"); f.finish(review);
  f.verify(review, { findings: [{ id: "p1", executionId: review, text: "Fix detail", real: true, minimal: false }] }); check();
  f.apply({ type: "triage", decisions: [{ findingId: "p1", outcome: "FIX", reason: "Visible detail" }] }, f.actors.planner);
  f.run("checkpoint"); const fix = f.action("fix", { batch: ["p1"] });
  f.apply({ type: "start", executionId: fix });
  const run = f.get().executions.find((run) => run.id === fix)!;
  writeFileSync(join(f.project, "a.txt"), "fixed polish");
  f.apply({ type: "result", executionId: fix, taskId: f.get().id, planVersion: f.get().planVersion, role: run.role,
    success: true, processEnd: "confirmed", evidence: ["evidence/fix.log"] }, f.store.actor(run.role, run.sessionId));
  f.verify(fix); check();
  f.run("check", { checkName: "unit" }); f.run("review", { resolved: ["p1"] }); check();
  f.apply({ type: "stage", stage: "final" }); f.run("final"); check();
  f.apply({ type: "stage", stage: "shipping" }); f.run("commit"); check(); f.run("push"); check();
});

test("P1 every stage and rough state agrees with the rough gate, including cleared approval recovery", (t) => {
  const f = fixture(t, { visibleWork: true }); f.approve(); f.run("rough"); f.run("visualCheck"); f.run("inspect");
  f.apply({ type: "approveRough", roughRevision: f.get().roughRevision! }, f.actors.owner);
  const saved = f.get();
  for (const stage of STAGES.filter((stage) => stage !== "interrupted")) {
    for (const state of ["none", "stale", "approved-changed", "cleared"] as const) {
      const task = structuredClone(saved); task.stage = stage;
      if (state === "none") { task.roughRevision = null; task.ownerRoughApproval = null; }
      if (state === "stale" || state === "approved-changed") task.revision.digest = "a".repeat(64);
      if (state !== "approved-changed") task.ownerRoughApproval = null;
      const next = taskNextStep(task);
      if (state === "approved-changed") {
        assert.doesNotMatch(next, /the rough|rough before/i, `${stage}/${state}: gates honour the current approval`);
      }
      else {
        assert.match(next, /the rough|rough before/i, `${stage}/${state}: missing rough work is named`);
        assert.throws(() => assertTaskGate(task, { kind: "check", route: "normal", change: "none" }),
          (error: Error) => error.message.includes(next), `${stage}/${state}: refusal and next step agree`);
      }
    }
  }
  f.apply({ type: "stage", stage: "polish" }); f.run("polish");
  f.store.changeTabPolicy(f.expected(), "fresh-independent-session", false, { confirmed: true,
    consequence: GATE_CATALOG.find((gate) => gate.id === "fresh-independent-session")!.offConsequence }, f.actors.owner);
  f.approve(); assert.equal(f.get().ownerRoughApproval, null);
  assert.match(taskNextStep(f.get()), /^Approve the rough/);
  f.apply({ type: "approveRough", roughRevision: f.get().roughRevision! }, f.actors.owner);
  assert.doesNotMatch(taskNextStep(f.get()), /the rough|rough before/i, "reapproval really recovers the polish stage");
});
