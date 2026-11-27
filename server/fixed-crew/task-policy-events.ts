import { GATE_CATALOG, catalogHash, type GateId } from "../workflow-gates/catalog.ts";
import { gateOn, validatePolicy, type GatePolicy } from "../workflow-gates/policy.ts";
import { confirmOff, validateOffChoice, type OffConfirmation, type OffChoice, createGateStore } from "../workflow-gates/store.ts";
import { object, id, integer, array, bool } from "./task-values.ts";
import type { Task, Approval, Execution } from "./task-types.ts";
import type { Actor } from "./task-transitions.ts";

export type PolicyChangeEvent = { type: "policyChange"; policy: GatePolicy; confirmations: Partial<Record<GateId, OffConfirmation>> };
export type PolicyChange = { who: "owner"; ownerSessionId: string; oldRevision: number; newRevision: number;
  changes: { gate: GateId; before: boolean; after: boolean }[]; time: string; offChoices: OffChoice[] };
export type PolicyPublication = { baseRevision: number; gate: GateId; enabled: boolean; event: PolicyChangeEvent; ownerSessionId: string; time: string };

export function policyRevision(task: Task): number { return task.policySnapshot?.revision ?? 1; }
export function approvalCurrent(task: Task, approval: Approval | null): boolean {
  return !!approval && (approval.policyRevision ?? 1) === policyRevision(task);
}
export function assertPolicyAdmission(task: Task, execution?: Execution): void {
  if (task.policyMismatch || task.policyPublication) throw new Error("Gate policy mismatch. Retry the policy change before continuing.");
  if (execution && (execution.policyRevision ?? 1) !== policyRevision(task)) throw new Error("This reservation was issued under a stale gate policy.");
}
export function assertPolicyIdle(task: Task): void {
  if (task.stage === "complete") throw new Error("Finished tasks keep their gate policy snapshot.");
  if (task.executions.some((run) => ["reserved", "running"].includes(run.status))) throw new Error("Wait for the running work before changing gates.");
}
function time(value: unknown): void {
  if (typeof value !== "string" || value.length > 64 || !Number.isFinite(Date.parse(value))) throw new Error("Invalid policy change time");
}
// The exact catalog persisted before B2. Live changes still require the current catalog.
const prePassAuditHash = "d9bf73fc6c9509033dd2617543c682cb3f77771784f1e3664f5fb0a2da0fa6d0";
function previousPublication(policy: GatePolicy): boolean {
  return policy.catalogHash === prePassAuditHash && !Object.hasOwn(policy.gates, "pass-audit");
}
function validateEvent(event: PolicyChangeEvent, allowPrevious = false): void {
  object(event, ["type", "policy", "confirmations"]);
  if (event.type !== "policyChange") throw new Error("Invalid policy change event");
  validatePolicy(event.policy);
  if (event.policy.catalogHash !== catalogHash() && (!allowPrevious || !previousPublication(event.policy))) throw new Error("Gate catalog changed. Read the current policy before changing gates.");
  if (!event.confirmations || typeof event.confirmations !== "object" || Array.isArray(event.confirmations)) throw new Error("Invalid OFF confirmations");
  for (const [gate, confirmation] of Object.entries(event.confirmations)) confirmOff(gate as GateId, confirmation);
}
export function applyPolicyChange(task: Task, event: PolicyChangeEvent, actor: Actor, at = new Date().toISOString()): Task {
  if (actor.role !== "owner") throw new Error("Only the owner can change task gates.");
  id(actor.sessionId); time(at); assertPolicyIdle(task); validateEvent(event);
  if (event.policy.revision <= policyRevision(task)) throw new Error("Stale policy change revision");
  const historicalAudit = !Object.hasOwn(task.policySnapshot?.gates ?? {}, "pass-audit");
  const changes = GATE_CATALOG.flatMap(({ id: gate }) => {
    if (gate === "pass-audit" && historicalAudit) return [];
    const before = gateOn(task.policySnapshot, gate), after = gateOn(event.policy, gate);
    return before === after ? [] : [{ gate, before, after }];
  });
  for (const { gate, after } of changes) if (!after) confirmOff(gate, event.confirmations[gate]);
  const next = structuredClone(task);
  const offChoices = changes.filter(({ after }) => !after).map(({ gate }) => ({ gate, scope: "tab" as const, tabId: task.tabId, at,
    ...(event.confirmations[gate]?.ownerNote ? { ownerNote: event.confirmations[gate]!.ownerNote } : {}) }));
  next.policyHistory ??= [];
  next.policyHistory.push({ who: "owner", ownerSessionId: actor.sessionId, oldRevision: policyRevision(task), newRevision: event.policy.revision, changes, time: at, offChoices });
  next.policySnapshot = structuredClone(event.policy);
  if (historicalAudit) delete next.policySnapshot.gates["pass-audit"];
  if (task.ownerScopeApproval) next.scopeWasApproved = true;
  next.ownerScopeApproval = null; next.ownerRoughApproval = null;
  return next;
}
export function validatePolicyHistory(task: Task): void {
  if (task.policyHistory !== undefined) {
    let previous: number | undefined;
    array(task.policyHistory, (entry: PolicyChange) => {
      object(entry, ["who", "ownerSessionId", "oldRevision", "newRevision", "changes", "time", "offChoices"]);
      if (entry.who !== "owner") throw new Error("Invalid policy change actor");
      id(entry.ownerSessionId); integer(entry.oldRevision); integer(entry.newRevision); time(entry.time);
      if (entry.oldRevision >= entry.newRevision || previous !== undefined && previous !== entry.oldRevision || entry.newRevision > policyRevision(task)) throw new Error("Invalid policy history revision");
      previous = entry.newRevision;
      array(entry.changes, (change) => {
        object(change, ["gate", "before", "after"]); gateOn(undefined, change.gate); bool(change.before); bool(change.after);
        if (change.before === change.after) throw new Error("Unchanged gate in policy history");
      });
      if (new Set(entry.changes.map(({ gate }) => gate)).size !== entry.changes.length) throw new Error("Duplicate policy change gate");
      array(entry.offChoices, (choice) => {
        validateOffChoice(choice);
        if (choice.scope !== "tab" || choice.tabId !== task.tabId || choice.at !== entry.time) throw new Error("Invalid task OFF choice");
      });
      const off = entry.changes.filter(({ after }) => !after).map(({ gate }) => gate).sort();
      if (JSON.stringify(off) !== JSON.stringify(entry.offChoices.map(({ gate }) => gate).sort())) throw new Error("Missing task OFF choice");
    }, 10000);
    if (previous !== undefined && previous !== policyRevision(task)) throw new Error("Policy history does not match snapshot");
  }
  if (task.policyMismatch !== undefined) {
    object(task.policyMismatch, ["expectedRevision", "actualRevision"]);
    integer(task.policyMismatch.expectedRevision); integer(task.policyMismatch.actualRevision);
    if (!task.policyPublication || task.policyMismatch.actualRevision !== policyRevision(task)
      || task.policyMismatch.expectedRevision !== task.policyPublication.event.policy.revision) throw new Error("Invalid policy mismatch hold");
  }
  if (task.policyPublication !== undefined) {
    const pending = task.policyPublication;
    object(pending, ["baseRevision", "gate", "enabled", "event", "ownerSessionId", "time"]);
    integer(pending.baseRevision); gateOn(undefined, pending.gate); bool(pending.enabled); id(pending.ownerSessionId); time(pending.time); validateEvent(pending.event, true);
    if (!task.policyMismatch || pending.event.policy.revision !== pending.baseRevision + 1 || pending.event.policy.gates[pending.gate] !== pending.enabled) throw new Error("Invalid pending policy publication");
  }
}

// Task first: persist intent and a hold before settings can change. Settings
// then publish, followed by the task snapshot. Any failure retains the hold.
export function publishTabPolicy(task: Task, gates: ReturnType<typeof createGateStore>, gate: GateId, enabled: boolean,
  confirmation: OffConfirmation | undefined, actor: Actor, save: (task: Task) => Task): Task {
  assertPolicyAdmission(task); assertPolicyIdle(task);
  const source = gates.read(task.tabId);
  if (!source.available) throw new Error(source.reason);
  gateOn(undefined, gate); bool(enabled);
  if (!enabled) confirmOff(gate, confirmation);
  // Global defaults belong to new tasks. An active task retains every other
  // gate from its admitted snapshot when the owner changes this tab control.
  const policy = { ...source.policy, revision: source.policy.revision + 1, gates: { ...(task.policySnapshot?.gates ?? {}), [gate]: enabled } };
  const event: PolicyChangeEvent = { type: "policyChange", policy, confirmations: confirmation ? { [gate]: confirmation } : {} };
  applyPolicyChange(task, event, actor);
  const held = structuredClone(task);
  held.policyMismatch = { expectedRevision: policy.revision, actualRevision: policyRevision(task) };
  held.policyPublication = { baseRevision: source.policy.revision, gate, enabled, event, ownerSessionId: actor.sessionId, time: new Date().toISOString() };
  held.recordRevision++;
  return retryTabPolicy(save(held), gates, save);
}
export function retryTabPolicy(task: Task, gates: ReturnType<typeof createGateStore>, save: (task: Task) => Task): Task {
  if (!task.policyPublication) { assertPolicyAdmission(task); return structuredClone(task); }
  assertPolicyIdle(task); validatePolicyHistory(task);
  const pending = task.policyPublication;
  let current = gates.read(task.tabId);
  if (!current.available) throw new Error(current.reason);
  if (current.policy.revision === pending.baseRevision) current = gates.setTabOverride(task.tabId, pending.gate, pending.enabled, pending.event.confirmations[pending.gate], pending.baseRevision);
  if (current.policy.revision < pending.event.policy.revision || current.policy.catalogHash !== pending.event.policy.catalogHash && !previousPublication(pending.event.policy)
    || current.settings!.tabs[task.tabId]?.[pending.gate] !== pending.enabled) throw new Error("Gate policy changed during publication. The task remains held.");
  // Unrelated settings writes can advance the shared revision while held.
  // Reconcile the recorded choice at that revision without importing defaults.
  const event = { ...pending.event, policy: { ...pending.event.policy, revision: current.policy.revision, catalogHash: current.policy.catalogHash } };
  const next = applyPolicyChange(task, event, { role: "owner", sessionId: pending.ownerSessionId }, pending.time);
  delete next.policyMismatch; delete next.policyPublication;
  next.recordRevision++;
  return save(next);
}
