import { recordPassAudit, ownerSelectedFix } from "./task-pass-audit.ts";
import type { RulesSnapshot } from "../work-rules/schema.ts";
import { requireGate, type GateHooks } from "../workflow-gates/policy.ts";
import { applyPolicyChange, assertPolicyAdmission, policyRevision, type PolicyChangeEvent } from "./task-policy-events.ts";
import { randomUUID } from "node:crypto";
import type { Assignment, FixedSlot } from "./roster.ts";
import { assertTaskGate, allFindingsTriaged, newReviewSession, selectedRole, roughApprovalReady, type TaskAction } from "./task-gates.ts";
import { revisePlan } from "./task-plan.ts";
import { assertTaskComplete } from "./task-completion.ts";
import { ACTIONS, STAGES, object, id, text, unique, path, enumeration, type Task, type Plan, type Execution, type Stage, type Decision, type Finding, type Review, type Check } from "./task-types.ts";

import { selectInitialShipping, type ShippingOffer } from "./task-shipping.ts";

export type Actor = Readonly<{ role: FixedSlot | "owner"; sessionId: string }>;
export type Event =
  | { type: "passAudit"; digest: string; fixIds: string[] }
  | PolicyChangeEvent
  | { type: "plan"; plan: Plan; seats?: Partial<Record<FixedSlot, Assignment>>; rulesSnapshot?: RulesSnapshot }
  | { type: "approvePlan"; shipping?: ("commit" | "push")[]; offerDigest?: string; shippingOffer?: ShippingOffer }
  | { type: "approveRough"; roughRevision: string }
  | { type: "stage"; stage: Stage }
  | { type: "action"; action: TaskAction; sessionId: string; batch: string[] }
  | { type: "start"; executionId: string }
  | { type: "result"; executionId: string; taskId: string; planVersion: number; role: FixedSlot; success: boolean; processEnd: Execution["processEnd"]; evidence: string[] }
  | { type: "verify"; executionId: string; checkName: string | null; checkNames?: string[]; findings: Finding[]; resolved: string[]; baseFinal: string | null; unchanged: string[] }
  | { type: "triage"; decisions: { findingId: string; outcome: "FIX" | "PASS"; reason: string }[] }
  | { type: "cancelRequest"; executionId: string; sessionId: string; reason: string }
  | { type: "reconcile"; executionId: string; processEnd: "confirmed"; reason: string };

function requireRole(actor: Actor, role: Actor["role"]): void {
  if (actor.role !== role) throw new Error("This actor cannot record this task event.");
}
function eventKeys(event: Event): void {
  const keys: Record<Event["type"], string[]> = {
    passAudit: ["digest", "fixIds"],
    policyChange: ["policy", "confirmations"],
    plan: ["plan", ...["seats", "rulesSnapshot"].filter((key) => Object.hasOwn(event, key))], approvePlan: ["shipping", "offerDigest", "shippingOffer"].filter((key) => Object.hasOwn(event, key)), approveRough: ["roughRevision"], stage: ["stage"], action: ["action", "sessionId", "batch"],
    start: ["executionId"], result: ["executionId", "taskId", "planVersion", "role", "success", "processEnd", "evidence"],
    verify: ["executionId", "checkName", ...(Object.hasOwn(event, "checkNames") ? ["checkNames"] : []), "findings", "resolved", "baseFinal", "unchanged"], triage: ["decisions"], reconcile: ["executionId", "processEnd", "reason"],
    cancelRequest: ["executionId", "sessionId", "reason"],
  };
  if (!Object.hasOwn(keys, event.type)) throw new Error("Unknown task event");
  object(event, ["type", ...keys[event.type]]);
}
function executionOf(task: Task, executionId: string): Execution {
  id(executionId);
  const execution = task.executions.find((e) => e.id === executionId && e.planVersion === task.planVersion);
  if (!execution) throw new Error("Unknown current execution");
  return execution;
}
function moveStage(next: Task, stage: Stage, hooks: GateHooks): void {
  enumeration(stage, STAGES);
  const revision = next.revision.digest;
  const success = (kind: string) => next.executions.some((e) => e.kind === kind && e.planVersion === next.planVersion && e.resultRevision === revision && e.verified);
  if (stage === "rough" && !success("rough")) requireGate(next, "rough-first", "Run the rough first", "stage:" + stage);
  if (stage === "inspected" && (next.stage !== "rough" || !success("inspect"))) requireGate(next, "leader-inspection", "Run and inspect the rough first", "stage:" + stage);
  if (stage === "polish") assertTaskGate(next, { kind: "polish", route: "normal", change: "none" }, undefined, hooks);
  if (stage === "checks" && !success("build") && !success("polish") && !success("fix")) requireGate(next, "verified-implementation", "Finish implementation first", "stage:" + stage);
  if (stage === "review") assertTaskGate(next, { kind: "review", route: "normal", change: "none" }, undefined, hooks);
  if (stage === "final") assertTaskGate(next, { kind: "final", route: "normal", change: "none" }, undefined, hooks);
  if (stage === "complete") assertTaskComplete(next, hooks);
  if (stage === "shipping") {
    const kind = next.plan.shipping[0];
    if (!kind) { requireGate(next, "approved-shipping-scope", "No shipping scope approved", "stage:" + stage); return; }
    assertTaskGate(next, { kind, route: "normal", change: "none" }, undefined, hooks);
  }
  if (["planned", "discussion", "interrupted", "fix"].includes(stage)) throw new Error("This stage is set by its owning event");
}
export function transitionTask(current: Task, event: Event, actor: Actor, interruptedCancellation = false, hooks: GateHooks = {}): { task: Task; executionId: string | null } {
  eventKeys(event);
  let next = structuredClone(current);
  let executionId: string | null = null;
  assertPolicyAdmission(next);
  if (event.type === "policyChange") next = applyPolicyChange(next, event, actor);
  else if (event.type === "passAudit") { recordPassAudit(next, event.digest, event.fixIds, actor); }
  else if (event.type === "plan") { requireRole(actor, "planner"); next = revisePlan(next, event.plan, event.seats, event.rulesSnapshot); }
  else if (event.type === "approvePlan") {
    requireRole(actor, "owner");
    if (event.shipping !== undefined || event.offerDigest !== undefined || event.shippingOffer !== undefined) {
      if (!event.shippingOffer || typeof event.offerDigest !== "string") throw new Error("A current server shipping offer is required.");
      selectInitialShipping(next, event.shipping, event.offerDigest, event.shippingOffer);
    }
    const approval = { planVersion: next.planVersion, digest: next.planDigest, revision: null, policyRevision: policyRevision(next) };
    next.ownerScopeApproval = approval;
    next.scopeWasApproved = true;
  } else if (event.type === "approveRough") {
    requireRole(actor, "owner");
    if (!roughApprovalReady(next) || !next.roughRevision || event.roughRevision !== next.roughRevision || event.roughRevision !== next.revision.digest) throw new Error("The inspected rough revision changed");
    const approval = { planVersion: next.planVersion, digest: next.planDigest, revision: event.roughRevision, policyRevision: policyRevision(next) };
    next.ownerRoughApproval = approval;
  } else if (event.type === "stage") {
    requireRole(actor, "leader"); moveStage(next, event.stage, hooks);
    next.stage = event.stage;
    if (next.gateSkips) next.finishedWithGatesOff = next.stage === "complete" && next.gateSkips.length > 0;
  } else if (event.type === "action") {
    requireRole(actor, "leader"); object(event.action, ["kind", "route", "change"]);
    enumeration(event.action.kind, ACTIONS); enumeration(event.action.route, ["normal", "minimal", "postFinal"]); enumeration(event.action.change, ["none", "minimal", "logic"]);
    id(event.sessionId); unique(event.batch, id);
    const execution: Execution = { id: randomUUID(), taskId: next.id, planVersion: next.planVersion, role: selectedRole(next, event.action), sessionId: event.sessionId,
      ...event.action, policyRevision: policyRevision(next), status: "reserved", revision: next.revision.digest, resultRevision: null, processEnd: "unknown", verified: false, evidence: [], findings: [], batch: event.batch };
    assertTaskGate(next, event.action, execution, hooks);
    if (hooks.assignmentFallback?.assignment) execution.assignment = structuredClone(hooks.assignmentFallback.assignment);
    next.executions.push(execution); executionId = execution.id;
    if (execution.kind === "fix") next.stage = "fix";
  } else if (event.type === "triage") {
    requireRole(actor, "planner");
    if (!Array.isArray(event.decisions) || event.decisions.length > 500 || new Set(event.decisions.map((d) => d.findingId)).size !== event.decisions.length) throw new Error("Duplicate triage decisions");
    for (const raw of event.decisions) {
      object(raw, ["findingId", "outcome", "reason"]); id(raw.findingId); text(raw.reason); enumeration(raw.outcome, ["FIX", "PASS"]);
      const finding = next.findings.find((f) => f.id === raw.findingId && f.real);
      if (!finding || next.triage[finding.id]) throw new Error(`Unknown or already triaged finding: decisions[].findingId ${raw.findingId} must name a real saved finding not already triaged`);
      const decision: Decision = { outcome: raw.outcome, reason: raw.reason };
      next.triage[finding.id] = decision;
    }
    if (!allFindingsTriaged(next)) requireGate(next, "planner-triage", "Triage every real finding in one record", event.type);
  } else {
    const execution = executionOf(next, event.executionId);
    if (event.type === "start") {
      requireRole(actor, "leader");
      if (execution.status !== "reserved") throw new Error("Execution already started");
      assertTaskGate(next, execution, execution, hooks);
      execution.status = "running";
    } else if (event.type === "result") {
      requireRole(actor, execution.role);
      if (actor.sessionId !== execution.sessionId || event.taskId !== next.id || event.planVersion !== next.planVersion || event.role !== execution.role) throw new Error("Evidence identity does not match the server execution");
      if (execution.status !== "running") throw new Error("Only a running execution can report a result");
      if (!["rough", "build", "polish", "fix"].includes(execution.kind) && execution.revision !== next.revision.digest) throw new Error("Read-only evidence changed its covered revision");
      enumeration(event.success, [true, false]); enumeration(event.processEnd, ["unknown", "confirmed", "failed"]); unique(event.evidence, path);
      execution.status = event.success ? "success" : "failed";
      execution.processEnd = event.processEnd; execution.evidence = event.evidence; execution.resultRevision = next.revision.digest;
    } else if (event.type === "cancelRequest") {
      requireRole(actor, "leader"); id(event.sessionId); text(event.reason);
      if (!(execution.status === "reserved" || interruptedCancellation && execution.status === "interrupted") || execution.sessionId !== event.sessionId) throw new Error("Only the exact unconsumed request can be cancelled");
      // The owning service proves no admission. Confirmed means no process launched.
      execution.status = "failed"; execution.processEnd = "confirmed"; execution.verified = false; execution.evidence = []; execution.resultRevision = null;
      if (interruptedCancellation && next.stage === "interrupted" && !next.executions.some((e) => ["reserved", "running", "interrupted"].includes(e.status) || e.processEnd !== "confirmed" || e.status === "success" && !e.verified)) next.stage = "planned";
    } else if (event.type === "reconcile") {
      requireRole(actor, "leader"); text(event.reason); enumeration(event.processEnd, ["confirmed"]);
      const unverifiedWorker = execution.status === "success" && !execution.verified && execution.processEnd === "confirmed"
        && !["checkpoint", "commit", "push", "publish"].includes(execution.kind);
      if (!unverifiedWorker && execution.status !== "interrupted" && execution.processEnd === "confirmed") throw new Error("No interrupted result to reconcile");
      if (execution.verified) throw new Error("Accepted evidence cannot be abandoned");
      execution.status = "failed"; execution.processEnd = "confirmed"; execution.evidence = []; execution.verified = false; execution.resultRevision = null;
      if (next.stage === "interrupted" && !next.executions.some((e) => ["reserved", "running", "interrupted"].includes(e.status) || e.processEnd !== "confirmed")) next.stage = "planned";
    } else {
      requireRole(actor, "leader");
      if (actor.sessionId === execution.sessionId) requireGate(next, "fresh-independent-session", "The leader must independently verify the result", event.type);
      if (execution.verified) throw new Error("Evidence must be successful, ended and current");
      if (execution.status !== "success" || execution.processEnd !== "confirmed" || !execution.evidence.length) {
        requireGate(next, "verified-execution", "Evidence must be successful, ended and current", event.type, hooks);
        return { task: next, executionId };
      }
      if (execution.resultRevision !== next.revision.digest) {
        requireGate(next, "current-evidence", "Evidence must be successful, ended and current", event.type, hooks);
        return { task: next, executionId };
      }
      if (["review", "final"].includes(execution.kind) && !newReviewSession(next, execution)) requireGate(next, "fresh-independent-session", "Review session is not fresh", event.type);
      unique(event.resolved, id); unique(event.unchanged, path);
      if (!Array.isArray(event.findings) || event.findings.length > 500) throw new Error("Invalid findings");
      if (!["review", "final"].includes(execution.kind) && (event.findings.length || event.resolved.length || event.baseFinal !== null || event.unchanged.length)) throw new Error("Only reviews can supply findings or coverage");
      for (const finding of event.findings) {
        object(finding, ["id", "executionId", "text", "real", "minimal"]); id(finding.id); text(finding.text);
        enumeration(finding.real, [true, false]); enumeration(finding.minimal, [true, false]);
        if (finding.executionId !== execution.id || next.findings.some((f) => f.id === finding.id)) throw new Error(`Duplicate or mismatched finding: findings[${finding.id}].id must be unique and executionId must be ${execution.id}`);
        next.findings.push(structuredClone(finding));
      }
      const verifiedResolved: string[] = [];
      for (const findingId of event.resolved) {
        const fix = next.executions.findLast((e) => e.kind === "fix" && e.verified && e.resultRevision === next.revision.digest && e.batch.includes(findingId));
        if (!fix || (next.triage[findingId]?.outcome !== "FIX" && !ownerSelectedFix(next, findingId)) || selectedRole(next, execution) !== execution.role) requireGate(next, "correction-coverage", `A fresh follow-up must verify the accepted batch. Finding ${findingId}: ${!fix ? "no verified fix batch at the current revision lists it" : (next.triage[findingId]?.outcome !== "FIX" && !ownerSelectedFix(next, findingId)) ? "it is not triaged FIX" : "the review seat does not match"}.`, event.type);
        else verifiedResolved.push(findingId);
      }
      execution.verified = true;
      execution.findings = event.findings.map((f) => f.id);
      const evidence = { executionId: execution.id, revision: next.revision.digest, evidence: [...execution.evidence] };
      if (execution.kind === "check") {
        const names = event.checkNames ?? [event.checkName!];
        unique(names, text);
        if (!names.length || names.some((name) => !next.plan.checks.includes(name))) throw new Error("Unknown required check: checkName or checkNames must name plan.checks entries");
        for (const name of names) { const check: Check = { ...evidence, name }; next.checks.push(check); }
      } else if (event.checkName !== null || event.checkNames !== undefined) throw new Error("Only checks have a check name");
      if (execution.kind === "review" || execution.kind === "final") {
        const review: Review = { ...evidence, final: execution.kind === "final", findings: execution.findings, resolved: verifiedResolved, baseFinal: event.baseFinal, unchanged: event.unchanged };
        if (event.baseFinal !== null && !next.reviews.some((r) => r.final && r.executionId === event.baseFinal)) throw new Error("Unknown base final review");
        next.reviews.push(review);
      }
      if (execution.kind === "checkpoint") next.checkpoints.push(evidence);
      if (execution.kind === "rough") { next.roughRevision = next.revision.digest; next.ownerRoughApproval = null; next.stage = "rough"; }
      if (execution.kind === "inspect") {
        if (next.stage !== "rough" || next.roughRevision !== next.revision.digest) requireGate(next, "current-rough", "Only the current rough can be inspected", event.type, hooks);
        next.stage = "inspected";
      }
      // A verification is a record, never a worker launch or an automatic round.
    }
  }
  return { task: next, executionId };
}
