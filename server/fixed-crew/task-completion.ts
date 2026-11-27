import { assertPassAudit } from "./task-pass-audit.ts";
import { executionRecoveryText } from "./task-plan.ts";
import { requireGate, gateAllows, type GateHooks } from "../workflow-gates/policy.ts";
import { allChecksPassed, requiredChecksRefusal, allFindingsTriaged, freshFinal, freshReview, hasOpenFix, needsFinal, ownerApproved } from "./task-gates.ts";
import type { Task } from "./task-types.ts";

// Completion is shared by the stage transition and durable rollover. A saved
// stage label alone never certifies evidence or permission.
export function assertTaskComplete(task: Task, hooks: GateHooks = {}): void {
  assertPassAudit(task, "complete");
  const revision = task.revision.digest;
  if (task.stage === "interrupted") requireGate(task, "interrupted-work-hold", `Reconcile the interrupted task before completion. ${executionRecoveryText(task.executions.filter((run) => run.status === "interrupted"))}`, "complete", hooks);
  if (!ownerApproved(task)) requireGate(task, "scope-approval", "Owner scope and required rough approval are required.", "complete", hooks);
  if (task.plan.visibleWork && (!task.roughRevision || task.ownerRoughApproval?.planVersion !== task.planVersion
    || task.ownerRoughApproval.digest !== task.planDigest || task.ownerRoughApproval.revision !== task.roughRevision)) requireGate(task, "rough-approval", "Owner scope and required rough approval are required.", "complete", hooks);
  if (task.executions.some((run) => ["reserved", "running", "interrupted"].includes(run.status) || run.processEnd !== "confirmed")) requireGate(task, "settled-executions", `Unresolved or unverified task execution. ${executionRecoveryText(task.executions.filter((run) => ["reserved", "running", "interrupted"].includes(run.status) || run.processEnd !== "confirmed"))}`, "complete", hooks);
  if (task.executions.some((run) => run.status === "success" && !run.verified) && !gateAllows(task, "current-evidence", "Evidence must be successful, ended and current", "complete", hooks)) requireGate(task, "verified-execution", `Unresolved or unverified task execution. ${executionRecoveryText(task.executions.filter((run) => run.status === "success" && !run.verified))}`, "complete", hooks);
  if (!allChecksPassed(task, revision)) requireGate(task, "required-checks", requiredChecksRefusal(task, revision, "Required current checks are missing."), "complete", hooks);
  if (!freshReview(task, revision)) requireGate(task, "ordinary-review", "A fresh accepted ordinary review is required.", "complete", hooks);
  if (needsFinal(task) && !freshFinal(task, revision)) requireGate(task, "final-review", "A fresh accepted final review is required.", "complete", hooks);
  if (!allFindingsTriaged(task)) requireGate(task, "planner-triage", "Triage and resolve every accepted FIX before completion.", "complete", hooks);
  if (hasOpenFix(task)) requireGate(task, "no-open-fix", "Triage and resolve every accepted FIX before completion.", "complete", hooks);
  if (!task.plan.shipping.every((kind) => task.executions.some((run) => run.kind === kind
    && run.taskId === task.id && run.planVersion === task.planVersion && run.status === "success"
    && run.processEnd === "confirmed" && run.verified && run.evidence.length > 0
    && run.resultRevision === revision))) requireGate(task, "completed-shipping", "Approved shipping is unfinished.", "complete", hooks);
}

export function completedTaskSnapshot(task: Task): Task {
  return { ...task, stage: "complete", ...(task.gateSkips?.length ? { finishedWithGatesOff: true } : {}) };
}
