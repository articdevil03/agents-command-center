import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import { assertTaskGate, taskNextStep } from "../server/fixed-crew/task-gates.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";

test("K1 rough refusal names the reachable step; inspection OFF exposes owner approval", (t) => {
  for (const inspection of [true, false]) {
    const f = fixture(t, { visibleWork: true });
    if (!inspection) {
      f.store.changeTabPolicy(f.expected(), "leader-inspection", false, { confirmed: true,
        consequence: GATE_CATALOG.find((gate) => gate.id === "leader-inspection")!.offConsequence }, f.actors.owner);
    }
    f.approve(); f.run("rough");
    if (inspection) {
      assert.throws(() => f.action("polish"), (error: Error) => {
        assert.match(error.message, /Run the visual check, then the Leader inspection/);
        assert.doesNotMatch(error.message, /Approve the rough before/); return true;
      });
      assert.match(taskNextStep(f.get()), /visual check/);
      assert.throws(() => f.apply({ type: "approveRough", roughRevision: f.get().roughRevision! }, f.actors.owner), /revision/);
      f.run("visualCheck"); assert.match(taskNextStep(f.get()), /^The Leader still has to inspect the rough\. Run and verify that inspection next\./); f.run("inspect");
    }
    assert.throws(() => f.action("polish"), /Approve the rough before/);
    const context = vm.createContext({ window: {} });
    vm.runInContext(readFileSync("public/fixed-crew/task-state.js", "utf8"), context);
    const ui = context.window.CC_FIXED_CREW.createTaskState();
    assert.equal(ui.canApprove({ task: f.get(), tab: { id: "tab1" }, kind: "rough", fresh: true, connected: true, blocked: false }), true);
    f.apply({ type: "approveRough", roughRevision: f.get().roughRevision! }, f.actors.owner);
    assert.doesNotThrow(() => f.action("polish"));
  }
  assert.doesNotThrow(() => assertTaskGate(null, { kind: "assist", route: "normal", change: "none" }));
  assert.throws(() => assertTaskGate(null, { kind: "polish", route: "normal", change: "none" }), /implementation plan/);
  const plain = fixture(t); plain.approve(); assert.doesNotThrow(() => plain.action("build"));
});
