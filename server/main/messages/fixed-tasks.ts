import { planningPending } from "../../fixed-crew/task-presentation.ts";
import { readJournalSnapshot } from "../../fixed-crew/task-execution.ts";
import { fixedGitOperations } from "../fixed-task-actions.ts";
import { shippingOffer, taskShippingOffer, validateShippingSelection } from "../../fixed-crew/task-shipping.ts";
import { discardStateOf } from "../../fixed-crew/task-discard.ts";
import { openFixFindings } from "../../fixed-crew/task-gates.ts";
import { exactKeys } from "../../fixed-crew/preferences.ts";
import { ACTIONS, enumeration, id, integer, type ActionKind } from "../../fixed-crew/task-types.ts";
import { dataRoot, fixedTasks, selectedTabId } from "../state.ts";
import { listTaskArchives, readTaskArchive } from "../../fixed-crew/task-archive-files.ts";
import { broadcast, stateMessage } from "../broadcast.ts";
import { ownerTaskActor, requestSession, requestTaskActor, assertRequestLeaderIdle, deliverTaskRequest } from "../fixed-tasks.ts";
import { tabLocation } from "../tabs.ts";
import type { MessageHandler } from "./types.ts";
import { admitJournalExecution } from "../../fixed-crew/task-journal-archive.ts";
import { fixedArchiveRuntimeBlocked } from "../fixed-task-launch.ts";
import { notifyOwnerApproval } from "../task-continuation.ts";

export function fixedTaskMessages(): Array<[string, MessageHandler]> {
  return ["listFixedTaskArchives", "getFixedTaskArchive", "getFixedTask", "approveFixedPlan", "approveFixedRough", "requestFixedTaskAction"].map((type) => [type, (ws, message) => {
    if (type === "listFixedTaskArchives" || type === "getFixedTaskArchive") {
      exactKeys(message, ["type", "requestId", "tabId", ...(type === "listFixedTaskArchives" ? ["cursor", "limit"] : ["taskId"])]);
      id(message.requestId); id(message.tabId);
      const tab = tabLocation(message.tabId)?.tab;
      if (!tab?.fixedCrew || tab.fixedCrew.version !== 1) throw new Error("A current fixed crew tab is required");
      if (type === "listFixedTaskArchives") ws.send(JSON.stringify({ type: "fixedTaskArchives", requestId: message.requestId, tabId: message.tabId,
        ...listTaskArchives(dataRoot, message.tabId, "task", message.cursor, message.limit) }));
      else {
        const archive = readTaskArchive(dataRoot, message.tabId, message.taskId);
        ws.send(JSON.stringify({ type: "fixedTaskArchive", requestId: message.requestId, tabId: message.tabId, taskId: message.taskId,
          ...archive }));
      }
      return;
    }
    const read = type === "getFixedTask";
    exactKeys(message, ["type", "requestId", "tabId", ...(read ? [] : ["taskId", "planVersion", "recordRevision"]),
      ...(type === "approveFixedPlan" && (Object.hasOwn(message, "shipping") || Object.hasOwn(message, "offerDigest")) ? ["shipping", "offerDigest"] : []),
      ...(type === "approveFixedRough" ? ["roughRevision"] : []), ...(type === "requestFixedTaskAction" ? ["action"] : [])]);
    id(message.requestId); id(message.tabId);
    const tab = tabLocation(message.tabId)?.tab;
    if (!tab?.fixedCrew || tab.fixedCrew.version !== 1) throw new Error("A current fixed crew tab is required");
    const readFolder = tab.folder;
    if (read) return taskShippingOffer(message.tabId, readFolder, fixedGitOperations).then((offer) => {
      if (tabLocation(message.tabId)?.tab !== tab || tab.folder !== readFolder) throw new Error("The project changed during shipping discovery.");
      const task = fixedTasks.get(message.tabId);
      ws.send(JSON.stringify({ type: "fixedTask", requestId: message.requestId, tabId: message.tabId, shippingOffer: offer,
        task: task ? { ...task, openFixIds: openFixFindings(task).map((finding) => finding.id), ...discardStateOf(dataRoot, task, readJournalSnapshot(dataRoot, message.tabId)) } : null }));
    });
    if (message.tabId !== selectedTabId) throw new Error("Select this tab before changing its task");
    id(message.taskId); integer(message.planVersion); integer(message.recordRevision);
    const expected = { requestId: message.requestId, tabId: message.tabId, taskId: message.taskId, planVersion: message.planVersion, recordRevision: message.recordRevision };
    const apply = (offer?: Awaited<ReturnType<typeof shippingOffer>>) => {
      let result;
      const before = fixedTasks.get(message.tabId);
      if (type === "approveFixedPlan" && before && planningPending(before, readJournalSnapshot(dataRoot, message.tabId))) throw new Error("A newer plan is being written. Approve the new plan when it is ready.");
      let approvalNotice: string | undefined;
      let replay = false;
      if (type === "requestFixedTaskAction") {
        enumeration(message.action, ACTIONS);
        replay = !!fixedTasks.get(message.tabId)?.requests.some((r) => r.id === message.requestId);
        if (!replay) assertRequestLeaderIdle(message.tabId);
        if (!replay) {
          const task = fixedTasks.get(message.tabId);
          if (!task || task.id !== message.taskId || task.planVersion !== message.planVersion || task.recordRevision !== message.recordRevision) throw new Error("Stale task identity or revision.");
          admitJournalExecution(dataRoot, message.tabId, task, (runId) => fixedArchiveRuntimeBlocked(message.tabId, runId));
        }
        // This records intent only. No action is executed or automatically retried.
        result = fixedTasks.apply(expected, { type: "action", action: { kind: message.action as ActionKind, route: "normal", change: "none" }, sessionId: requestSession(message.requestId), batch: message.action === "fix" ? openFixFindings(fixedTasks.get(message.tabId)!).map((finding) => finding.id) : [] }, requestTaskActor());
      } else result = fixedTasks.apply(expected, type === "approveFixedPlan" ? { type: "approvePlan", ...(offer ? { shipping: message.shipping, offerDigest: message.offerDigest, shippingOffer: offer } : {}) } : { type: "approveRough", roughRevision: message.roughRevision }, ownerTaskActor());
      if (type !== "requestFixedTaskAction") {
        const task = fixedTasks.get(message.tabId)!;
        const kind = type === "approveFixedPlan" ? "plan" : "rough";
        const field = kind === "plan" ? "ownerScopeApproval" : "ownerRoughApproval";
        approvalNotice = JSON.stringify(before?.[field]) === JSON.stringify(task[field])
          ? "Approval already saved. If the Leader is idle, write to the Leader to continue."
          : notifyOwnerApproval(message.tabId, kind, task.id, kind === "plan" ? task.planDigest : task.roughRevision!);
      }
      ws.send(JSON.stringify({ type: "fixedTaskResult", requestId: message.requestId, tabId: message.tabId, taskId: message.taskId, ...result, approvalNotice, executionAvailable: true }));
      broadcast(stateMessage());
      if (type === "requestFixedTaskAction" && !replay && result.executionId) void deliverTaskRequest(message.tabId, message.requestId, message.taskId, message.planVersion, result.executionId);
    };
    if (type === "approveFixedPlan" && (Object.hasOwn(message, "shipping") || Object.hasOwn(message, "offerDigest"))) {
      validateShippingSelection(message.shipping);
      if (typeof message.offerDigest !== "string" || !/^[a-f0-9]{64}$/.test(message.offerDigest)) throw new Error("A shipping offer digest is required.");
      const store = fixedTasks, folder = tab.folder;
      return taskShippingOffer(message.tabId, folder, fixedGitOperations).then((offer) => {
        if (fixedTasks !== store || tabLocation(message.tabId)?.tab !== tab || tab.folder !== folder || selectedTabId !== message.tabId) throw new Error("The project changed during shipping approval.");
        return apply(offer);
      });
    }
    return apply();
  }]);
}
