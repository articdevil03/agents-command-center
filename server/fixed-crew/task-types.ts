import { validatePassAudit, type PassAudit } from "./task-pass-audit.ts";
import { validateRulesSnapshot, type RulesSnapshot } from "../work-rules/schema.ts";
import { validatePolicy, validateSkips, type GatePolicy, type GateSkip } from "../workflow-gates/policy.ts";
import { object, text, id, path, array, unique, enumeration, integer, hash, bool } from "./task-values.ts";
import { validatePlan, type Plan } from "./plan-schema.ts";
export { object, text, id, path, array, unique, enumeration, integer, hash, bool } from "./task-values.ts";
export { validatePlan, type Plan } from "./plan-schema.ts";
import { validateAssignment } from "./assignment.ts";
import { FIXED_CREW, type Assignment, type FixedSlot } from "./roster.ts";
import { validatePolicyHistory, type PolicyChange, type PolicyPublication } from "./task-policy-events.ts";

export const STAGES = ["discussion", "planned", "rough", "inspected", "polish", "checks", "review", "fix", "final", "shipping", "complete", "interrupted"] as const;
export const ACTIONS = ["assist", "rough", "build", "polish", "check", "visualCheck", "inspect", "review", "checkpoint", "fix", "final", "commit", "push", "publish"] as const;
export type Stage = typeof STAGES[number];
export type ActionKind = typeof ACTIONS[number];
export type Revision = { digest: string; files: Record<string, string> };
export type Approval = { planVersion: number; digest: string; revision: string | null; policyRevision?: number };
export type Execution = {
  id: string; taskId: string; planVersion: number; role: FixedSlot; sessionId: string;
  kind: ActionKind; status: "reserved" | "running" | "success" | "failed" | "interrupted";
  revision: string; resultRevision: string | null; processEnd: "unknown" | "confirmed" | "failed";
  verified: boolean; evidence: string[]; findings: string[]; route: "normal" | "minimal" | "postFinal";
  change: "none" | "minimal" | "logic"; batch: string[];
  // Absent on older records and ordinary read-only workers. Commands can write files.
  executionCapability?: "run-commands";
  policyRevision?: number;
  assignment?: Assignment;
};
export type Evidence = { executionId: string; revision: string; evidence: string[] };
export type Review = Evidence & { final: boolean; findings: string[]; resolved: string[]; baseFinal: string | null; unchanged: string[] };
export type Check = Evidence & { name: string };
export type Finding = { id: string; executionId: string; text: string; real: boolean; minimal: boolean };
export type Decision = { outcome: "FIX" | "PASS"; reason: string };
export type Task = {
  source?: "planner" | "leader-supplied";
  firstScope?: string; // Scope text of plan version 1, saved once at creation (see first-scope.ts).
  ownerRequest?: string; // Legacy name of firstScope (round 7 build); read, never written.
  scopeWasApproved?: boolean;
  planDiscarded?: boolean; // Set once by the owner's "Discard this plan" on a never-approved plan, just before it is archived.
  rulesSnapshot?: RulesSnapshot;
  passAudit?: PassAudit;
  policySnapshot?: GatePolicy; gateSkips?: GateSkip[]; finishedWithGatesOff?: boolean;
  policyHistory?: PolicyChange[]; policyMismatch?: { expectedRevision: number; actualRevision: number }; policyPublication?: PolicyPublication;
  schemaVersion: 1; id: string; tabId: string; plan: Plan; planVersion: number; planDigest: string; recordRevision: number;
  stage: Stage; reviewPolicy: { finalRequired: boolean; reason: string };
  coordinatorSessions: string[];
  seats: Partial<Record<FixedSlot, Assignment>>;
  ownerScopeApproval: Approval | null; ownerRoughApproval: Approval | null; roughRevision: string | null;
  revision: Revision; revisions: Revision[]; executions: Execution[]; checks: Check[]; reviews: Review[]; checkpoints: Evidence[];
  findings: Finding[]; triage: Record<string, Decision>; requests: { id: string; digest: string; result: { recordRevision: number; executionId: string | null } }[];
};

function evidence(raw: unknown, extra: string[] = []): void {
  object(raw, ["executionId", "revision", "evidence", ...extra]); id(raw.executionId); hash(raw.revision); unique(raw.evidence, path);
  if (!raw.evidence.length) throw new Error("Evidence references required");
}
export function validateTask(raw: unknown): Task {
  object(raw, ["schemaVersion", "id", "tabId", "plan", "planVersion", "planDigest", "recordRevision", "stage", "reviewPolicy", "coordinatorSessions", "seats", "ownerScopeApproval", "ownerRoughApproval", "roughRevision", "revision", "revisions", "executions", "checks", "reviews", "checkpoints", "findings", "triage", "requests", ...["firstScope", "ownerRequest", "scopeWasApproved", "planDiscarded", "passAudit", "rulesSnapshot", "source", "policySnapshot", "gateSkips", "finishedWithGatesOff", "policyHistory", "policyMismatch", "policyPublication"].filter((key) => Object.hasOwn(raw as object, key))]);
  for (const key of ["firstScope", "ownerRequest"]) {
    if (Object.hasOwn(raw, key) && (typeof raw[key] !== "string" || !raw[key].trim() || raw[key].length > 200_000)) throw new Error("Invalid first plan scope");
  }
  if (Object.hasOwn(raw, "scopeWasApproved")) bool(raw.scopeWasApproved);
  if (Object.hasOwn(raw, "planDiscarded") && (raw.planDiscarded !== true || raw.ownerScopeApproval !== null || raw.scopeWasApproved === true)) throw new Error("Invalid discarded plan flag");
  if (Object.hasOwn(raw, "source")) enumeration(raw.source, ["planner", "leader-supplied"]);
  if (Object.hasOwn(raw, "rulesSnapshot")) validateRulesSnapshot(raw.rulesSnapshot);
  if (Object.hasOwn(raw, "passAudit")) validatePassAudit(raw.passAudit);
  validatePolicyHistory(raw as Task);
  if (Object.hasOwn(raw, "policySnapshot")) validatePolicy(raw.policySnapshot);
  if (Object.hasOwn(raw, "gateSkips")) validateSkips(raw.gateSkips, raw as Task, raw.policySnapshot);
  if (Object.hasOwn(raw, "finishedWithGatesOff") && raw.finishedWithGatesOff !== (raw.stage === "complete" && !!raw.gateSkips?.length)) throw new Error("Invalid finished-with-gates-off flag");
  enumeration(raw.schemaVersion, [1]); id(raw.id); id(raw.tabId); validatePlan(raw.plan);
  integer(raw.planVersion); integer(raw.recordRevision); hash(raw.planDigest); enumeration(raw.stage, STAGES);
  unique(raw.coordinatorSessions, id);
  object(raw.reviewPolicy, ["finalRequired", "reason"]); bool(raw.reviewPolicy.finalRequired); text(raw.reviewPolicy.reason);
  if (!raw.seats || typeof raw.seats !== "object" || Array.isArray(raw.seats)) throw new Error("Invalid selected seats");
  for (const [slot, seat] of Object.entries(raw.seats)) {
    enumeration(slot, FIXED_CREW.map((s) => s.slot));
    if (!seat || typeof seat !== "object" || Array.isArray(seat)) throw new Error("Invalid seat snapshot");
    object(seat, Object.hasOwn(seat, "advisor") ? ["cli", "model", "effort", "advisor"] : ["cli", "model", "effort"]);
    validateAssignment(seat);
  }
  for (const approval of [raw.ownerScopeApproval, raw.ownerRoughApproval]) if (approval !== null) {
    object(approval, ["planVersion", "digest", "revision", ...(Object.hasOwn(approval, "policyRevision") ? ["policyRevision"] : [])]); integer(approval.planVersion); hash(approval.digest);
    if (Object.hasOwn(approval, "policyRevision")) integer(approval.policyRevision);
    if (approval.revision !== null) hash(approval.revision);
    if (approval.planVersion !== raw.planVersion || approval.digest !== raw.planDigest) throw new Error("Stale saved approval");
  }
  if (raw.ownerScopeApproval?.revision !== null && raw.ownerScopeApproval !== null) throw new Error("Scope approval cannot approve a file revision");
  if (raw.ownerRoughApproval !== null && (!raw.roughRevision || raw.ownerRoughApproval.revision !== raw.roughRevision)) throw new Error("Rough approval reference mismatch");
  if (raw.roughRevision !== null) hash(raw.roughRevision);
  object(raw.revision, ["digest", "files"]); hash(raw.revision.digest);
  const files = raw.revision.files;
  if (!files || typeof files !== "object" || Array.isArray(files) || Object.keys(files).length > 10000) throw new Error("Invalid revision files");
  for (const [name, digest] of Object.entries(files)) { path(name); if (digest !== "missing" && digest !== "directory") hash(digest); }
  array(raw.revisions, (r) => {
    object(r, ["digest", "files"]); hash(r.digest);
    if (!r.files || typeof r.files !== "object" || Array.isArray(r.files) || Object.keys(r.files).length > 10000) throw new Error("Invalid saved coverage");
    for (const [name, value] of Object.entries(r.files)) { path(name); if (value !== "missing" && value !== "directory") hash(value); }
  });
  const revisions = new Set(raw.revisions.map((r: Revision) => r.digest));
  if (revisions.size !== raw.revisions.length || !revisions.has(raw.revision.digest)) throw new Error("Invalid revision references");
  array(raw.executions, (e) => {
    object(e, ["id", "taskId", "planVersion", "role", "sessionId", "kind", "status", "revision", "resultRevision", "processEnd", "verified", "evidence", "findings", "route", "change", "batch", ...["executionCapability", "policyRevision", "assignment"].filter((key) => Object.hasOwn(e, key))]);
    if (Object.hasOwn(e, "policyRevision")) integer(e.policyRevision);
    id(e.id); id(e.sessionId); integer(e.planVersion); enumeration(e.role, FIXED_CREW.map((s) => s.slot));
    if (e.assignment !== undefined) validateAssignment(e.assignment);
    if (!raw.seats[e.role] && !e.assignment) throw new Error("Missing execution assignment");
    if (e.taskId !== raw.id || e.planVersion > raw.planVersion) throw new Error("Wrong execution identity");
    enumeration(e.kind, ACTIONS); enumeration(e.status, ["reserved", "running", "success", "failed", "interrupted"]);
    if (Object.hasOwn(e, "executionCapability")) {
      enumeration(e.executionCapability, ["run-commands"]);
      if (e.role !== "leader" || !["check", "visualCheck"].includes(e.kind)) throw new Error("Invalid execution capability for this action or position");
    }
    hash(e.revision); if (e.resultRevision !== null) hash(e.resultRevision);
    if (!revisions.has(e.revision) || e.resultRevision !== null && !revisions.has(e.resultRevision)) throw new Error("Unknown execution coverage");
    enumeration(e.processEnd, ["unknown", "confirmed", "failed"]); bool(e.verified); unique(e.evidence, path); unique(e.findings, id);
    enumeration(e.route, ["normal", "minimal", "postFinal"]); enumeration(e.change, ["none", "minimal", "logic"]); unique(e.batch, id);
    if (e.verified && (e.status !== "success" || e.processEnd !== "confirmed" || !e.evidence.length || e.resultRevision === null)) throw new Error("Invalid verified execution");
  });
  if (new Set(raw.executions.map((e: any) => e.id)).size !== raw.executions.length) throw new Error("Duplicate execution");
  const executions = new Map<string, Execution>(raw.executions.map((e: Execution) => [e.id, e]));
  const reference = (entry: any, kind: string) => {
    const run = executions.get(entry.executionId);
    if (!run || run.kind !== kind || !run.verified || run.status !== "success" || run.processEnd !== "confirmed" || run.resultRevision !== entry.revision) throw new Error("Invalid execution evidence reference");
  };
  // A plan revision may rename or remove checks: history keeps the old ones. Only evidence from a run of the CURRENT plan must name a current check.
  array(raw.checks, (c) => { evidence(c, ["name"]); id(c.name); reference(c, "check"); if (executions.get(c.executionId)!.planVersion === raw.planVersion && !raw.plan.checks.includes(c.name)) throw new Error("Unknown check"); });
  array(raw.checkpoints, (c) => { evidence(c); reference(c, "checkpoint"); });
  array(raw.findings, (f) => {
    object(f, ["id", "executionId", "text", "real", "minimal"]); id(f.id); text(f.text); bool(f.real); bool(f.minimal);
    if (!["review", "final"].includes(executions.get(f.executionId)?.kind ?? "")) throw new Error("Unknown finding execution");
  });
  if (new Set(raw.findings.map((f: any) => f.id)).size !== raw.findings.length) throw new Error("Duplicate finding");
  array(raw.reviews, (r) => {
    evidence(r, ["final", "findings", "resolved", "baseFinal", "unchanged"]); bool(r.final); unique(r.findings, id); unique(r.resolved, id); unique(r.unchanged, path);
    if (r.baseFinal !== null) id(r.baseFinal);
    reference(r, r.final ? "final" : "review");
    for (const f of [...r.findings, ...r.resolved]) if (!raw.findings.some((finding: Finding) => finding.id === f)) throw new Error("Unknown review finding");
    if (r.findings.some((f: string) => !raw.findings.some((finding: Finding) => finding.id === f && finding.executionId === r.executionId))) throw new Error("Wrong finding provenance");
  });
  for (const review of raw.reviews) if (review.baseFinal !== null && !raw.reviews.some((r: Review) => r.final && r.executionId === review.baseFinal)) throw new Error("Unknown base final reference");
  if (!raw.triage || typeof raw.triage !== "object" || Array.isArray(raw.triage)) throw new Error("Invalid triage");
  for (const [key, d] of Object.entries(raw.triage)) {
    if (!raw.findings.some((f: Finding) => f.id === key && f.real)) throw new Error("Unknown real finding");
    object(d, ["outcome", "reason"]); enumeration(d.outcome, ["FIX", "PASS"]); text(d.reason);
  }
  array(raw.requests, (r) => {
    object(r, ["id", "digest", "result"]); id(r.id); hash(r.digest); object(r.result, ["recordRevision", "executionId"]); integer(r.result.recordRevision);
    if (r.result.recordRevision > raw.recordRevision || (r.result.executionId !== null && !executions.has(r.result.executionId))) throw new Error("Invalid saved request result");
  }, 2000);
  if (new Set(raw.requests.map((r: any) => r.id)).size !== raw.requests.length) throw new Error("Duplicate request");
  return structuredClone(raw) as Task;
}
