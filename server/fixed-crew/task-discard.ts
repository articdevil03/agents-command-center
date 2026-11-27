import { assertTaskComplete } from "./task-completion.ts";
import { completionExecutions } from "./task-journal-archive.ts";
import type { FixedExecution, Journal } from "./task-execution.ts";
import type { Task } from "./task-types.ts";
// A plan the owner discarded before ever approving it: nothing was built, checked, committed or pushed, so there is nothing to certify.
export function discardRefusal(task: Task): string | null {
  if (task.ownerScopeApproval || task.scopeWasApproved || task.ownerRoughApproval || task.roughRevision || task.stage !== "planned" || task.executions.length) {
    return "Only a plan that was never approved can be discarded. Use Finish for a task that already started.";
  }
  return null;
}
// Archiving needs a complete task, except a discarded unapproved plan (checked here, in the same place the archive resumes).
export function assertArchivable(task: Task): void {
  if (!task.planDiscarded) { assertTaskComplete(task); return; }
  const refusal = discardRefusal(task);
  if (refusal) throw new Error(refusal);
}
// The card's Discard control, from the one place both the detail and the compact summary read it (so the two cannot disagree): allowed only when
// the plan is unapproved AND the tab journal will not make the archive fail; otherwise the real reason is shown (discardBlocked).
export function discardStateOf(root: string, task: Task, journal: Journal): { discardable: boolean; discardBlocked: string | null } {
  if (discardRefusal(task) !== null) return { discardable: false, discardBlocked: null };
  const blockedBy = journalDiscardRefusal(root, task, journal);
  return { discardable: blockedBy === null, discardBlocked: blockedBy };
}
// One string for the summary that drives the page's refetching: "ok" (Discard shown), "no" (not discardable, nothing to say) or the blocked reason.
export function discardSummary(root: string, task: Task, journal: Journal): string {
  const state = discardStateOf(root, task, journal);
  return state.discardable ? "ok" : state.discardBlocked ?? "no";
}
// What the Leader says when the owner asks to discard a plan that was never approved (the Leader cannot discard it).
export const LEADER_DISCARD_GUIDANCE = "Only the owner can end a plan that was never approved: press Discard this plan on the plan card.";
// The task status the Leader reads. The page's own `discardState` code ("ok", "no" or a blocked reason) is never shown to the Leader: it gets this plain sentence instead.
export function leaderTaskStatus(summary: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!summary || !("discardState" in summary)) return summary;
  const { discardState, ...status } = summary;
  if (discardState === "ok") return { ...status, ifOwnerAsksToDiscard: LEADER_DISCARD_GUIDANCE };
  return typeof discardState === "string" && discardState !== "no" ? { ...status, discardBlocked: discardState } : status;
}
// A Planner or triage report that ended done and that nobody accepted: this task's own, or an older first-plan run of this tab that no task owns.
// Discarding the plan discards these reports with it (the same failed + consumed record an abandoned run gets).
export function unacceptedReports(journal: Journal, task: Task): FixedExecution[] {
  return journal.executions.filter((run) => ["planning", "triage"].includes(run.kind) && run.status === "done" && run.processEnded && !run.consumed
    && (run.taskId === task.id || run.taskId === null && !task.executions.some((entry) => entry.id === run.id) && !task.coordinatorSessions.includes(run.id)));
}
export function abandonReports(runs: FixedExecution[]): void { for (const run of runs) { run.status = "failed"; run.consumed = true; } }
// The checks the archive will make on the tab journal, run BEFORE anything is changed. null while a Planner run is live (that is the "plan is being
// written" state, handled separately) or when the archive would succeed once the unaccepted reports are discarded.
export function journalDiscardRefusal(root: string, task: Task, journal: Journal): string | null {
  if (journal.executions.some((run) => ["reserved", "running"].includes(run.status))) return null;
  const copy = structuredClone(journal), candidate: Task = { ...structuredClone(task), planDiscarded: true };
  abandonReports(unacceptedReports(copy, candidate));
  try { completionExecutions(root, task.tabId, candidate, copy); return null; }
  catch (error) { return `This plan cannot be discarded yet: ${(error as Error).message} Recover or abandon the interrupted Planner run first, then discard.`; }
}
