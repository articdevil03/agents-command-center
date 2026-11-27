import { setLeaderActivity } from "../activity.ts";
import type { WebSocket } from "ws";
import { originAnswerable } from "../approvals.ts";
import { planRefusesTool } from "../../leader-common/plan-tools.ts";
import { broadcast, sendState, stateMessage } from "../broadcast.ts";
import type { MessageHandler } from "./types.ts";
import { activeLeaderTurns, chatStore, clients, leaders, pendingApprovals, selectedTabId, setSelectedTabId, settingsService } from "../state.ts";
import { tabLocation, effectiveMode } from "../tabs.ts";
import { refreshTabDetails, rememberRequestAction, requiredRequestId } from "../workspace.ts";

function onAnswerApproval(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  const item = pendingApprovals.get(message.approvalId);
  if ((item?.tool === "work-rule-change" || item?.tool === "memory-change") && !clients.has(ws)) throw new Error("An authenticated owner page connection is required");
  const leader = leaders.get(message.tabId);
  // The leader's approval needs that very leader alive; a seat's needs its run still going.
  const answerable = item !== undefined && (item.origin.kind === "seat" || Boolean(leader && !leader.isDead())) && originAnswerable(message.tabId, item.origin);
  if (!item || item.tabId !== message.tabId || !tabLocation(message.tabId) || !answerable) throw new Error("This approval is no longer available");
  if (typeof message.allow !== "boolean") throw new Error("allow must be a boolean");
  const planOnly = item.origin.kind === "leader" && effectiveMode(message.tabId) === "plan" && planRefusesTool(item.tool);
  item.settle(message.allow && !planOnly);
  if (!message.allow && item.origin.kind === "leader" && activeLeaderTurns.has(message.tabId)) setLeaderActivity(message.tabId, "The user denied this action");
  if (message.allow && planOnly) {
    const reason = "Plan only refused this change. Switch the tab out of Plan only, then ask the Leader again.";
    rememberRequestAction(requestId, "failed", reason);
    ws.send(JSON.stringify({ type: "error", action: "answerApproval", requestId, tabId: message.tabId, approvalId: message.approvalId, message: reason }));
    broadcast(stateMessage()); return;
  }
  rememberRequestAction(requestId, "done", "Done");
  ws.send(JSON.stringify({ type: "actionResult", action: "answerApproval", requestId, tabId: message.tabId, approvalId: message.approvalId, ...(!message.allow ? { message: "The user denied this action" } : {}) }));
  broadcast(stateMessage()); return;
}
function onHello(ws: WebSocket, message: any): void {
  const recovery = settingsService.takeRecoveryNotice();
  if (recovery) broadcast({ type: "error", message: recovery });
  sendState(ws);
  ws.send(JSON.stringify({ type: "chatHistory", tabId: selectedTabId, ...chatStore.snapshotOrEmpty(selectedTabId) }));
  return;
}
function onSelectTab(ws: WebSocket, message: any): void {
  if (!tabLocation(message.tabId)) throw new Error(`unknown tab: ${String(message.tabId)}`);
  setSelectedTabId(message.tabId);
  settingsService.refreshProjectInstructions(tabLocation(selectedTabId)!.tab.folder);
  ws.send(JSON.stringify({ type: "chatHistory", tabId: selectedTabId, ...chatStore.snapshotOrEmpty(selectedTabId) }));
  broadcast(stateMessage());
  void refreshTabDetails(selectedTabId);
  return;
}
export function approvalMessages(): Array<[string, MessageHandler]> {
  return [
    ["answerApproval", onAnswerApproval],
    ["hello", onHello],
    ["selectTab", onSelectTab],
  ];
}
