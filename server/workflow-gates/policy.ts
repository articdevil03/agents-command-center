import { GATE_CATALOG, catalogHash, type GateId } from "./catalog.ts";
import { object, integer, id, text, hash } from "../fixed-crew/task-values.ts";
import { validateAssignment } from "../fixed-crew/assignment.ts";
import type { Assignment } from "../fixed-crew/roster.ts";
import type { Task } from "../fixed-crew/task-types.ts";

export type GatePolicy = { revision: number; gates: Partial<Record<GateId, boolean>>; catalogHash?: string };
export type OwnerRunRelease = { taskId: string; executionId: string; policyRevision: number; ownerSessionId: string; reason: string; time: string };
export type AssignmentFallback = { assignment?: Assignment; taskId: string; role: string; policyRevision: number; ownerSessionId: string; reason: string; time: string };
export type GateHooks = { ownerReleases?: readonly OwnerRunRelease[]; assignmentFallback?: AssignmentFallback; leaderWorkRecord?: Task; currentExecutionId?: string };
export type GateSkip = { gateId: GateId; what: string; operation: string; taskId: string; taskRevision: number; revision: string; policyRevision: number; time: string;
  authorization?: OwnerRunRelease[] | AssignmentFallback };
export function defaultPolicy(): GatePolicy {
  return { revision: 1, catalogHash: catalogHash(), gates: Object.fromEntries(GATE_CATALOG.map(({ id }) => [id, true])) };
}
export function validatePolicy(raw: unknown): GatePolicy {
  object(raw, ["revision", "gates", ...(Object.hasOwn(raw as object, "catalogHash") ? ["catalogHash"] : [])]); integer(raw.revision);
  if (Object.hasOwn(raw, "catalogHash")) hash(raw.catalogHash);
  if (!raw.gates || typeof raw.gates !== "object" || Array.isArray(raw.gates)) throw new Error("Invalid gate policy");
  for (const [key, value] of Object.entries(raw.gates)) {
    if (!GATE_CATALOG.some((gate) => gate.id === key) || typeof value !== "boolean") throw new Error("Unknown gate id or non-boolean gate");
  }
  return structuredClone(raw) as GatePolicy;
}
// Gates enforced from the tab's CURRENT settings at every decision (the Leader guard reads them live). Every other gate is enforced from the
// task's saved policySnapshot once a task exists. What is shown and told must read each gate from the source its enforcement reads.
export const LIVE_GATES: readonly GateId[] = ["crew-only"];
export function enforcedPolicy(snapshot: GatePolicy | undefined, live: GatePolicy): GatePolicy {
  if (!snapshot) return live;
  const gates = { ...snapshot.gates };
  for (const gate of LIVE_GATES) gates[gate] = live.gates[gate];
  return { ...snapshot, gates };
}
export function gateOn(policy: GatePolicy | undefined, gate: GateId): boolean {
  if (!GATE_CATALOG.some(({ id }) => id === gate)) throw new Error("Unknown gate id");
  return policy === undefined ? true : validatePolicy(policy).gates[gate] !== false;
}
function timestamp(value: unknown): void {
  if (typeof value !== "string" || value.length > 64 || !Number.isFinite(Date.parse(value))) throw new Error("Invalid policy event time");
}
function validateAuthorization(raw: any, release: boolean): void {
  object(raw, ["taskId", release ? "executionId" : "role", "policyRevision", "ownerSessionId", "reason", "time", ...(!release && Object.hasOwn(raw, "assignment") ? ["assignment"] : [])]);
  if (!release && raw.assignment !== undefined) validateAssignment(raw.assignment);
  id(raw.taskId); id(raw[release ? "executionId" : "role"]); integer(raw.policyRevision); id(raw.ownerSessionId); text(raw.reason); timestamp(raw.time);
}
export function validateSkips(raw: unknown, task: Pick<Task, "id" | "recordRevision">, policy?: GatePolicy): GateSkip[] {
  if (!Array.isArray(raw) || raw.length > 10000) throw new Error("Invalid gate skips");
  for (const skip of raw) {
    object(skip, ["gateId", "what", "operation", "taskId", "taskRevision", "revision", "policyRevision", "time", ...(Object.hasOwn(skip, "authorization") ? ["authorization"] : [])]);
    gateOn(undefined, skip.gateId); text(skip.what); text(skip.operation); hash(skip.revision); integer(skip.taskRevision); integer(skip.policyRevision); timestamp(skip.time);
    if (skip.taskId !== task.id || skip.taskRevision > task.recordRevision || !policy || skip.policyRevision > policy.revision) throw new Error("Invalid skip identity or revision");
    if (skip.authorization !== undefined) {
      const releases = Array.isArray(skip.authorization);
      if (releases && !skip.authorization.length) throw new Error("Empty owner release");
      for (const record of releases ? skip.authorization : [skip.authorization]) {
        validateAuthorization(record, releases);
        if (record.taskId !== task.id || record.policyRevision !== skip.policyRevision) throw new Error("Policy authorization mismatch");
      }
    }
    if (["interrupted-work-hold", "settled-executions"].includes(skip.gateId) && !Array.isArray(skip.authorization)) throw new Error("Owner run release required");
    if (skip.gateId === "assigned-position" && (!skip.authorization || Array.isArray(skip.authorization))) throw new Error("Explicit assignment fallback required");
  }
  return structuredClone(raw);
}
// Called only when a real requirement is missing. It records permission, never evidence.
export function gateAllows(task: Task, gate: GateId, what: string, operation: string, hooks: GateHooks = {}): boolean {
  if (gateOn(task.policySnapshot, gate)) return false;
  let authorization: GateSkip["authorization"];
  if (gate === "interrupted-work-hold" || gate === "settled-executions") {
    const unknown = task.executions.filter((run) => run.id !== hooks.currentExecutionId && (run.processEnd !== "confirmed" || ["reserved", "running", "interrupted"].includes(run.status)));
    if (!unknown.length || unknown.some((run) => run.status === "running" || run.status === "reserved" || run.processEnd !== "unknown")) return false;
    authorization = unknown.map((run) => (hooks.ownerReleases ?? task.gateSkips?.flatMap((skip) => Array.isArray(skip.authorization) ? skip.authorization : []) ?? []).find((release) => release.taskId === task.id && release.executionId === run.id && release.policyRevision === task.policySnapshot!.revision)!).filter(Boolean);
    if (authorization.length !== unknown.length) return false;
    for (const release of authorization) validateAuthorization(release, true);
  }
  if (gate === "assigned-position") {
    const fallback = hooks.assignmentFallback;
    if (!fallback || fallback.taskId !== task.id || fallback.policyRevision !== task.policySnapshot!.revision) return false;
    validateAuthorization(fallback, false); authorization = fallback;
  }
  const skip: GateSkip = { gateId: gate, what, operation, taskId: task.id, taskRevision: task.recordRevision,
    revision: task.revision.digest, policyRevision: task.policySnapshot!.revision, time: new Date().toISOString(), ...(authorization ? { authorization: structuredClone(authorization) } : {}) };
  task.gateSkips ??= [];
  if (!task.gateSkips.some((old) => old.gateId === gate && old.what === what && old.operation === operation
    && (old.taskRevision === skip.taskRevision || task.stage === "complete")
    && old.policyRevision === skip.policyRevision && old.revision === skip.revision)) task.gateSkips.push(skip);
  return true;
}
export function requireGate(task: Task, gate: GateId, what: string, operation: string, hooks: GateHooks = {}): void {
  if (!gateAllows(task, gate, what, operation, hooks)) throw new Error(what);
}
export const finishedWithGatesOff = (task: Task): boolean => task.stage === "complete" && !!task.gateSkips?.length;

// A released run remains unknown. This permits task archival, never retirement of its journal tracking.
export function releasedUnknownExecution(task: Task, run: Task["executions"][number]): boolean {
  return !gateOn(task.policySnapshot, "settled-executions") && run.status === "interrupted" && run.processEnd === "unknown"
    && !!task.gateSkips?.some((skip) => ["interrupted-work-hold", "settled-executions"].includes(skip.gateId)
      && skip.taskId === task.id && skip.policyRevision === task.policySnapshot?.revision && Array.isArray(skip.authorization)
      && skip.authorization.some((release) => release.taskId === task.id && release.executionId === run.id && release.policyRevision === task.policySnapshot?.revision));
}
