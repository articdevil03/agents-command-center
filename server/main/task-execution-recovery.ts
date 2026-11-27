import { safelyQueueRunScratchCleanup } from "../fixed-crew/task-scratch-cleanup.ts";
import { createTaskProcessRecovery, runIdentity } from "../fixed-crew/task-process-recovery.ts";
import { readEndReceipt } from "../leader-common/process-receipts.ts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fixedCrewOf, isFixedTab } from "../fixed-crew/runtime.ts";
import { executionJournal, saveJournal, readJournalSnapshot, type Journal } from "../fixed-crew/task-execution.ts";
import { authenticTaskRequest, cancelledTaskOnly, taskOnlyResultProvenance } from "../fixed-crew/task-request-proof.ts";
import { id, text, type Task } from "../fixed-crew/task-types.ts";
import { DISCARDED_MESSAGE } from "../fixed-crew/task-store.ts";
import { isRunning } from "../runner.ts";
import { broadcast, stateMessage } from "./broadcast.ts";
import { fixedGitOperations } from "./fixed-task-actions.ts";
import { applyTaskEvent, fixedArchiveRuntimeBlocked, isCurrentFixedLeader, type FixedLeaderActor } from "./fixed-task-launch.ts";
import { readTaskArchive, readExecutionArchive, optionalArchiveBytes, readArchiveBytes } from "../fixed-crew/task-archive-files.ts";
import { tabLocation } from "./tabs.ts";
import { dataRoot, fixedTasks, leaders, runRecords, launchSafety } from "./state.ts";
import { assertTaskRecoveryReady, assertWorkspaceRecoveryReady } from "../fixed-crew/recovery.ts";
import { createGateStore } from "../workflow-gates/store.ts";
import { processReleaseAllowed } from "../workflow-gates/runtime.ts";
import { hasCurrentProcessRelease, processReleasePolicy } from "./fixed-task-launch.ts";
import { transitionTask } from "../fixed-crew/task-transitions.ts";
import { settlePlannerReport } from "../fixed-crew/task-presentation.ts";

export type Expected = { taskId: string; planVersion: number; recordRevision: number } | null;
function consumedWorkerMayReconcile(execution: Journal["executions"][number], task: Task | null): boolean {
  const run = task?.executions.find((entry) => entry.id === execution.id);
  return execution.consumed && execution.status === "done" && execution.processEnded
    && execution.taskId === task?.id && execution.planVersion === task?.planVersion
    && !!run && run.taskId === task.id && run.planVersion === task.planVersion
    && run.kind === execution.kind && run.role === execution.role
    && run.status === "success" && run.processEnd === "confirmed" && !run.verified
    && !["checkpoint", "commit", "push", "publish"].includes(run.kind);
}
export function currentTask(actor: FixedLeaderActor, expected: Expected): Task | null {
  assertTaskRecoveryReady();
  if (!isCurrentFixedLeader(actor)) throw new Error("The leader instance is no longer current.");
  const task = fixedTasks.get(actor.tabId);
  if (expected !== null && !task && fixedTasks.wasDiscarded(actor.tabId, expected.taskId)) throw new Error(DISCARDED_MESSAGE);
  if (expected === null ? task !== null : !task || expected.taskId !== task.id || expected.planVersion !== task.planVersion || expected.recordRevision !== task.recordRevision) throw new Error("Stale task identity or version. Read the current task first.");
  return task;
}
function cancelUnlaunchedTask(actor: FixedLeaderActor, task: Task, runId: string, reason: string, journal: Journal) {
  // Journal-backed executions always use the existing process-ended route.
  if (journal.executions.some((entry) => entry.id === runId)) return null;
  const store = fixedTasks, root = dataRoot, tab = tabLocation(actor.tabId)?.tab, folder = tab?.folder;
  const leader = leaders.get(actor.tabId), run = task.executions.find((entry) => entry.id === runId)!;
  if (!tab || !isFixedTab(tab) || !folder || run.taskId !== task.id || run.planVersion !== task.planVersion) throw new Error("The task-only reservation identity changed.");
  fixedCrewOf(tab);
  const fixedSnapshot = JSON.stringify(tab.fixedCrew);
  if (!authenticTaskRequest(task, run)) throw new Error("No authentic original action receipt for this reservation.");
  if (taskOnlyResultProvenance(task, run)) throw new Error("Positive result provenance cannot be abandoned as never launched.");
  const settled = cancelledTaskOnly(run);
  if (!settled && (!["reserved", "interrupted"].includes(run.status) || run.processEnd !== "unknown")) throw new Error("Not an unconsumed task-only reservation.");
  const diskJournal = readJournalSnapshot(root, actor.tabId);
  const diskTask = JSON.parse(readArchiveBytes(join(root, "tasks", `${actor.tabId}.json`)).toString("utf8"));
  if (JSON.stringify(diskTask) !== JSON.stringify(task)) throw new Error("The task source changed before cancellation.");
  if (JSON.stringify(diskJournal) !== JSON.stringify(journal)) throw new Error("Current journal disk facts differ from the retained journal.");
  if (journal.activeExecutionId && journal.activeExecutionId !== runId) throw new Error("Another execution owns the active reservation.");
  let archiveAbsent = false;
  try { readExecutionArchive(root, actor.tabId, runId); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") archiveAbsent = true; else throw error; }
  if (!archiveAbsent) throw new Error("An archived admission cannot be cancelled as never launched.");
  if (taskOnlyRuntimeBlocked(actor.tabId, runId, root)) throw new Error("Runtime or persisted launch facts contradict no admission.");
  // No await: bind the captured authority/location and exact task again at publication.
  if (fixedTasks !== store || dataRoot !== root || tabLocation(actor.tabId)?.tab !== tab || tab.folder !== folder
    || !isFixedTab(tab) || JSON.stringify(tab.fixedCrew) !== fixedSnapshot || leaders.get(actor.tabId) !== leader || !isCurrentFixedLeader(actor)
    || JSON.stringify(store.get(actor.tabId)) !== JSON.stringify(task)) throw new Error("Captured task-only authority or location changed.");
  if (!settled) store.cancelUnlaunched({ tabId: actor.tabId, taskId: task.id, planVersion: task.planVersion,
    recordRevision: task.recordRevision, requestId: randomUUID() }, runId, run.sessionId, reason, store.actor("leader", actor.sessionId));
  broadcast(stateMessage());
  return { runId, reconciled: true, task: store.get(actor.tabId) };
}
export function taskOnlyRuntimeBlocked(tabId: string, runId: string, root: string, checkRecord = true): boolean {
  const bytes = optionalArchiveBytes(join(root, "config", "launch-safety.json"));
  const saved = bytes ? JSON.parse(bytes.toString("utf8")) : { live: [], uncertain: [] };
  for (const key of ["live", "uncertain"]) if (saved[key] !== undefined && !Array.isArray(saved[key])) throw new Error("Unreadable persisted launch facts.");
  return fixedArchiveRuntimeBlocked(tabId, runId) || checkRecord && runRecords.has(runId)
    || [...launchSafety.live, ...launchSafety.uncertain, ...(saved.live ?? []), ...(saved.uncertain ?? [])]
      .some((entry) => !entry || entry.runId === runId || entry.seatId?.startsWith(`${tabId}.`) && !entry.runId);
}
export function reconcileTaskExecution(actor: FixedLeaderActor, expected: Expected, runId: string, reason: string) {
  assertWorkspaceRecoveryReady("task-reconciliation");
  id(runId); text(reason);
  const task = currentTask(actor, expected);
  const tab = tabLocation(actor.tabId)?.tab;
  if (!tab || !isFixedTab(tab)) throw new Error("A current fixed crew tab is required.");
  fixedCrewOf(tab);
  // All checks and both publications are synchronous on the current store/root/tab.
  const journal = executionJournal(dataRoot, actor.tabId);
  const execution = journal.executions.find((e) => e.id === runId);
  if (task?.executions.some((entry) => entry.id === runId)) {
    const cancelled = cancelUnlaunchedTask(actor, task, runId, reason, journal);
    if (cancelled) return cancelled;
  }
  const unusedPlanner = execution?.role === "planner" && ["planning", "triage"].includes(execution.kind)
    && (execution.taskId === null && execution.planVersion === 0 && execution.kind === "planning"
      || task && execution.taskId === task.id && Number.isSafeInteger(execution.planVersion)
        && execution.planVersion >= 1 && execution.planVersion <= task.planVersion);
  if (!execution || execution.tabId !== actor.tabId || !unusedPlanner && (execution.taskId !== (task?.id ?? null)
    || execution.planVersion !== (task?.planVersion ?? 0))) throw new Error("The journal execution does not match the current task identity.");
  if (journal.activeExecutionId && journal.activeExecutionId !== runId) throw new Error("Another execution owns the active reservation.");
  const run = task?.executions.find((e) => e.id === runId);
  const journalOnly = ["planning", "triage"].includes(execution.kind);
  if (journalOnly && execution.role !== "planner") throw new Error("Only Planner reports may have journal-only provenance.");
  if (journalOnly ? !!run : !run || run.taskId !== task?.id || run.planVersion !== task?.planVersion || run.kind !== execution.kind || run.role !== execution.role) {
    throw new Error("The task execution does not match the journal execution.");
  }
  if (!task && execution.kind !== "planning") throw new Error("Only planning may precede the first task.");
  const operation = fixedGitOperations.get(runId);
  if (operation && (operation.tabId !== actor.tabId || !operation.terminal || !operation.treesEnded || operation.cancelChild || operation.cleanup.size !== 0)) {
    throw new Error("Git operation still has an unsettled process tree or cleanup.");
  }
  if (isRunning(runId)) throw new Error("The runner still holds this execution as running.");
  if (execution.processEnded !== true) throw new Error("The app has not confirmed this whole process tree ended.");
  const refusedStart = !!task && !!run && run.status === "reserved" && run.processEnd === "unknown"
    && execution.status === "failed" && execution.processEnded && !execution.consumed && execution.logPath === null
    && authenticTaskRequest(task, run) && !taskOnlyResultProvenance(task, run)
    && !taskOnlyRuntimeBlocked(actor.tabId, runId, dataRoot)
    && JSON.stringify(readJournalSnapshot(dataRoot, actor.tabId)) === JSON.stringify(journal)
    && JSON.stringify(JSON.parse(readArchiveBytes(join(dataRoot, "tasks", `${actor.tabId}.json`)).toString("utf8"))) === JSON.stringify(task);
  const acceptedPlanner = journalOnly && (execution.consumed || !!task?.coordinatorSessions.includes(runId));
  // Successful process exit is not accepted evidence. Abandon a report that
  // cannot be ingested while its task action still awaits a result.
  const unacceptedWorker = !journalOnly && execution.status === "done" && (run?.status === "running" || run?.status === "success" && run.processEnd === "confirmed")
    && !["checkpoint", "commit", "push", "publish"].includes(execution.kind);
  const consumedUnverifiedWorker = consumedWorkerMayReconcile(execution, task);
  if (acceptedPlanner || !journalOnly && execution.consumed || run?.verified || !(refusedStart || unacceptedWorker || unusedPlanner && ["done", "failed"].includes(execution.status) || execution.status === "interrupted" || run?.status === "interrupted" || operation && !operation.finalized && operation.terminal)) {
    if (!consumedUnverifiedWorker) throw new Error("No interrupted execution or finalization brake to reconcile.");
  }
  // Publish the exact brake FIRST. A failed task write must keep all tabs held.
  journal.activeExecutionId = runId;
  execution.status = "interrupted";
  if (consumedUnverifiedWorker) execution.consumed = false;
  saveJournal(dataRoot, actor.tabId, journal);
  // A failed journal publication can leave this exact failed task disposition.
  // A fresh retry completes it without re-running the action or re-applying evidence.
  const taskSettled = run?.status === "failed" && run.processEnd === "confirmed" && !run.verified && !run.evidence.length;
  if (task && run && !taskSettled) applyTaskEvent(actor.tabId, task,
    { type: "reconcile", executionId: runId, processEnd: "confirmed", reason }, fixedTasks.actor("leader", actor.sessionId));
  execution.status = "failed"; execution.consumed = true;
  settlePlannerReport(runId); // an abandoned Planner run has no decision window left to announce
  if (journal.activeExecutionId === runId) journal.activeExecutionId = null;
  saveJournal(dataRoot, actor.tabId, journal);
  fixedGitOperations.retireConfirmed(runId);
  safelyQueueRunScratchCleanup(dataRoot, actor.tabId, runId, execution.processEnded === true, "reconciled run", broadcast);
  broadcast(stateMessage());
  return { runId, reconciled: true, task: fixedTasks.get(actor.tabId) };
}

// Owner actions use only server receipts. Page fields never establish tree end.
export function recoveryState(tabId: string) {
  const current = fixedTasks.get(tabId);
  const runs = executionJournal(dataRoot, tabId).executions.filter((run) => !run.consumed || consumedWorkerMayReconcile(run, current))
    .map((run) => ({ run, receiptExists: !!readEndReceipt(join(dataRoot, "logs"), runIdentity(run)) }));
  const task = runs.some(({ receiptExists }) => receiptExists) ? fixedTasks.get(tabId) : null;
  return runs.map(({ run, receiptExists }) => ({
    runId: run.id, tabId, taskId: run.taskId, planVersion: run.planVersion, role: run.role, status: run.status,
    processEnded: run.processEnded, receiptExists,
    ownerReleased: hasCurrentProcessRelease(tabId, run),
    canAbandon: !abandonRefusal(tabId, run, task),
    waitingForLeader: run.processEnded && ["done", "failed"].includes(run.status),
    stuck: run.status === "interrupted" || !run.processEnded && !isRunning(run.id),
  }));
}
function abandonRefusal(tabId: string, run: ReturnType<typeof executionJournal>["executions"][number], task: Task | null): string | null {
  if (isRunning(run.id) || fixedArchiveRuntimeBlocked(tabId, run.id)) return "Stop and recheck this live execution before releasing or reconciling it.";
  if (!readEndReceipt(join(dataRoot, "logs"), runIdentity(run))) return "A matching durable tree-end receipt is required.";
  if (task?.id === run.taskId && task.planVersion !== run.planVersion) return "The recovery plan version changed.";
  if (run.taskId !== null && run.taskId !== task?.id) {
    try { if (readTaskArchive(dataRoot, tabId, run.taskId).task.planVersion !== run.planVersion) return "Archived recovery plan version changed."; }
    catch { return "The archived recovery task cannot be read."; }
  }
  const taskRun = task?.executions.find((entry) => entry.id === run.id);
  if (taskRun && (taskRun.taskId !== run.taskId || taskRun.planVersion !== run.planVersion || taskRun.kind !== run.kind || taskRun.role !== run.role)) return "Task execution provenance does not match recovery.";
  if (taskRun?.verified) return "Accepted evidence cannot be abandoned.";
  if (task && taskRun && !(taskRun.status === "failed" && taskRun.processEnd === "confirmed" && !taskRun.evidence.length)) {
    try { transitionTask(task, { type: "reconcile", executionId: run.id, processEnd: "confirmed", reason: "Owner recovery eligibility" }, fixedTasks.actor("leader", "owner-recovery")); }
    catch (error) { return (error as Error).message; }
  }
  return null;
}
export type RecoveryTarget = { tabId: string; runId: string; taskId: string | null; planVersion: number; expected: Expected };
export async function ownerRecoverExecution(target: RecoveryTarget, action: "recheck" | "stop" | "reconcile" | "abandon" | "release-unknown", reason: string) {
  assertTaskRecoveryReady(); assertWorkspaceRecoveryReady("owner-recovery");
  id(target.tabId); id(target.runId); text(reason);
  const root = dataRoot, store = fixedTasks, tab = tabLocation(target.tabId)?.tab;
  if (!tab || !isFixedTab(tab)) throw new Error("A current fixed crew tab is required.");
  const task = store.get(target.tabId);
  const check = () => {
    if (dataRoot !== root || fixedTasks !== store || tabLocation(target.tabId)?.tab !== tab
      || JSON.stringify(store.get(target.tabId)) !== JSON.stringify(task)) throw new Error("The recovery task or tab changed.");
    const expected = target.expected;
    if (expected === null ? task !== null : !task || expected.taskId !== task.id || expected.planVersion !== task.planVersion || expected.recordRevision !== task.recordRevision) throw new Error("Stale recovery task identity or revision.");
    const run = executionJournal(root, target.tabId).executions.find((entry) => entry.id === target.runId);
    if (!run || run.tabId !== target.tabId || run.taskId !== target.taskId || run.planVersion !== target.planVersion || run.consumed && !consumedWorkerMayReconcile(run, task)) throw new Error("Stale recovery run, task or plan identity.");
    if (task?.id === run.taskId && task.planVersion !== run.planVersion) throw new Error("The recovery plan version changed.");
    if (run.taskId !== null && run.taskId !== task?.id) {
      const archive = readTaskArchive(root, target.tabId, run.taskId);
      if (archive.task.planVersion !== run.planVersion) throw new Error("Archived recovery plan version changed.");
    }
    return run;
  };
  const run = check(), recovery = createTaskProcessRecovery(root);
  if (action === "recheck" || action === "stop") {
    const result = await recovery[action](run);
    check();
    return result;
  }
  if (isRunning(run.id) || fixedArchiveRuntimeBlocked(target.tabId, run.id)) throw new Error("Stop and recheck this live execution before releasing or reconciling it.");
  if (action === "release-unknown") {
    const gates = createGateStore(root).read(target.tabId);
    if (!gates.available) throw new Error(gates.reason);
    const { task: owningTask, policy } = processReleasePolicy(target.tabId, run.taskId);
    if (!processReleaseAllowed(policy, owningTask)) throw new Error("Turn the matching process gates OFF in Settings > Gates before releasing unknown process state.");
    return recovery.releaseUnknown(run, { role: "owner", sessionId: "browser-owner" }, reason, policy.revision);
  }
  const refusal = abandonRefusal(target.tabId, run, task);
  if (refusal) throw new Error(refusal);
  const consumedWorker = consumedWorkerMayReconcile(run, task);
  if (consumedWorker) {
    const journal = executionJournal(root, target.tabId), saved = journal.executions.find((entry) => entry.id === run.id)!;
    if (journal.activeExecutionId && journal.activeExecutionId !== run.id) throw new Error("Another execution owns the active reservation.");
    journal.activeExecutionId = run.id;
    saved.status = "interrupted";
    saved.consumed = false;
    saveJournal(root, target.tabId, journal);
  }
  const taskRun = task?.executions.find((entry) => entry.id === run.id);
  if (task && taskRun) {
    if (taskRun.taskId !== run.taskId || taskRun.planVersion !== run.planVersion || taskRun.kind !== run.kind || taskRun.role !== run.role) throw new Error("Task execution provenance does not match recovery.");
    if (taskRun.verified) throw new Error("Accepted evidence cannot be abandoned.");
    if (!(taskRun.status === "failed" && taskRun.processEnd === "confirmed" && !taskRun.evidence.length)) {
      applyTaskEvent(target.tabId, task, { type: "reconcile", executionId: run.id, processEnd: "confirmed", reason }, store.actor("leader", "owner-recovery"));
    }
  }
  recovery.reconcileConfirmedEnded(run);
  safelyQueueRunScratchCleanup(root, target.tabId, run.id, true, "abandoned or reconciled run", broadcast);
  if (action === "abandon" || consumedWorker) {
    const journal = executionJournal(root, target.tabId);
    journal.executions.find((entry) => entry.id === run.id)!.consumed = true;
    saveJournal(root, target.tabId, journal);
  }
  return { runId: run.id, reconciled: true, abandoned: action === "abandon" };
}
