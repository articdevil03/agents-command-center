import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import { admitNewPlan } from "../server/fixed-crew/task-plan.ts";
import { examplePlan, planInstructions } from "../server/fixed-crew/plan-schema.ts";
import { validatePlan } from "../server/fixed-crew/task-types.ts";
import { assertTaskGate } from "../server/fixed-crew/task-gates.ts";
import { assertTaskComplete } from "../server/fixed-crew/task-completion.ts";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { createGateStore } from "../server/workflow-gates/store.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";

test("S1 admission rejects review words and preserves runnable check names", () => {
  for (const name of ["review", "reviewer", "independent-review", "final-integration-review", "code_review", "CODE_REVIEW", "code review"]) {
    assert.throws(() => admitNewPlan({ ...examplePlan(), checks: [name] }),
      (error: Error) => error.message.includes(name) && /Reviews are not checks/.test(error.message), `review check must be refused: ${name}`);
  }
  const checks = ["javascript-syntax", "browser-theme-and-notes", "changed-file-line-cap", "theme-mutation-proof", "preview-render", "reviewable", "interviewer"];
  assert.deepEqual(admitNewPlan({ ...examplePlan(), checks }).checks, checks);
  assert.deepEqual(validatePlan({ ...examplePlan(), checks: ["independent-review"] }).checks, ["independent-review"], "saved historical records remain readable");
  const text = planInstructions();
  assert.match(text, /runnable verification checks that run BEFORE review/);
  assert.match(text, /Reviews and the final review are NOT checks/);
  assert.match(text, /review policy and the review gate control them/);
});

test("S1 task creation and revision refuse review checks without changing saved state", (t) => {
  const f = fixture(t), before = f.get();
  const bad = { ...f.plan, checks: ["independent-review"] };
  assert.throws(() => f.store.create("newtab", bad, f.seats, f.actors.planner), /Reviews are not checks: "independent-review"/);
  assert.equal(f.store.get("newtab"), null);
  assert.throws(() => f.apply({ type: "plan", plan: bad }, f.actors.planner), /Reviews are not checks: "independent-review"/);
  assert.deepEqual(f.get(), before);
  const consequence = GATE_CATALOG.find((gate) => gate.id === "plan-required")!.offConsequence;
  const policy = createGateStore(f.root).setTabOverride("owner-tab", "plan-required", false, { confirmed: true, consequence });
  assert.throws(() => f.store.createFromOwnerScope("owner-tab", bad, f.seats, f.actors.leader, policy.policy.revision), /Reviews are not checks: "independent-review"/);
  assert.equal(f.store.get("owner-tab"), null);
});

test("S1 real owner-scope tool refuses review checks even when Plan required is OFF", { timeout: 120_000 }, async () => {
  const f = await fixedServer();
  try {
    const consequence = GATE_CATALOG.find((gate) => gate.id === "plan-required")!.offConsequence;
    f.c.send({ type: "getWorkflowGates", requestId: "s1-gates-read", tabId: "fixed" });
    const current = await f.c.wait(() => f.c.messages.find((entry) => entry.requestId === "s1-gates-read"), "current gate settings");
    assert.equal(current.type, "workflowGates", JSON.stringify(current));
    f.c.send({ type: "setTabGateOverride", requestId: "s1-plan-off", tabId: "fixed", expected: null, revision: current.revision,
      gateId: "plan-required", enabled: false, confirmation: { confirmed: true, consequence } });
    const policy = await f.c.wait(() => f.c.messages.find((entry) => entry.requestId === "s1-plan-off"), "plan gate off");
    assert.equal(policy.type, "workflowGates", JSON.stringify(policy));
    const bad = await f.tool("create_task_from_owner_scope", { expected: null, plan: { ...plan(), checks: ["code_review"] }, policyRevision: policy.revision });
    assert.equal(bad.ok, false);
    assert.match(bad.text, /Reviews are not checks:.*code_review/);
    assert.equal(f.task(), null);
    const good = await f.tool("create_task_from_owner_scope", { expected: null, plan: { ...plan(), checks: ["preview-render"] }, policyRevision: policy.revision });
    assert.equal(good.ok, true, good.text);
  } finally { await f.close(); }
});

test("S1 real accept_planner_report returns the named refusal for initial and revised plans", { timeout: 120_000 }, async () => {
  const f = await fixedServer();
  try {
    const submit = async (checks: string[]) => {
      f.worker({ plan: { ...plan(), checks } });
      const start = await f.tool("begin_planning", { expected: f.expected(), brief: "Return the plan." });
      assert.equal(start.ok, true, start.text);
      await f.ended(start.value.runId);
      return f.tool("accept_planner_report", { expected: f.expected(), runId: start.value.runId });
    };
    let result = await submit(["independent-review"]);
    assert.equal(result.ok, false, "initial Planner admission refuses review check");
    assert.match(result.text, /Reviews are not checks:.*independent-review/);
    // Rejected reports leave an ended journal reservation to reconcile before retry.
    const rejected = f.journal().executions.at(-1)!;
    const recovery = await f.tool("reconcile_task_execution", { expected: f.expected(), runId: rejected.id, reason: "Invalid review check; request a corrected plan." });
    assert.equal(recovery.ok, true, recovery.text);
    result = await submit(["javascript-syntax", "preview-render"]);
    assert.equal(result.ok, true, result.text);
    const before = f.task();
    result = await submit(["final-integration-review"]);
    assert.equal(result.ok, false, "revised Planner admission refuses review check");
    assert.match(result.text, /Reviews are not checks:.*final-integration-review/);
    assert.deepEqual(f.task(), before);
  } finally { await f.close(); }
});

test("S1 real gates list only outstanding checks, capped at ten, and keep OFF functional", (t) => {
  const checks = ["syntax", "missing", "stale", "failed"];
  const f = fixture(t, { checks, shipping: [] }); f.approve(); f.run("build");
  f.run("check", { checkNames: checks }); f.run("review");
  const task = f.get(), revision = task.revision.digest;
  task.checks.find((c) => c.name === "stale")!.revision = "a".repeat(64);
  task.checks = task.checks.filter((c) => c.name !== "missing");
  const failed = task.checks.find((c) => c.name === "failed")!;
  // A separate execution fails; the successful syntax check remains current.
  const source = task.executions.find((e) => e.id === failed.executionId)!;
  task.executions.push({ ...source, id: "failed-run", status: "failed" }); failed.executionId = "failed-run";
  for (const kind of ["review", "final", "commit"] as const) {
    const prefix = kind === "commit" ? "Shipping checks" : "Required checks";
    assert.throws(() => assertTaskGate(task, { kind, route: "normal", change: "none" }),
      new RegExp(`^Error: ${prefix} are missing, failed or stale\\. missing, stale, failed$`));
  }
  assert.throws(() => assertTaskComplete(task), /^Error: Required current checks are missing\. missing, stale, failed$/);
  task.plan.checks.push(...Array.from({ length: 12 }, (_, i) => `extra-${i}`));
  assert.throws(() => assertTaskComplete(task), (error: Error) => {
    assert.equal(error.message, "Required current checks are missing. missing, stale, failed, extra-0, extra-1, extra-2, extra-3, extra-4, extra-5, extra-6 and 5 more"); return true;
  });
  task.policySnapshot!.gates["required-checks"] = false;
  assert.doesNotThrow(() => assertTaskComplete(task));
  assert.equal(task.gateSkips!.at(-1)!.gateId, "required-checks");
  assert.ok(task.gateSkips!.at(-1)!.what.includes("missing, stale, failed"));
  assert.equal(task.revision.digest, revision);
});
