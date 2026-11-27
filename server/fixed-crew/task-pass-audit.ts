import { openFixFindings } from "./task-gates.ts";
import { createHash } from "node:crypto";
import { gateOn, requireGate } from "../workflow-gates/policy.ts";
import { object, id, text, hash, unique } from "./task-values.ts";
import type { Task } from "./task-types.ts";

export type PassItem = { findingId: string; finding: string; reason: string };
export type PassAudit = { digest: string; list: PassItem[]; decisions: { findingId: string; decision: "keep" | "fix" }[];
  actor: { role: "owner"; sessionId: string }; time: string; history?: PassAudit[] };
export const PASS_AUDIT_REFUSAL = "The owner has not reviewed the passed findings yet";
const listDigest = (list: PassItem[]) => createHash("sha256").update(JSON.stringify(list)).digest("hex");
export function ownerSelectedFix(task: Task, findingId: string): boolean {
  const receipts = task.passAudit ? [task.passAudit, ...(task.passAudit.history ?? [])] : [];
  return receipts.some((receipt) => receipt.decisions.some((item) => item.findingId === findingId && item.decision === "fix"));
}
export function passItems(task: Task): PassItem[] {
  const open = new Set(openFixFindings(task).map((finding) => finding.id));
  return task.findings.filter((finding) => finding.real && task.triage[finding.id]?.outcome === "PASS"
    && (!ownerSelectedFix(task, finding.id) || open.has(finding.id)))
    .map((finding) => ({ findingId: finding.id, finding: finding.text, reason: task.triage[finding.id].reason }))
    .sort((a, b) => a.findingId.localeCompare(b.findingId));
}
export function passAuditState(task: Task) {
  const list = passItems(task), digest = listDigest(list);
  // Absence is an upgrade boundary: never add a new requirement to historical tasks.
  const supported = !!task.policySnapshot && Object.hasOwn(task.policySnapshot.gates, "pass-audit");
  const enabled = supported && gateOn(task.policySnapshot, "pass-audit");
  const receipt = task.passAudit;
  const kept = receipt?.list.filter((item) => receipt.decisions.some((decision) => decision.findingId === item.findingId && decision.decision === "keep"));
  const current = receipt?.digest === digest || kept !== undefined && listDigest(kept) === digest;
  return { list, digest, enabled, supported, required: enabled && list.length > 0 && !current,
    state: !supported ? "historical" : !enabled ? "skipped" : !list.length ? "empty" : current ? "answered" : "pending",
    receipt: task.passAudit ?? null };
}
export function assertPassAudit(task: Task, operation: string): void {
  const state = passAuditState(task);
  if (!state.supported || !state.list.length) return;
  if (!state.enabled) {
    requireGate(task, "pass-audit", "PASS audit skipped because the gate was OFF", operation);
    return;
  }
  if (state.required) throw new Error(PASS_AUDIT_REFUSAL);
}
export function recordPassAudit(task: Task, digest: string, fixIds: string[], actor: { role: string; sessionId: string }): void {
  if (actor.role !== "owner") throw new Error("Only the owner page may answer the PASS audit");
  id(actor.sessionId); hash(digest); unique(fixIds, id);
  const state = passAuditState(task);
  if (!state.enabled || !state.list.length) throw new Error("No PASS audit is required");
  if (digest !== state.digest) throw new Error("Stale PASS audit receipt");
  if (fixIds.some((findingId) => !state.list.some((item) => item.findingId === findingId))) throw new Error("Unknown passed finding selected");
  if (state.list.some((item) => ownerSelectedFix(task, item.findingId) && !fixIds.includes(item.findingId))) throw new Error("An owner-selected fix must be resolved by a fresh review");
  const history = [...(task.passAudit?.history ?? [])];
  if (task.passAudit) { const { history: _, ...receipt } = task.passAudit; history.push(receipt); }
  task.passAudit = { digest, list: state.list, decisions: state.list.map(({ findingId }) => ({ findingId, decision: fixIds.includes(findingId) ? "fix" : "keep" })),
    actor: { role: "owner", sessionId: actor.sessionId }, time: new Date().toISOString(), ...(history.length ? { history } : {}) };
}
export function validatePassAudit(raw: unknown): PassAudit {
  object(raw, ["digest", "list", "decisions", "actor", "time", ...(Object.hasOwn(raw as object, "history") ? ["history"] : [])]); hash(raw.digest);
  if (raw.history !== undefined) {
    if (!Array.isArray(raw.history) || raw.history.length > 1000) throw new Error("Invalid PASS audit history");
    for (const receipt of raw.history) {
      if (!receipt || Object.hasOwn(receipt, "history")) throw new Error("Nested PASS audit history is invalid");
      validatePassAudit(receipt);
    }
  }
  if (!Array.isArray(raw.list) || raw.list.length > 10000 || !Array.isArray(raw.decisions) || raw.decisions.length !== raw.list.length) throw new Error("Invalid PASS audit list");
  const ids: string[] = [];
  for (const item of raw.list) { object(item, ["findingId", "finding", "reason"]); id(item.findingId); text(item.finding); text(item.reason); ids.push(item.findingId); }
  unique(ids, id);
  if (listDigest(raw.list) !== raw.digest) throw new Error("Invalid PASS audit digest");
  for (const [index, item] of raw.decisions.entries()) {
    object(item, ["findingId", "decision"]);
    if (item.findingId !== ids[index] || !["keep", "fix"].includes(item.decision)) throw new Error("Invalid PASS audit decision");
  }
  object(raw.actor, ["role", "sessionId"]); id(raw.actor.sessionId);
  if (raw.actor.role !== "owner" || typeof raw.time !== "string" || raw.time.length > 64 || !Number.isFinite(Date.parse(raw.time))) throw new Error("Invalid PASS audit owner or time");
  return structuredClone(raw) as PassAudit;
}
export function finishPassAudit(task: Task) {
  const state = passAuditState(task);
  if (!state.supported) return undefined;
  return { state: state.state, receipt: task.passAudit ?? null,
    skips: task.gateSkips?.filter((skip) => skip.gateId === "pass-audit") ?? [] };
}
