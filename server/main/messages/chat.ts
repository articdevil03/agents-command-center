import { onSave, saveReceipts } from "../save-handover.ts";
import type { WebSocket } from "ws";
import { broadcast, stateMessage } from "../broadcast.ts";
import { stopLeaderSession } from "../leader-session.ts";
import {
  acceptChat, steerLeaderTurn,
} from "../leader-turn.ts";
import type { MessageHandler } from "./types.ts";
import {
  CLEAR_UNDO_MS, activeLeaderTurns, chatClearGenerations, chatStore, expiredClearUndos, handoverReadTurns, pendingClearUndos,
  pendingHandoverReads, reportedChatProblems, savingTabs, vaultSaveRetries, vaultCopyAttention,
} from "../state.ts";
import { tabLocation } from "../tabs.ts";

function onChat(ws: WebSocket, message: any): void {
  acceptChat(ws, message); return;
}
function onSteer(ws: WebSocket, message: any): void {
  steerLeaderTurn(ws, message); return;
}
function onClear(ws: WebSocket, message: any): void {
  const tabId = message.tabId;
  if (!tabLocation(tabId)) throw new Error(`unknown tab: ${String(tabId)}`);
  // A transcript that cannot be read has no good snapshot to restore, so that Clear offers no Undo.
  const damaged = chatStore.setAsideIfUnreadable(tabId);
  reportedChatProblems.delete(tabId);
  const previous = damaged ? undefined : chatStore.snapshot(tabId);
  stopLeaderSession(tabId, true);
  const snapshot = chatStore.clear(tabId);
  saveReceipts.delete(tabId);
  vaultSaveRetries.delete(tabId);
  vaultCopyAttention.delete(tabId);
  chatClearGenerations.set(tabId, (chatClearGenerations.get(tabId) ?? 0) + 1);
  const previousUndo = pendingClearUndos.get(tabId);
  if (previousUndo) clearTimeout(previousUndo.timer);
  expiredClearUndos.delete(tabId);
  if (previous) {
    const undo = { snapshot: previous, expiresAt: Date.now() + CLEAR_UNDO_MS, timer: undefined as unknown as ReturnType<typeof setTimeout> };
    undo.timer = setTimeout(() => {
      if (pendingClearUndos.get(tabId) === undo) {
        pendingClearUndos.delete(tabId);
        expiredClearUndos.add(tabId);
      }
    }, CLEAR_UNDO_MS);
    undo.timer.unref?.();
    pendingClearUndos.set(tabId, undo);
  } else pendingClearUndos.delete(tabId);
  pendingHandoverReads.add(tabId);
  broadcast({ type: "chatCleared", tabId, revision: snapshot.revision, savedRevision: snapshot.savedRevision, ...(damaged ? { noUndo: true } : {}) });
  broadcast(stateMessage());
  return;
}
function onUndoClear(ws: WebSocket, message: any): void {
  const tabId = message.tabId;
  if (!tabLocation(tabId)) throw new Error(`unknown tab: ${String(tabId)}`);
  const undo = pendingClearUndos.get(tabId);
  if (!undo || Date.now() >= undo.expiresAt) {
    if (undo) { clearTimeout(undo.timer); pendingClearUndos.delete(tabId); expiredClearUndos.add(tabId); }
    const reason = expiredClearUndos.delete(tabId) ? "expired" : "unavailable";
    ws.send(JSON.stringify({ type: "chatUndoRejected", tabId, reason }));
    return;
  }
  // The leader is answering a new message or a Save is writing: restoring now would cut it off. The undo stays until it expires.
  if (activeLeaderTurns.has(tabId) || savingTabs.has(tabId)) { ws.send(JSON.stringify({ type: "chatUndoRejected", tabId, reason: "busy" })); return; }
  // Clear writes exactly one revision after the snapshot. Anything newer (another window chatted since) would be erased by the restore: refuse, before any side effect.
  if (chatStore.counters(tabId).revision !== undo.snapshot.revision + 1) {
    clearTimeout(undo.timer); pendingClearUndos.delete(tabId);
    ws.send(JSON.stringify({ type: "chatUndoRejected", tabId, reason: "changed" }));
    return;
  }
  stopLeaderSession(tabId, true);
  pendingHandoverReads.add(tabId);
  handoverReadTurns.delete(tabId);
  const restored = chatStore.restore(tabId, undo.snapshot);
  saveReceipts.delete(tabId);
  vaultSaveRetries.delete(tabId);
  vaultCopyAttention.delete(tabId);
  chatClearGenerations.set(tabId, (chatClearGenerations.get(tabId) ?? 0) + 1);
  clearTimeout(undo.timer);
  pendingClearUndos.delete(tabId);
  expiredClearUndos.delete(tabId);
  broadcast({ type: "chatRestored", tabId, ...restored });
  broadcast(stateMessage());
  return;
}
export function chatMessages(): Array<[string, MessageHandler]> {
  return [
    ["chat", onChat],
    ["steer", onSteer],
    ["save", onSave],
    ["clear", onClear],
    ["undoClear", onUndoClear],
  ];
}
