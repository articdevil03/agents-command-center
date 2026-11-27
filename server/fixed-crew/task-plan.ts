import { rulesDigestFields, validateRulesSnapshot, type RulesSnapshot } from "../work-rules/schema.ts";
import { defaultPolicy, validatePolicy, gateOn, type GatePolicy } from "../workflow-gates/policy.ts";
import { digest } from "./task-revision.ts";
import { validateTask, type Plan, type Task, type Revision, type Execution } from "./task-types.ts";
import type { Assignment, FixedSlot } from "./roster.ts";
import { validateNewPlan } from "./plan-schema.ts";
import { clampFirstScope } from "./first-scope.ts";

export function mustHaveFinal(plan: Plan): boolean {
  return ["high", "unknown"].includes(plan.risk.level) || plan.large || plan.integration;
}
// Loading historical task records still uses validatePlan, including legacy publish scope.
export function admitNewPlan(raw: unknown): Plan {
  const plan = validateNewPlan(raw);
  if (plan.shipping.includes("publish")) throw new Error("Publishing is not supported here; ship with commit and push only.");
  return plan;
}
export function createTask(id: string, tabId: string, raw: Plan, seats: Partial<Record<FixedSlot, Assignment>>, revision: Revision, policy: GatePolicy = defaultPolicy(), rulesSnapshot?: RulesSnapshot): Task {
  const plan = admitNewPlan(raw);
  if (rulesSnapshot !== undefined) rulesSnapshot = { ...validateRulesSnapshot(rulesSnapshot), digestVersion: 2 };
  return validateTask({ schemaVersion: 1, source: "planner", id, tabId, plan, planVersion: 1, planDigest: digest({ plan, seats, ...rulesDigestFields(rulesSnapshot) }), recordRevision: 1, firstScope: clampFirstScope(plan.scope.trim()),
    ...(rulesSnapshot === undefined ? {} : { rulesSnapshot: validateRulesSnapshot(rulesSnapshot) }),
    policySnapshot: validatePolicy(policy), gateSkips: [],
    stage: "planned", reviewPolicy: { finalRequired: mustHaveFinal(plan), reason: plan.reviewReason }, seats, coordinatorSessions: [],
    ownerScopeApproval: null, ownerRoughApproval: null, roughRevision: null, revision,
    revisions: [revision], executions: [], checks: [], reviews: [], checkpoints: [], findings: [], triage: {}, requests: [] });
}
export function executionRecoveryText(runs: Execution[]): string {
  const ids = runs.slice(0, 10).map((run) => run.id.slice(0, 8)).join(", ");
  return `Runs: ${ids}${runs.length > 10 ? ` and ${runs.length - 10} more` : ""}. Wait for live runs to end. For a finished run, use verify_task_evidence if its report is usable; otherwise use reconcile_task_execution with a reason (including a refused report).`;
}
export function revisePlan(current: Task, raw: Plan, seats = current.seats, rulesSnapshot = current.rulesSnapshot): Task {
  rulesSnapshot = current.rulesSnapshot; // A plan revision never changes this task's standing rules.
  // Every kind, including server Git, passes through task evidence verification.
  // Either evidence gate OFF permits success without fabricated verification.
  const verificationRequired = gateOn(current.policySnapshot, "verified-execution") && gateOn(current.policySnapshot, "current-evidence");
  const unsettled = current.executions.filter((run) => ["reserved", "running", "interrupted"].includes(run.status)
    || run.processEnd !== "confirmed" || verificationRequired && run.status === "success" && !run.verified);
  if (unsettled.length) throw new Error(`Reconcile executions before revising the plan. ${executionRecoveryText(unsettled)}`);
  const plan = admitNewPlan(raw);
  const next = structuredClone(current);
  // An unchanged plan keeps its original digest and approvals, including historical snapshot shapes.
  const content = (snapshot?: RulesSnapshot) => rulesDigestFields(snapshot && { ...snapshot, digestVersion: 2 });
  if (digest({ plan, seats, ...content(rulesSnapshot) }) === digest({ plan: current.plan, seats: current.seats, ...content(current.rulesSnapshot) })) return next;
  const nextDigest = digest({ plan, seats, ...rulesDigestFields(rulesSnapshot) });
  if (nextDigest === current.planDigest) return next;
  // next already carries the exact original snapshot, including its historical digest shape.
  next.plan = plan;
  next.seats = structuredClone(seats);
  next.planVersion = current.planVersion + 1;
  next.planDigest = nextDigest;
  next.reviewPolicy.finalRequired = mustHaveFinal(plan);
  next.reviewPolicy.reason = plan.reviewReason;
  if (current.ownerScopeApproval) next.scopeWasApproved = true;
  next.ownerScopeApproval = null;
  next.ownerRoughApproval = null;
  next.roughRevision = null;
  next.stage = "planned";
  if (Object.hasOwn(next, "finishedWithGatesOff")) next.finishedWithGatesOff = false;
  return next;
}
