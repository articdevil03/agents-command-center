import { randomUUID } from "node:crypto";
import { exactKeys } from "../fixed-crew/preferences.ts";
import { id } from "../fixed-crew/task-types.ts";
import { executionJournal } from "../fixed-crew/task-execution.ts";
import { assertTaskRecoveryReady, assertWorkspaceRecoveryReady } from "../fixed-crew/recovery.ts";
import { dataRoot, fixedTasks, leaders, leaderInstances, selectedTabId, activeLeaderTurns, fixedLeaderSettings } from "./state.ts";
import { fixedLeaderSignature, leaderNeedsVaultReplacement } from "./leader-session.ts";
import { sendLeaderTurn } from "./leader-turn.ts";
import { broadcast, stateMessage, sendError } from "./broadcast.ts";
import { tabLocation } from "./tabs.ts";
import type { MessageHandler } from "./messages/types.ts";

const tokens = new WeakMap<object, string>();
const deliveries = new Map<string, "in-flight" | "delivered">();
function leaderToken(tabId: string): string | null {
  const instance = leaderInstances.get(tabId), leader = leaders.get(tabId);
  if (!instance || !leader || leader.isDead()) return null;
  if (!tokens.has(instance)) tokens.set(instance, randomUUID());
  return tokens.get(instance)!;
}
const deliveryKey = (tabId: string, runId: string, token: string) => JSON.stringify([dataRoot, tabId, runId, token]);
export function continuationState(tabId: string) {
  const token = leaderToken(tabId), task = fixedTasks?.get(tabId);
  return executionJournal(dataRoot, tabId).executions.filter((run) => !run.consumed && run.processEnded && ["done", "failed"].includes(run.status)
    && run.taskId === (task?.id ?? null) && run.planVersion === (task?.planVersion ?? 0)).map((run) => ({
    runId: run.id, tabId, taskId: run.taskId, planVersion: run.planVersion, role: run.role, status: run.status,
    message: "Run finished, waiting for the Leader", leaderInstanceId: token,
    delivery: token ? deliveries.get(deliveryKey(tabId, run.id, token)) ?? "waiting" : "no-leader",
  }));
}
export async function continueLeader(message: { tabId: string; runId: string; taskId: string | null; planVersion: number; leaderInstanceId: string }): Promise<{ ignored: boolean }> {
  assertTaskRecoveryReady(); assertWorkspaceRecoveryReady("continue-leader");
  const item = continuationState(message.tabId).find((entry) => entry.runId === message.runId);
  if (!item || !item.leaderInstanceId || item.taskId !== message.taskId || item.planVersion !== message.planVersion
    || item.leaderInstanceId !== message.leaderInstanceId) throw new Error("Stale continuation run, task, tab or Leader instance.");
  const key = deliveryKey(message.tabId, message.runId, message.leaderInstanceId);
  if (deliveries.has(key)) return { ignored: true };
  if (activeLeaderTurns.has(message.tabId)) throw new Error("The Leader is still answering. Wait before continuing.");
  // sendLeaderTurn can replace a stale session. Refuse that path so this request reaches only the displayed Leader.
  if (leaderNeedsVaultReplacement(message.tabId) || fixedLeaderSettings.get(message.tabId) !== fixedLeaderSignature(message.tabId)) throw new Error("The Leader settings changed. Send an owner message before continuing.");
  deliveries.set(key, "in-flight");
  try {
    const delivered = await sendLeaderTurn(message.tabId, `Run ${item.runId} (${item.role}) finished. Read get_fixed_task and inspect its server-bound report with your normal tools. This is a continuation request only. It is not acceptance of evidence or permission to launch another worker.`);
    if (!delivered) throw new Error("The Leader did not receive the continuation. It was not replayed.");
    deliveries.set(key, "delivered");
    return { ignored: false };
  } catch (error) { deliveries.delete(key); throw error; }
}
// Owner approvals use the same turn admission as Continue, without replacing a disconnected or stale Leader.
export function notifyOwnerApproval(tabId: string, kind: "plan" | "rough", taskId: string, revision: string): string {
  const token = leaderToken(tabId);
  const fallback = "Approval saved. Write to the Leader to continue.";
  if (!token || activeLeaderTurns.has(tabId) || leaderNeedsVaultReplacement(tabId)
    || fixedLeaderSettings.get(tabId) !== fixedLeaderSignature(tabId)) return fallback;
  const task = fixedTasks.get(tabId);
  const approval = kind === "plan" ? task?.ownerScopeApproval : task?.ownerRoughApproval;
  const key = deliveryKey(tabId, `approval:${kind}:${taskId}:${revision}:${approval?.policyRevision ?? 0}:${approval?.planVersion ?? 0}`, token);
  if (deliveries.has(key)) return "Approval saved. The Leader has already been notified. If idle, write to the Leader to continue.";
  deliveries.set(key, "in-flight");
  try {
    void sendLeaderTurn(tabId, `The owner approved the ${kind} for task ${taskId} revision ${revision}. Read get_fixed_task and carry on with the next required step. This is a notice, not permission to skip a gate.`)
      .then((delivered) => { if (delivered) deliveries.set(key, "delivered"); else deliveries.delete(key); })
      .catch(() => { deliveries.delete(key); });
    return "Approval saved. If the Leader stays idle, write to the Leader to continue.";
  } catch { deliveries.delete(key); return fallback; }
}
export function taskContinuationMessages(): Array<[string, MessageHandler]> {
  return [["continue_leader", (ws, message) => {
    exactKeys(message, ["type", "requestId", "tabId", "runId", "taskId", "planVersion", "leaderInstanceId"]);
    id(message.requestId); id(message.tabId); id(message.runId); id(message.leaderInstanceId);
    if (message.taskId !== null) id(message.taskId);
    if (!Number.isSafeInteger(message.planVersion) || message.planVersion < (message.taskId === null ? 0 : 1)) throw new Error("Invalid continuation plan version.");
    if (message.tabId !== selectedTabId || !tabLocation(message.tabId)?.tab.fixedCrew) throw new Error("Select this fixed crew tab before continuing.");
    void continueLeader(message).then((result) => {
      ws.send(JSON.stringify({ type: "leaderContinuation", tabId: message.tabId, requestId: message.requestId, ...result })); broadcast(stateMessage());
    }).catch((error) => sendError(ws, (error as Error).message, { action: message.type, tabId: message.tabId, requestId: message.requestId }));
  }]];
}
