import { exactKeys } from "../fixed-crew/preferences.ts";
import { id, integer, text } from "../fixed-crew/task-types.ts";
import { selectedTabId } from "./state.ts";
import { ownerRecoverExecution } from "./task-execution-recovery.ts";
import { broadcast, stateMessage, sendError } from "./broadcast.ts";
import type { MessageHandler } from "./messages/types.ts";

const actions = { recheckTaskExecution: "recheck", stopTaskExecution: "stop", reconcileTaskExecution: "reconcile",
  abandonTaskExecution: "abandon", releaseUnknownTaskExecution: "release-unknown" } as const;
export function taskRecoveryMessages(): Array<[string, MessageHandler]> {
  return Object.entries(actions).map(([type, action]) => [type, (ws, message) => {
    exactKeys(message, ["type", "requestId", "tabId", "runId", "taskId", "planVersion", "expected", "reason", ...(action === "release-unknown" ? ["confirm"] : [])]);
    id(message.requestId); id(message.tabId); id(message.runId); text(message.reason);
    if (message.taskId !== null) id(message.taskId);
    if (!Number.isSafeInteger(message.planVersion) || message.planVersion < (message.taskId === null ? 0 : 1)) throw new Error("Invalid recovery plan version.");
    if (message.expected !== null) {
      exactKeys(message.expected, ["taskId", "planVersion", "recordRevision"]);
      id(message.expected.taskId); integer(message.expected.planVersion); integer(message.expected.recordRevision);
    }
    // The authenticated owner WebSocket is established in index.ts. No actor comes from the page.
    if (message.tabId !== selectedTabId) throw new Error("Select this tab before recovering its run.");
    if (action === "release-unknown" && message.confirm !== "release may leave a process running and editing files") throw new Error("Explicit unknown-state release confirmation is required.");
    void ownerRecoverExecution(message, action, message.reason).then((result) => {
      ws.send(JSON.stringify({ type: "taskRecoveryResult", requestId: message.requestId, tabId: message.tabId, runId: message.runId, result }));
      broadcast(stateMessage());
    }).catch((error) => { sendError(ws, (error as Error).message, { action: type, requestId: message.requestId, tabId: message.tabId }); broadcast(stateMessage()); });
  }]);
}
