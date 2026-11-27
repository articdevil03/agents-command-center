import "./pack-b-isolation.ts";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import type { TestContext } from "node:test";
import type { Task, Execution } from "../server/fixed-crew/task-types.ts";
import { defaultPolicy, type GateHooks } from "../server/workflow-gates/policy.ts";
import { GATE_CATALOG, type GateId } from "../server/workflow-gates/catalog.ts";
import type { OffConfirmation } from "../server/workflow-gates/store.ts";

export function confirmation(gate: GateId): OffConfirmation {
  return { confirmed: true, consequence: GATE_CATALOG.find(({ id }) => id === gate)!.offConsequence, ownerNote: "Owner chooses one agent" };
}

export function policyFixture(t: TestContext) {
  const f = fixture(t, { shipping: [] });
  f.approve(); f.run("build"); f.run("check", { checkName: "unit" }); f.run("review");
  return f;
}
export function off(task: Task, ...gates: (keyof ReturnType<typeof defaultPolicy>["gates"])[]): void {
  task.policySnapshot ??= defaultPolicy();
  for (const gate of gates) task.policySnapshot.gates[gate] = false;
}
export function runFor(task: Task, kind: Execution["kind"]): Execution {
  return task.executions.findLast((run) => run.kind === kind)!;
}
export function unresolved(task: Task): Execution {
  const run = { ...runFor(task, "build"), id: "unknown-run", status: "interrupted" as const, processEnd: "unknown" as const, verified: false };
  task.executions.push(run); return run;
}
export function release(task: Task, executionId: string): GateHooks {
  return { ownerReleases: [{ taskId: task.id, executionId, policyRevision: task.policySnapshot!.revision,
    ownerSessionId: "owner", reason: "Explicit release of identified unknown run", time: new Date().toISOString() }] };
}
export function fixState(task: Task): void {
  const review = runFor(task, "review");
  task.findings.push({ id: "finding", executionId: review.id, text: "Visible wrong behavior", real: true, minimal: false });
  task.triage.finding = { outcome: "FIX", reason: "Wrong behavior" };
  const checkpoint = { ...runFor(task, "build"), id: "checkpoint", kind: "checkpoint" as const };
  task.executions.push(checkpoint);
  task.checkpoints.push({ executionId: checkpoint.id, revision: task.revision.digest, evidence: checkpoint.evidence });
}
