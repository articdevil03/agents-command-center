import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { reportInstructions, readWorkerReport } from "../server/fixed-crew/task-reports.ts";
import { admitNewPlan } from "../server/fixed-crew/task-plan.ts";
import { validatePlan, validateTask } from "../server/fixed-crew/task-types.ts";
import { examplePlan } from "../server/fixed-crew/plan-schema.ts";
import type { FixedExecution } from "../server/fixed-crew/task-execution.ts";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import { createTaskStore } from "../server/fixed-crew/task-store.ts";
import { digest } from "../server/fixed-crew/task-revision.ts";

function execution(taskId: string | null = null, planVersion = 0): FixedExecution {
  return { id: "actual-run", tabId: "tab1", taskId, planVersion, role: "planner", selectedSlot: "planner",
    selectionReason: "Assigned Planner", assignment: { cli: "codex", model: "gpt-6.1-sol", effort: "medium" },
    kind: "planning", status: "done", processEnded: true, consumed: false, logPath: null };
}
function instructedExample(run: FixedExecution) {
  const instructions = reportInstructions(run);
  const marker = "Valid report example (replace the example scope and paths with the actual work):\n";
  assert.ok(instructions.includes(marker), "instruction example must be found");
  return { instructions, report: JSON.parse(instructions.split(marker)[1]), contract: instructions.split(marker)[0] };
}
const required = ["id", "scope", "criteria", "blocks", "blocks[].id", "blocks[].scope", "blocks[].paths",
  "risk", "risk.level", "risk.reason", "risk.paths", "risk.verification", "visibleWork", "large", "integration", "design",
  "flagReasons", "flagReasons.visibleWork", "flagReasons.large", "flagReasons.integration", "flagReasons.design",
  "paths", "consumers", "sharedInputs", "checks", "shipping", "reviewReason"];

test("Planner contract and generated examples pass real report admission for initial and saved identity", (t) => {
  const f = fixture(t);
  for (const run of [execution(), execution("saved-task", 3)]) {
    const { instructions, report, contract } = instructedExample(run);
    for (const field of required) assert.ok(contract.includes(`plan.${field}:`), `missing instruction field plan.${field}`);
    assert.match(instructions, /taskId null and planVersion 0/);
    assert.equal(report.taskId, run.taskId); assert.equal(report.planVersion, run.planVersion); assert.equal(report.runId, run.id);
    assert.deepEqual(admitNewPlan(report.plan), report.plan);
    run.logPath = join(f.root, `report-${run.planVersion}.log`);
    writeFileSync(run.logPath, `CC_REPORT_BEGIN\n${JSON.stringify(report)}\nCC_REPORT_END\n`);
    assert.deepEqual(readWorkerReport(run, { status: "done", logPath: run.logPath }), report);
  }
});

test("six owned shared-style paths require integration and admit a consistent standard plan", () => {
  const plan = examplePlan();
  plan.paths = ["page-a.html", "page-a.js", "page-b.html", "page-b.js", "shared.css", "init.js"];
  plan.blocks[0].paths = plan.paths;
  plan.risk = { level: "standard", reason: "Shared styling and initialization reach both pages", paths: plan.paths, verification: ["Both pages"] };
  assert.throws(() => admitNewPlan(plan), /plan.integration:.*more than five/);
  plan.integration = true;
  assert.doesNotThrow(() => admitNewPlan(plan));
});

test("each declared shared input or single consumer requires integration and non-small risk", () => {
  for (const field of ["sharedInputs", "consumers"] as const) {
    const plan = examplePlan(); plan.risk.level = "standard"; plan[field] = ["shared.css"];
    assert.throws(() => admitNewPlan(plan), /plan.integration:.*sharedInputs or consumers/);
    plan.integration = true; assert.doesNotThrow(() => admitNewPlan(plan));
    plan.risk.level = "small";
    assert.throws(() => admitNewPlan(plan), /plan.risk.level:.*small/);
  }
});

test("overlapping block ownership requires integration", () => {
  const plan = examplePlan(); plan.blocks[0].paths = [...plan.paths];
  plan.blocks.push({ ...plan.blocks[0], id: "second" });
  assert.throws(() => admitNewPlan(plan), /plan.integration:.*overlapping/);
  plan.integration = true; assert.doesNotThrow(() => admitNewPlan(plan));
});

test("new plans require every bounded flag explanation and reject unknown keys with field names", () => {
  const plan = examplePlan(); delete plan.flagReasons;
  assert.throws(() => admitNewPlan(plan), /plan.flagReasons:.*required/);
  for (const flag of ["visibleWork", "large", "integration", "design"] as const) {
    const raw = examplePlan() as any; delete raw.flagReasons[flag];
    assert.throws(() => admitNewPlan(raw), new RegExp(`plan.flagReasons.${flag}:.*required`));
    for (const value of ["", " ", "x".repeat(8193)]) {
      raw.flagReasons[flag] = value;
      assert.throws(() => admitNewPlan(raw), new RegExp(`plan.flagReasons.${flag}:`));
    }
  }
  assert.throws(() => admitNewPlan({ ...examplePlan(), invented: true }), /plan.invented:.*unknown extra key/);
  const raw = examplePlan() as any; raw.risk.invented = true;
  assert.throws(() => admitNewPlan(raw), /plan.risk.invented:.*unknown extra key/);
});

test("containment guards both block and risk references, allowing all declared path categories", () => {
  for (const target of ["risk", "block"]) {
    const plan = examplePlan();
    (target === "risk" ? plan.risk : plan.blocks[0]).paths = ["undeclared.ts"];
    assert.throws(() => admitNewPlan(plan), /plan\.(risk|blocks\[0\]).paths:.*Unapproved task path/);
    plan.consumers = ["undeclared.ts"]; plan.integration = true; plan.risk.level = "standard";
    assert.doesNotThrow(() => admitNewPlan(plan));
  }
});

test("canonical field limits preserve existing ID path list and enum rules", () => {
  for (const id of ["bad id", "con", "toString", "x".repeat(129)]) {
    assert.throws(() => admitNewPlan({ ...examplePlan(), id }), /plan.id:/);
    assert.throws(() => admitNewPlan({ ...examplePlan(), checks: [id] }), /plan.checks\[0\]:/);
  }
  for (const path of ["../escape", "/absolute", "a\\b", "a//b", "a/.", "a/COM1.txt", "a.", "a ", "a:b", "x".repeat(513)]) {
    assert.throws(() => admitNewPlan({ ...examplePlan(), paths: [path] }), /plan.paths\[0\]:/);
  }
  for (const change of [{ criteria: [] }, { criteria: Array(501).fill("x") }, { checks: [] }, { paths: [] },
    { checks: ["same", "same"] }, { scope: "x".repeat(8193) }, { shipping: ["deploy"] }, { blocks: [] }]) {
    assert.throws(() => admitNewPlan({ ...examplePlan(), ...change }));
  }
  const plan = examplePlan(); plan.blocks.push({ ...plan.blocks[0] }); plan.integration = true;
  assert.throws(() => admitNewPlan(plan), /plan.blocks.id:.*unique/);
});

test("historical stored plans without explanations load without admission or policy rewriting", (t) => {
  const f = fixture(t); const old = f.get(); delete old.plan.flagReasons; delete old.rulesSnapshot;
  old.plan.consumers = ["legacy-consumer.ts"]; old.plan.shipping = ["publish"];
  old.planDigest = digest({ plan: old.plan, seats: old.seats });
  writeFileSync(join(f.root, "tasks/tab1.json"), JSON.stringify(old));
  const bytes = readFileSync(join(f.root, "tasks/tab1.json"));
  assert.deepEqual(validatePlan(old.plan), old.plan);
  assert.deepEqual(validateTask(old), old);
  assert.deepEqual(createTaskStore(f.root, () => f.project).get("tab1"), old);
  assert.deepEqual(readFileSync(join(f.root, "tasks/tab1.json")), bytes);
  assert.throws(() => admitNewPlan(old.plan), /plan.flagReasons/);
});
