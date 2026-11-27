import { exactKeys } from "../../fixed-crew/preferences.ts";
import { executionJournal, saveJournal } from "../../fixed-crew/task-execution.ts";
import { settlePlannerReport } from "../../fixed-crew/task-presentation.ts";
import { abandonReports, discardRefusal, journalDiscardRefusal, unacceptedReports } from "../../fixed-crew/task-discard.ts";
import { id, integer } from "../../fixed-crew/task-types.ts";
import { assertTaskRecoveryReady, assertWorkspaceRecoveryReady } from "../../fixed-crew/recovery.ts";
import { dataRoot, fixedTasks, selectedTabId } from "../state.ts";
import { broadcast, stateMessage } from "../broadcast.ts";
import { ownerTaskActor } from "../fixed-tasks.ts";
import { tabLocation } from "../tabs.ts";
import { waitForFixedArchiveRuntime } from "../fixed-task-launch.ts";
import type { MessageHandler } from "./types.ts";

export const DISCARD_REASON = "Plan discarded by the owner";

// The owner ends a plan that was never approved. Owner identity is minted here (never read from the page), the identity checks are the
// same as approving a plan, and the Leader has no tool for it. Nothing is committed or pushed; the task's scratch folder is cleaned by the
// same archive step as Finish.
export function fixedTaskDiscardMessages(): Array<[string, MessageHandler]> {
  return [["discardFixedPlan", async (ws, message) => {
    exactKeys(message, ["type", "requestId", "tabId", "taskId", "planVersion", "recordRevision"]);
    id(message.requestId); id(message.tabId); id(message.taskId); integer(message.planVersion); integer(message.recordRevision);
    const tab = tabLocation(message.tabId)?.tab;
    if (!tab?.fixedCrew || tab.fixedCrew.version !== 1) throw new Error("A current fixed crew tab is required");
    if (message.tabId !== selectedTabId) throw new Error("Select this tab before changing its task");
    assertWorkspaceRecoveryReady("task-completion"); assertTaskRecoveryReady();
    const expected = { tabId: message.tabId, taskId: message.taskId, planVersion: message.planVersion, recordRevision: message.recordRevision };
    const stale = () => { const t = fixedTasks.get(message.tabId); return !t || t.id !== expected.taskId || t.planVersion !== expected.planVersion || t.recordRevision !== expected.recordRevision; };
    if (stale()) throw new Error("Stale task identity or revision.");
    const refusal = discardRefusal(fixedTasks.get(message.tabId)!);
    if (refusal) throw new Error(refusal);
    // A Planner run that is still reserved or running is writing a replacement: wait for it to end first.
    const before = executionJournal(dataRoot, message.tabId);
    if (before.executions.some((run) => ["reserved", "running"].includes(run.status))) throw new Error("A plan is being written. Wait for it to end, then discard.");
    // A run that still holds the active slot but is not running (interrupted after a restart) will not end by itself.
    if (before.activeExecutionId) throw new Error("The Planner run was interrupted. Recover or abandon it first, then discard.");
    const reasons = await waitForFixedArchiveRuntime(message.tabId);
    if (reasons.length) throw new Error(reasons.map((reason) => `Discard was refused: ${reason.message.replace(/Finish/g, "Discard")}`).join(" "));
    if (stale() || selectedTabId !== message.tabId) throw new Error("Stale task identity or revision.");
    // A report the Leader never accepted is discarded with its plan: record it as abandoned (failed, consumed) so the archive step can retire it.
    const journal = executionJournal(dataRoot, message.tabId);
    // Refuse BEFORE changing anything when the archive would fail anyway (the unaccepted reports are counted as discarded).
    const blockedBy = journalDiscardRefusal(dataRoot, fixedTasks.get(message.tabId)!, journal);
    if (blockedBy) throw new Error(blockedBy);
    const unaccepted = unacceptedReports(journal, fixedTasks.get(message.tabId)!);
    abandonReports(unaccepted); // the same record an abandoned run gets (reconcile_task_execution)
    if (unaccepted.length) { saveJournal(dataRoot, message.tabId, journal); for (const run of unaccepted) settlePlannerReport(run.id); }
    fixedTasks.discard(expected, DISCARD_REASON, ownerTaskActor(), executionJournal(dataRoot, message.tabId));
    ws.send(JSON.stringify({ type: "fixedTaskResult", requestId: message.requestId, tabId: message.tabId, taskId: message.taskId, recordRevision: 0,
      approvalNotice: "Plan discarded. Nothing was built, committed or pushed." }));
    broadcast(stateMessage());
  }]];
}
