import { assertPassAudit, passAuditState, ownerSelectedFix } from "./task-pass-audit.ts";
import { requireGate, gateAllows, gateOn, type GateHooks } from "../workflow-gates/policy.ts";
import { approvalCurrent, assertPolicyAdmission } from "./task-policy-events.ts";
import type { FixedSlot } from "./roster.ts";
import { mustHaveFinal, executionRecoveryText } from "./task-plan.ts";
import { changedPaths } from "./task-revision.ts";
import { validateTask, type Task, type Execution, type ActionKind, type Finding, type Review } from "./task-types.ts";

export type TaskAction = { kind: ActionKind; route: Execution["route"]; change: Execution["change"] };
export const ownerApproved = (task: Task) => {
  assertPolicyAdmission(task);
  return approvalCurrent(task, task.ownerScopeApproval) && task.ownerScopeApproval?.planVersion === task.planVersion && task.ownerScopeApproval.digest === task.planDigest;
};
export function needsRoughApproval(task: Task, action: TaskAction): boolean {
  return task.plan.visibleWork && ["polish", "check", "review", "final", "commit", "push", "publish"].includes(action.kind)
    && (!task.roughRevision || !approvalCurrent(task, task.ownerRoughApproval) || task.ownerRoughApproval?.revision !== task.roughRevision);
}
export function roughApprovalReady(task: Task): boolean {
  return task.stage === "inspected" || task.stage === "polish"
    || task.stage === "rough" && !gateOn(task.policySnapshot, "leader-inspection");
}
function roughNextStep(task: Task): string {
  if (!task.roughRevision || task.roughRevision !== task.revision.digest || !["rough", "inspected", "polish"].includes(task.stage)) return "Run and verify the rough first.";
  if (!roughApprovalReady(task) && gateOn(task.policySnapshot, "leader-inspection")) return task.executions.some((run) => run.kind === "visualCheck" && accepted(task, run.id, task.revision.digest))
    ? "The Leader still has to inspect the rough. Run and verify that inspection next. The Approve rough button appears after that."
    : "Run the visual check, then the Leader inspection of the rough; the owner's Approve rough button appears after that.";
  return "Approve the rough before polish or review.";
}
function unsettledNextStep(): string {
  return "If the run finished with a usable report, call verify_task_evidence for that run. Reconcile only if it ended without a usable report; reconcile marks it failed.";
}
export function taskNextStep(task: Task): string {
  if (task.policyMismatch || task.policyPublication) return "Retry the gate policy change before continuing.";
  if (task.stage === "interrupted") return "Reconcile the interrupted action before continuing.";
  if (task.executions.some((run) => ["reserved", "running"].includes(run.status))) return unsettledNextStep();
  if (gateOn(task.policySnapshot, "verified-execution") && gateOn(task.policySnapshot, "current-evidence")
    && task.executions.some((run) => run.status === "success" && !run.verified)) return executionRecoveryText(task.executions.filter((run) => run.status === "success" && !run.verified));
  if (!ownerApproved(task) && gateOn(task.policySnapshot, "scope-approval")) return "The owner must approve the plan.";
  if (task.plan.visibleWork && !(approvalCurrent(task, task.ownerRoughApproval) && task.ownerRoughApproval?.revision === task.roughRevision)
    && ["discussion", "planned", "rough", "inspected"].includes(task.stage)
    && (!task.roughRevision || task.roughRevision !== task.revision.digest)) return roughNextStep(task);
  if (task.plan.visibleWork && needsRoughApproval(task, { kind: "polish", route: "normal", change: "none" })) {
    if (gateOn(task.policySnapshot, "rough-approval")) return roughNextStep(task);
  }
  if (passAuditState(task).required) {
    const revision = task.revision.digest;
    // freshFinal may record an OFF skip. A status read must leave history unchanged.
    if ((!gateOn(task.policySnapshot, "planner-triage") || allFindingsTriaged(task))
      && (!gateOn(task.policySnapshot, "no-open-fix") || !hasOpenFix(task))
      && (!gateOn(task.policySnapshot, "required-checks") || allChecksPassed(task, revision))
      && (!gateOn(task.policySnapshot, "ordinary-review") || freshReview(task, revision))
      && (!needsFinal(task) || !gateOn(task.policySnapshot, "final-review") || freshFinal(structuredClone(task), revision))) return "Ask the owner to review the passed findings.";
  }
  return "Read get_fixed_task and run the next required action through its gates.";
}
function accepted(task: Task, executionId: string, revision?: string): Execution | undefined {
  return task.executions.find((e) => e.id === executionId && e.taskId === task.id && e.planVersion === task.planVersion
    && e.status === "success" && e.processEnd === "confirmed" && e.verified && e.evidence.length > 0
    && (revision === undefined || e.resultRevision === revision));
}
function clean(task: Task, review: Review): boolean {
  return review.findings.every((id) => {
    const finding = task.findings.find((f) => f.id === id);
    return finding && (!finding.real || task.triage[id]?.outcome === "PASS");
  });
}
export function allFindingsTriaged(task: Task): boolean {
  return task.findings.every((f) => !f.real || (!!task.triage[f.id]?.reason.trim() && ["FIX", "PASS"].includes(task.triage[f.id].outcome)));
}
export function openFixFindings(task: Task): Finding[] {
  return task.findings.filter((f) => f.real && (task.triage[f.id]?.outcome === "FIX" || ownerSelectedFix(task, f.id)) && !task.reviews.some((r) => r.resolved.includes(f.id)
    && accepted(task, r.executionId) && clean(task, r)));
}
export function hasOpenFix(task: Task): boolean {
  return openFixFindings(task).length > 0;
}
function findingIds(ids: string[]): string {
  return `${ids.slice(0, 10).join(", ") || "(none)"}${ids.length > 10 ? ` and ${ids.length - 10} more` : ""}`;
}
export function freshReview(task: Task, revision: string): boolean {
  return task.reviews.some((r) => !r.final && r.revision === revision && accepted(task, r.executionId, revision) && clean(task, r));
}
export const needsFinal = (task: Task) => task.reviewPolicy.finalRequired || mustHaveFinal(task.plan);
export function freshFinal(task: Task, revision: string): boolean {
  return task.reviews.some((r) => r.final && accepted(task, r.executionId) && (r.revision === revision && clean(task, r)
    || task.reviews.some((correction) => correction.baseFinal === r.executionId && correction.revision === revision
      && accepted(task, correction.executionId, revision) && clean(task, correction) && (finalCorrectionCoverage(task, r, correction) || gateAllows(task, "correction-coverage", "Final correction coverage is incomplete.", "final-coverage")))));
}
export function finalCorrectionCoverage(task: Task, final: Review, correction: Review): boolean {
  const before = task.revisions.find((r) => r.digest === final.revision);
  const after = task.revisions.find((r) => r.digest === correction.revision);
  if (!before || !after) return false;
  const changes = changedPaths(before, after);
  const unchanged = Object.keys(before.files).filter((p) => !changes.includes(p)).sort();
  const run = accepted(task, correction.executionId);
  const fix = task.executions.findLast((e) => e.kind === "fix" && e.resultRevision === correction.revision && accepted(task, e.id));
  return !!run && !!fix && changes.length > 0 && JSON.stringify([...correction.unchanged].sort()) === JSON.stringify(unchanged)
    && final.findings.every((id) => task.triage[id]?.outcome === "PASS" || correction.resolved.includes(id))
    && correction.resolved.every((id) => fix.batch.includes(id)) && run.role === (fix.route === "minimal" ? "minimalReviewer" : task.plan.design ? "reviewer2" : "reviewer1");
}
function outstandingChecks(task: Task, revision: string): string[] {
  return task.plan.checks.filter((name) => !task.checks.some((c) => c.name === name && c.revision === revision && accepted(task, c.executionId, revision)));
}
export function allChecksPassed(task: Task, revision: string): boolean {
  return outstandingChecks(task, revision).length === 0;
}
export function requiredChecksRefusal(task: Task, revision: string, prefix: string): string {
  const names = outstandingChecks(task, revision);
  return `${prefix} ${names.slice(0, 10).join(", ")}${names.length > 10 ? ` and ${names.length - 10} more` : ""}`;
}
export function validCheckpoint(task: Task): boolean {
  return task.checkpoints.some((c) => c.revision === task.revision.digest && accepted(task, c.executionId, c.revision));
}
export function newReviewSession(task: Task, execution: Execution): boolean {
  return !!execution.sessionId && !task.coordinatorSessions.includes(execution.sessionId)
    && !task.executions.some((e) => e.id !== execution.id && e.sessionId === execution.sessionId);
}
export function selectedRole(task: Task, action: TaskAction): FixedSlot {
  if (action.kind === "fix") {
    if (action.route === "minimal") return "minimalFixer";
    if (action.route === "postFinal") return task.plan.design ? "fixer1" : "fixer2";
    const last = task.reviews.at(-1);
    return last && task.executions.find((e) => e.id === last.executionId)?.role === "reviewer2" ? "fixer2" : "fixer1";
  }
  if (action.kind === "review") {
    const lastFix = task.executions.findLast((e) => e.kind === "fix");
    if (lastFix?.route === "minimal") return "minimalReviewer";
    if (lastFix?.route === "postFinal") return task.plan.design ? "reviewer2" : "reviewer1";
    return lastFix?.role === "fixer1" ? "reviewer2" : "reviewer1";
  }
  if (action.kind === "final") return task.plan.design ? "designFinal" : "final";
  if (["rough", "build", "polish"].includes(action.kind)) return task.plan.design ? "designCoder" : "coder";
  return action.kind === "assist" ? "helper" : "leader";
}
export function assertTaskGate(task: Task | null, action: TaskAction, execution?: Execution, hooks: GateHooks = {}): void {
  hooks = { ...hooks, currentExecutionId: execution?.id };
  if (!task) {
    if (action.kind === "assist") return;
    if (!hooks.leaderWorkRecord) throw new Error("An implementation plan is required.");
    validateTask(hooks.leaderWorkRecord);
    task = hooks.leaderWorkRecord;
    requireGate(task, "plan-required", "An implementation plan is required.", action.kind, hooks);
  }
  assertPolicyAdmission(task, execution);
  if (task.stage === "interrupted") requireGate(task, "interrupted-work-hold", "Check the interrupted action before continuing.", action.kind, hooks);
  if (action.kind === "assist") return;
  if (!ownerApproved(task)) requireGate(task, "scope-approval", "Approve this plan before building.", action.kind, hooks);
  if (needsRoughApproval(task, action)) requireGate(task, "rough-approval", roughNextStep(task), action.kind, hooks);
  if (task.executions.some((e) => (["running", "reserved", "interrupted"].includes(e.status) || e.processEnd !== "confirmed") && e.id !== execution?.id)) requireGate(task, "settled-executions", unsettledNextStep(), action.kind, hooks);
  const revision = task.revision.digest;
  if (!task.seats[selectedRole(task, action)] || hooks.assignmentFallback) requireGate(task, "assigned-position", "Assign the selected role before acting.", action.kind,
    hooks.assignmentFallback?.role === selectedRole(task, action) ? hooks : { ...hooks, assignmentFallback: undefined });
  if (task.plan.visibleWork && action.kind === "build") requireGate(task, "rough-first", "Visible work starts with a rough.", action.kind, hooks);
  if (action.kind === "visualCheck" && (!task.roughRevision || task.roughRevision !== revision)) requireGate(task, "current-rough", "Run the current rough before its visual check.", action.kind, hooks);
  if (action.kind === "inspect" && !task.executions.some((e) => e.kind === "visualCheck" && accepted(task, e.id, revision))) requireGate(task, "visual-check", "Run and visually check the rough before leader inspection.", action.kind, hooks);
  if (action.kind === "polish" && task.stage !== "inspected" && task.stage !== "polish") requireGate(task, "leader-inspection", "Inspect the rough before polishing.", action.kind, hooks);
  if (["review", "final"].includes(action.kind)) {
    if (!task.executions.some((e) => ["build", "polish", "fix"].includes(e.kind) && accepted(task, e.id))) requireGate(task, "verified-implementation", "Implementation has not been executed and verified.", action.kind, hooks);
    if (!allChecksPassed(task, revision)) requireGate(task, "required-checks", requiredChecksRefusal(task, revision, "Required checks are missing, failed or stale."), action.kind, hooks);
    if (execution && !newReviewSession(task, execution)) requireGate(task, "fresh-independent-session", "Review needs a fresh independent session.", action.kind, hooks);
  }
  if (action.kind === "final" && !freshReview(task, revision)) requireGate(task, "ordinary-review", "Run the ordinary review before final.", action.kind, hooks);
  if (["review", "final", "fix", "checkpoint", "commit", "push", "publish"].includes(action.kind)) {
    if (!allFindingsTriaged(task)) requireGate(task, "planner-triage", "The Planner must triage every finding.", action.kind, hooks);
  }
  if (action.kind === "fix" && !validCheckpoint(task)) requireGate(task, "checkpoint", "Create and verify the local checkpoint before fixing.", action.kind, hooks);
  if (action.kind === "fix") {
    const fixes = openFixFindings(task);
    if (!fixes.length) requireGate(task, "accepted-fix-batch", "No accepted fixes require a batch.", action.kind, hooks);
    const postFinal = task.reviews.some((r) => r.final);
    if (postFinal !== (action.route !== "normal")) requireGate(task, "post-final-route", "Use the required post-final route.", action.kind, hooks);
    if (action.route === "minimal" && (action.change !== "minimal" || fixes.some((f) => !f.minimal))) requireGate(task, "minimal-only-route", "Logic changes cannot use the minimal route.", action.kind, hooks);
    if (execution && JSON.stringify([...execution.batch].sort()) !== JSON.stringify(fixes.map((f) => f.id).sort())) requireGate(task, "complete-fix-batch", `Fix every accepted finding in one sequential batch. Open ids: ${findingIds(fixes.map((f) => f.id))}. Batch ids: ${findingIds(execution.batch)}.`, action.kind, hooks);
  }
  if (["commit", "push", "publish"].includes(action.kind)) {
    assertPassAudit(task, action.kind);
    if (hasOpenFix(task)) requireGate(task, "no-open-fix", `Finish the accepted fixes before shipping. Open FIX ids: ${findingIds(openFixFindings(task).map((f) => f.id))}. A fresh fix review or final review must list each id it verified as fixed in resolved, backed by a verified fix batch at this revision; otherwise it stays open. Only findings not yet triaged may receive a Planner PASS.`, action.kind, hooks);
    if (!freshReview(task, revision)) requireGate(task, "ordinary-review", "A fresh review of this revision is required.", action.kind, hooks);
    if (needsFinal(task) && !freshFinal(task, revision)) requireGate(task, "final-review", "A final review of this revision is required.", action.kind, hooks);
    if (!allChecksPassed(task, revision)) requireGate(task, "required-checks", requiredChecksRefusal(task, revision, "Shipping checks are missing, failed or stale."), action.kind, hooks);
    if (!task.plan.shipping.includes(action.kind as "commit")) requireGate(task, "approved-shipping-scope", "This shipping action is outside the approved scope.", action.kind, hooks);
  }
  // Stamp only the admitted reservation, never a caller's requested capability.
  // inspect consumes existing visual evidence; it does not need shell access.
  if (execution) {
    delete execution.executionCapability;
    if (["check", "visualCheck"].includes(action.kind) && execution.role === selectedRole(task, action)
      && !task.seats[execution.role]?.cli.startsWith("acp:")
      && execution.kind === action.kind) execution.executionCapability = "run-commands";
  }
}
