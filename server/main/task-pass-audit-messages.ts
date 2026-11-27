import { exactKeys } from "../fixed-crew/preferences.ts";
import { id, integer } from "../fixed-crew/task-values.ts";
import { passAuditState } from "../fixed-crew/task-pass-audit.ts";
import { clients, fixedTasks, selectedTabId } from "./state.ts";
import { ownerTaskActor } from "./fixed-tasks.ts";
import { tabLocation } from "./tabs.ts";
import { broadcast, stateMessage } from "./broadcast.ts";
import type { MessageHandler } from "./messages/types.ts";

export function taskPassAuditMessages(): Array<[string, MessageHandler]> {
  return ["getPassAudit", "submitPassAudit"].map((type) => [type, (ws, message) => {
    if (!clients.has(ws)) throw new Error("An authenticated owner page connection is required");
    const read = type === "getPassAudit";
    exactKeys(message, ["type", "requestId", "tabId", ...(read ? [] : ["taskId", "planVersion", "recordRevision", "digest", "fixIds"])]);
    id(message.requestId); id(message.tabId);
    if (!tabLocation(message.tabId)?.tab.fixedCrew) throw new Error("A current fixed crew tab is required");
    if (!read) {
      if (message.tabId !== selectedTabId) throw new Error("Select this tab before answering the PASS audit");
      id(message.taskId); integer(message.planVersion); integer(message.recordRevision);
      fixedTasks.apply({ requestId: message.requestId, tabId: message.tabId, taskId: message.taskId,
        planVersion: message.planVersion, recordRevision: message.recordRevision },
      { type: "passAudit", digest: message.digest, fixIds: message.fixIds }, ownerTaskActor());
      broadcast(stateMessage());
    }
    const task = fixedTasks.get(message.tabId);
    if (!task) throw new Error("No current task");
    ws.send(JSON.stringify({ type: "passAudit", requestId: message.requestId, tabId: message.tabId,
      taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision, ...passAuditState(task) }));
  }]);
}
