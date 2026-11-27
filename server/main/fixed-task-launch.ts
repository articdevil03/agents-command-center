import { assertModelEligible } from "../fixed-crew/model-eligibility.ts";
import { fixedCatalogue } from "./fixed-crew.ts";
import { createWorkRulesStore } from "../work-rules/store.ts";
import { broadcast, stateMessage } from "./broadcast.ts";
import { buildCommand } from "../runner/command.ts";
import { safelyQueueRunScratchCleanup } from "../fixed-crew/task-scratch-cleanup.ts";
import type { ShippingOffer } from "../fixed-crew/task-shipping.ts";
import { scratchInstructions, type TaskScratch } from "../fixed-crew/task-scratch.ts";
import { processReleaseAllowed } from "../workflow-gates/runtime.ts";
import { readTaskArchive } from "../fixed-crew/task-archive-files.ts";
import { gateOn } from "../workflow-gates/policy.ts";
import { digest } from "../fixed-crew/task-revision.ts";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { readOwnerRelease } from "../leader-common/process-receipts.ts";
import { runIdentity } from "../fixed-crew/task-process-recovery.ts";
import { createGateStore } from "../workflow-gates/store.ts";
import { fixedRunBindings } from "./state.ts";
import { plannerReportAwaitsDecision } from "../fixed-crew/task-presentation.ts";
import { assertCliAvailable } from "../settings/cli-availability.ts";
import { randomUUID } from "node:crypto";
import { requireAssignment, assignmentCompany, independenceNotice } from "../fixed-crew/assignment.ts";
import { fixedCrewOf, isFixedTab } from "../fixed-crew/runtime.ts";
import { FIXED_CREW, type FixedSlot } from "../fixed-crew/roster.ts";
import { assertTaskGate, openFixFindings, selectedRole, type TaskAction } from "../fixed-crew/task-gates.ts";
import { executionJournal, readJournalSnapshot, saveJournal, type Journal, assertExecutionEnded, assertRetiredExecution, recordTreeEnd, type FixedExecution } from "../fixed-crew/task-execution.ts";
import { admitJournalExecution } from "../fixed-crew/task-journal-archive.ts";
import { isRunning, runIdsForSeat } from "../runner.ts";
import { fixedGitOperations } from "./fixed-task-actions.ts";
import { composeCrewRolePrompt } from "../fixed-crew/role-prompts.ts";
import { memoryForWorkerLaunch } from "./memory-context.ts";
import { reportInstructions } from "../fixed-crew/task-reports.ts";
import type { Actor, Event } from "../fixed-crew/task-transitions.ts";
import type { Task } from "../fixed-crew/task-types.ts";
import { settingsService, dataRoot, fixedTasks, leaderInstances, leaders, runRecords, workspaces, runContexts, savingTabs, pendingApprovals } from "./state.ts";
import { tabLocation } from "./tabs.ts";
import { assertTaskRecoveryReady, assertWorkspaceRecoveryReady } from "../fixed-crew/recovery.ts";

export type FixedLeaderActor = { tabId: string; instance: object; sessionId: string };
export const isCurrentFixedLeader = (actor: FixedLeaderActor): boolean => leaderInstances.get(actor.tabId) === actor.instance
  && !!leaders.get(actor.tabId) && !leaders.get(actor.tabId)!.isDead();
export type FixedLaunchContext = { actor: FixedLeaderActor; executionId: string; assignmentDigest: string; shippingOffer?: ShippingOffer; scratch?: TaskScratch };
const contexts = new WeakSet<object>();
type RuntimeBlocker = { cause: "running" | "context" | "git" | "saving" | "approval"; id?: string; role?: string; transient: boolean };
export type FixedArchiveRuntimeReason = { message: string; transient: boolean };
function* fixedArchiveRuntimeBlockers(tabId: string, runId?: string): Generator<RuntimeBlocker> {
  const contextIds = new Set<string>();
  for (const context of runContexts.values()) {
    if (context.tabId !== tabId || runId && context.run.runId !== runId) continue;
    contextIds.add(context.run.runId);
    if (isRunning(context.run.runId)) yield { cause: "running", id: context.run.runId, role: context.slot, transient: false };
    else yield { cause: "context", id: context.run.runId, role: context.slot, transient: true };
  }
  const ids = runId ? [runId] : new Set([
    ...FIXED_CREW.flatMap(({ slot }) => runIdsForSeat(`${tabId}.${slot}`)),
    ...[...runRecords].filter(([, run]) => run.tabId === tabId).map(([id]) => id),
  ]);
  for (const id of ids) if (!contextIds.has(id) && isRunning(id)) yield { cause: "running", id, transient: false };
  for (const id of runId ? [runId] : fixedGitOperations.ids(`${tabId}.leader`)) {
    const op = fixedGitOperations.get(id);
    if (op) yield { cause: "git", id, transient: op.treesEnded };
  }
  if (savingTabs.has(tabId)) yield { cause: "saving", transient: false };
  if ([...pendingApprovals.values()].some(entry => entry.tabId === tabId)) yield { cause: "approval", transient: false };
}
export function fixedArchiveRuntimeBlocked(tabId: string, runId?: string): boolean {
  return !fixedArchiveRuntimeBlockers(tabId, runId).next().done;
}
export function fixedArchiveRuntimeReasons(tabId: string, runId?: string): FixedArchiveRuntimeReason[] {
  const runs = fixedTasks.get(tabId)?.executions ?? [];
  const reasons = new Map<string, FixedArchiveRuntimeReason>();
  for (const blocker of fixedArchiveRuntimeBlockers(tabId, runId)) {
    const run = runs.find(run => run.id === blocker.id);
    const label = `${run?.role ?? blocker.role ?? "worker"} ${run?.kind ?? "run"}`;
    let message: string;
    switch (blocker.cause) {
      case "running": message = `a worker run is still running (${label}). Wait for the worker to end, then try Finish again.`; break;
      case "context": message = `a worker run is still being released (${label}).`; break;
      case "git": message = !blocker.transient ? "a Git process end is not confirmed. Confirm the process has ended before retrying Finish."
        : run?.kind ? `the ${run.kind} is still being recorded.` : "a Git operation is still being recorded."; break;
      case "saving": message = "the project is saving. Wait for the save to finish, then try Finish again."; break;
      case "approval": message = "an approval card is still open. Resolve the approval card, then try Finish again."; break;
    }
    reasons.set(message, { message, transient: blocker.transient });
  }
  return [...reasons.values()];
}
export async function waitForFixedArchiveRuntime(tabId: string): Promise<FixedArchiveRuntimeReason[]> {
  const started = Date.now(), deadline = started + 15_000;
  for (;;) {
    const reasons = fixedArchiveRuntimeReasons(tabId);
    if (!reasons.length || reasons.some(reason => !reason.transient)) return reasons;
    if (Date.now() >= deadline) {
      console.error(`Finish wait expired: tab=${tabId}; waited=${Date.now() - started}ms; ${reasons.map(reason => reason.message).join(" ")}`);
      return reasons;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(250, deadline - Date.now())));
  }
}
export function applyTaskEvent(tabId: string, task: Task, event: Event, actor: Actor) {
  assertTaskRecoveryReady();
  return fixedTasks.apply({ tabId, taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision, requestId: randomUUID() }, event, actor);
}
export function requireFixedAssignment(tabId: string, slot: FixedSlot) {
  const tab = tabLocation(tabId)?.tab;
  if (!tab) throw new Error("This tab no longer exists.");
  const fixed = fixedCrewOf(tab);
  try {
    const assignment = requireAssignment(fixed.preferences[slot]);
    assertModelEligible(assignment.cli, assignment.model, slot, fixedCatalogue(false));
    assertCliAvailable(assignment.cli, settingsService.state);
    return assignment;
  } catch (error) {
    if (fixed.preferences[slot]?.assignment === null) throw new Error(`${FIXED_CREW.find((s) => s.slot === slot)?.role ?? slot} has no model. Choose one in Settings before continuing.`);
    throw error;
  }
}
export function processReleasePolicy(tabId: string, taskId: string | null) {
  const gates = createGateStore(dataRoot).read(tabId);
  if (!gates.available) throw new Error(gates.reason);
  const current = taskId ? fixedTasks.get(tabId) : null;
  const task = taskId ? current?.id === taskId ? current : readTaskArchive(dataRoot, tabId, taskId).task : null;
  return { task, policy: task?.policySnapshot ?? gates.policy };
}
function firstPlannerFallback(tabId: string, role: FixedSlot) {
  const gates = createGateStore(dataRoot).read(tabId);
  if (!gates.available) throw new Error(gates.reason);
  const tab = tabLocation(tabId)?.tab;
  return tab && !fixedCrewOf(tab).preferences[role].assignment && !gateOn(gates.policy, "assigned-position")
    ? requireFixedAssignment(tabId, "leader") : undefined;
}
export function hasCurrentProcessRelease(tabId: string, run: FixedExecution): boolean {
  const release = readOwnerRelease(join(dataRoot, "logs"), runIdentity(run));
  if (!release || run.status !== "interrupted" || run.processEnded) return false;
  const { task, policy } = processReleasePolicy(tabId, run.taskId);
  return release.policyRevision === policy.revision && processReleaseAllowed(policy, task);
}
export function assertHeavySlotFree(): void {
  const tabIds = new Set(workspaces.projects.flatMap((p) => p.tabs).filter(isFixedTab).map((tab) => tab.id));
  try { for (const name of readdirSync(join(dataRoot, "executions"))) if (/^[A-Za-z0-9_-]+\.json$/.test(name)) tabIds.add(name.slice(0, -5)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  for (const tabId of tabIds) {
    const journal = executionJournal(dataRoot, tabId);
    const released = (run: FixedExecution) => hasCurrentProcessRelease(tabId, run);
    for (const execution of journal.executions) if (!released(execution)) assertExecutionEnded(execution);
    if (journal.activeExecutionId && !journal.executions.some((run) => run.id === journal.activeExecutionId && released(run))) throw new Error("A fixed crew execution is already reserved.");
  }
}
function reviewerSelection(task: Task, role: FixedSlot, tabId: string) {
  const writers = task.executions.filter((e) => FIXED_CREW.find((s) => s.slot === e.role)?.canWrite)
    .map((e) => executionJournal(dataRoot, tabId).executions.find((run) => run.id === e.id)?.assignment ?? task.seats[e.role]).filter((s) => s !== undefined);
  const preferred = requireFixedAssignment(tabId, role);
  const different = (candidate: typeof preferred) => writers.length > 0 && assignmentCompany(candidate) !== null
    && writers.every((writer) => assignmentCompany(writer) !== null && assignmentCompany(writer) !== assignmentCompany(candidate));
  const selected = different(preferred) ? role : FIXED_CREW.filter((s) => s.reviews).find((s) => {
    const seat = fixedCrewOf(tabLocation(tabId)!.tab).preferences[s.slot].assignment;
    return seat && task.seats[s.slot] && JSON.stringify(seat) === JSON.stringify(task.seats[s.slot]) && different(seat);
  })?.slot ?? role;
  const assignment = requireFixedAssignment(tabId, selected);
  return { selectedSlot: selected, assignment, selectionReason: different(assignment) ? "Selected an assigned different-company reviewer for the actual writers."
    : independenceNotice(writers.at(-1) ?? null, assignment).message + " A fresh execution is required and will be used." };
}
export function selectFixedExecution(actor: FixedLeaderActor, kind: TaskAction | "planning" | "triage", slot?: FixedSlot, reservedExecutionId?: string) {
  assertTaskRecoveryReady();
  if (!isCurrentFixedLeader(actor)) throw new Error("Only the current leader may launch this action.");
  createWorkRulesStore(dataRoot).requireSnapshot(actor.tabId);
  const task = fixedTasks.get(actor.tabId);
  const action = typeof kind === "object" ? kind : null;
  const reserved = reservedExecutionId ? task?.executions.find((e) => e.id === reservedExecutionId && e.status === "reserved" && e.planVersion === task.planVersion) : undefined;
  if (reservedExecutionId && (!reserved || !action || reserved.kind !== action.kind || reserved.route !== action.route || reserved.change !== action.change)) throw new Error("The requested reservation does not match this action.");
  const role = action ? task ? selectedRole(task, action) : "helper" : "planner";
  if (slot && slot !== role && !(action?.kind === "assist" && !FIXED_CREW.find((s) => s.slot === slot)?.canWrite && slot !== "leader")) throw new Error("This position does not own the approved action.");
  const requested = slot ?? role;
  const hooks = task ? fixedTasks.hooks(task, requested) : {};
  const fallback = hooks.assignmentFallback?.assignment ?? (!task ? firstPlannerFallback(actor.tabId, requested) : undefined);
  const assignment = fallback ?? requireFixedAssignment(actor.tabId, requested);
  assertCliAvailable(assignment.cli, settingsService.state);
  assertModelEligible(assignment.cli, assignment.model, requested, fixedCatalogue(false));
  if (action) assertTaskGate(task, action, reserved, hooks);
  if (kind === "triage" && !task) throw new Error("No task needs triage.");
  if (task && action && !fallback && JSON.stringify(task.seats[requested]) !== JSON.stringify(assignment)) throw new Error("The assignment changed. Ask the Planner for a new approved plan.");
  const selection = !fallback && task && action && ["review", "final"].includes(action.kind) ? reviewerSelection(task, requested, actor.tabId)
    : { selectedSlot: requested, assignment, selectionReason: fallback ? "Assigned position OFF: using the Leader assignment in a fresh worker session." : "Selected the assigned position without a fallback." };
  return { task, action, reserved, requested, selection };
}
function assertNoJournalExecution(tabId: string, executionId?: string, journal: Journal = readJournalSnapshot(dataRoot, tabId)): void {
  if (executionId && journal.executions.some((entry) => entry.id === executionId)) {
    throw new Error("This reservation already has a journal execution and must be reconciled, never relaunched under that ID.");
  }
}
export function reserveFixedExecution(actor: FixedLeaderActor, kind: TaskAction | "planning" | "triage", slot?: FixedSlot, reservedExecutionId?: string, approvedSelection?: string): { execution: FixedExecution; context: FixedLaunchContext } {
  assertNoJournalExecution(actor.tabId, reservedExecutionId);
  assertHeavySlotFree();
  const { task, action, reserved, requested, selection } = selectFixedExecution(actor, kind, slot, reservedExecutionId);
  if (approvedSelection !== undefined && JSON.stringify(selection) !== approvedSelection) throw new Error("The selected position changed while approving.");
  admitJournalExecution(dataRoot, actor.tabId, task, (runId) => fixedArchiveRuntimeBlocked(actor.tabId, runId));
  const policy = createGateStore(dataRoot).read(actor.tabId);
  if (!policy.available) throw new Error(policy.reason);
  let executionId = reserved?.id ?? randomUUID();
  if (action && task && !reserved) {
    const result = applyTaskEvent(actor.tabId, task, { type: "action", action, sessionId: executionId,
      batch: action.kind === "fix" ? openFixFindings(task).map((f) => f.id) : [] }, fixedTasks.actor("leader", actor.sessionId));
    executionId = result.executionId!;
  }
  const liveRules = task ? task.rulesSnapshot : createWorkRulesStore(dataRoot).requireSnapshot(actor.tabId);
  const execution: FixedExecution = { ...(kind === "planning" || !task ? { rulesSnapshot: liveRules } : {}), id: executionId, tabId: actor.tabId, taskId: task?.id ?? null, planVersion: task?.planVersion ?? 0,
    role: requested, ...selection, kind: action?.kind ?? kind as "planning" | "triage", status: "reserved", processEnded: false, consumed: false, logPath: null };
  fixedRunBindings.set(execution.id, { root: dataRoot, tabId: actor.tabId, instance: actor.instance,
    policyRevision: task?.policySnapshot?.revision ?? policy.policy.revision, policyGates: digest(policy.policy.gates) });
  const next = executionJournal(dataRoot, actor.tabId);
  assertNoJournalExecution(actor.tabId, execution.id, next);
  next.activeExecutionId = execution.id;
  next.executions.push(execution);
  saveJournal(dataRoot, actor.tabId, next);
  const context = { actor, executionId, assignmentDigest: JSON.stringify(fixedCrewOf(tabLocation(actor.tabId)!.tab).preferences[execution.selectedSlot]) };
  contexts.add(context);
  return { execution, context };
}
// Reuse runner validation before discovery or allocation can spawn Git.
export function validateFixedLaunch(execution: FixedExecution, folder: string): void {
  const seat = FIXED_CREW.find((seat) => seat.slot === execution.role)!;
  assertModelEligible(execution.assignment.cli, execution.assignment.model, execution.role, fixedCatalogue(false));
  if (execution.assignment.cli.startsWith("acp:")) return;
  buildCommand({ runId: execution.id, seatKey: `${execution.tabId}.${execution.role}`, slotId: execution.role,
    name: seat.role, ...execution.assignment, folder, canWrite: seat.canWrite === true, startedAt: Date.now() }, "brief");
}
export function fixedExecution(tabId: string, runId: string): FixedExecution {
  const execution = executionJournal(dataRoot, tabId).executions.find((e) => e.id === runId);
  if (!execution) throw new Error("Unknown server-bound fixed execution.");
  return execution;
}
export function assertFixedTaskLaunch(tabId: string, slot: string, context?: FixedLaunchContext): void {
  assertWorkspaceRecoveryReady("worker-launch");
  const tab = tabLocation(tabId)?.tab;
  if (!tab || !isFixedTab(tab)) return;
  fixedCrewOf(tab);
  if (!context || !contexts.has(context) || context.actor.tabId !== tabId || !isCurrentFixedLeader(context.actor)) throw new Error("Fixed actions must be requested through the current leader.");
  const execution = fixedExecution(tabId, context.executionId);
  if (execution.role !== slot || execution.status !== "reserved" || executionJournal(dataRoot, tabId).activeExecutionId !== execution.id) throw new Error("Invalid or stale fixed reservation.");
  if (JSON.stringify(fixedCrewOf(tab).preferences[execution.selectedSlot]) !== context.assignmentDigest) throw new Error("The assignment changed while approving. Request this action again.");
  createWorkRulesStore(dataRoot).requireSnapshot(tabId);
  const taskForAssignment = fixedTasks.get(tabId);
  const assignment = taskForAssignment ? fixedTasks.hooks(taskForAssignment, execution.selectedSlot).assignmentFallback?.assignment : firstPlannerFallback(tabId, execution.selectedSlot);
  if (assignment ? JSON.stringify(assignment) !== JSON.stringify(execution.assignment) : !requireFixedAssignment(tabId, execution.selectedSlot)) throw new Error("The fallback assignment changed.");
  assertModelEligible(execution.assignment.cli, execution.assignment.model, execution.role, fixedCatalogue(false));
  const task = fixedTasks.get(tabId);
  if (execution.taskId !== (task?.id ?? null) || execution.planVersion !== (task?.planVersion ?? 0)) throw new Error("The task changed while approving.");
  if (task && !["planning", "triage"].includes(execution.kind)) {
    applyTaskEvent(tabId, task, { type: "start", executionId: execution.id }, fixedTasks.actor("leader", context.actor.sessionId));
  }
  const next = executionJournal(dataRoot, tabId);
  next.executions.find((e) => e.id === execution.id)!.status = "running";
  saveJournal(dataRoot, tabId, next);
  contexts.delete(context);
}
export function fixedWorkerPrompt(tabId: string, runId: string, brief: string, offer?: ShippingOffer, scratch?: TaskScratch): string {
  createWorkRulesStore(dataRoot).requireSnapshot(tabId);
  const execution = fixedExecution(tabId, runId);
  const fixed = fixedCrewOf(tabLocation(tabId)!.tab);
  if (execution.kind === "planning") brief += `\n\nServer Git facts: ${JSON.stringify(offer ?? { unavailable: "No server offer supplied. Never infer shipping permission." })}`;
  if (scratch) brief += `\n\n${scratchInstructions(scratch, !!FIXED_CREW.find((seat) => seat.slot === execution.role)?.canWrite || ["check", "visualCheck"].includes(execution.kind))}`;
  // The notes are loaded NOW, as the prompt is built: a launch never carries an older revision than the owner's (a change made while the launch waited for Allow is in it).
  const memory = memoryForWorkerLaunch(tabId);
  return composeCrewRolePrompt(execution.role, fixed.roleExtras[execution.role] ?? "", `${brief}\n\n${reportInstructions(execution, fixedTasks.get(tabId))}`, !execution.taskId ? execution.rulesSnapshot : fixedTasks.get(tabId)?.rulesSnapshot, false, undefined, memory.text);
}
export function fixedRunLog(tabId: string, runId: string, logPath: string): void {
  const next = executionJournal(dataRoot, tabId);
  const execution = next.executions.find((e) => e.id === runId);
  if (!execution) { assertRetiredExecution(dataRoot, tabId, runId); return; }
  execution.logPath = logPath;
  saveJournal(dataRoot, tabId, next);
}
export function fixedRunStatus(tabId: string, runId: string, status: "done" | "failed" | "stopped"): void {
  const next = executionJournal(dataRoot, tabId);
  const execution = next.executions.find((e) => e.id === runId);
  if (!execution) { assertRetiredExecution(dataRoot, tabId, runId); return; }
  if (execution.consumed) return;
  execution.status = execution.processEnded ? status === "done" ? "done" : "failed" : "interrupted";
  saveJournal(dataRoot, tabId, next);
  // An ended Planner run holds the old plan card until the Leader accepts or refuses its report.
  if (execution.kind === "planning" && execution.status === "done") plannerReportAwaitsDecision(tabId, runId, Date.now(), () => broadcast(stateMessage()));
  if (status !== "done") {
    const task = fixedTasks.get(tabId), run = task?.executions.find((e) => e.id === runId);
    if (task && run?.status === "running") applyTaskEvent(tabId, task, { type: "result", executionId: runId, taskId: task.id, planVersion: task.planVersion,
      role: run.role, success: false, processEnd: execution.processEnded ? "confirmed" : "unknown", evidence: [] }, fixedTasks.actor(run.role, run.sessionId));
  }
}
export function fixedTreeEnd(tabId: string, runId: string, confirmed: boolean): void { recordTreeEnd(dataRoot, tabId, runId, confirmed); }
export function rejectFixedLaunch(tabId: string, runId: string): void {
  if (isRunning(runId)) {
    console.error("Cannot reject a fixed launch whose worker is still running:", runId);
    return;
  }
  safelyQueueRunScratchCleanup(dataRoot, tabId, runId, true, "failed launch", broadcast);
  fixedTreeEnd(tabId, runId, true);
  fixedRunStatus(tabId, runId, "failed");
  const task = fixedTasks.get(tabId), execution = task?.executions.find((e) => e.id === runId);
  if (task && execution?.status === "running") applyTaskEvent(tabId, task, { type: "result", executionId: runId, taskId: task.id, planVersion: task.planVersion,
    role: execution.role, success: false, processEnd: "confirmed", evidence: [] }, fixedTasks.actor(execution.role, execution.sessionId));
}
