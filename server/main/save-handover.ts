import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { WebSocket } from "ws";
import type { LeaderToolSpec } from "../leader-tools.ts";
import { handoverPath } from "../changes.ts";
import { assertVaultOwner, publishFile, vaultDestination } from "../memory/publish.ts";
import { assertSaveBinding, recordSaveReceipt } from "../memory/handovers.ts";
import { plainReason } from "../memory/plain-reason.ts";
import { isFixedTab } from "../fixed-crew/runtime.ts";
import { resolvedVault, vaultHandoverPath, vaultHandoverText, vaultNotice } from "../vault.ts";
import { askLeaderApproval, approvalWaitMessage, hasPendingApproval } from "./approvals.ts";
import { broadcast, sendError, stateMessage } from "./broadcast.ts";
import { fixedLeaderSignature, leaderNeedsVaultReplacement } from "./leader-session.ts";
import { recordLeaderSession } from "./leader-context.ts";
import { memoryExclusive, memoryLeaderSavedHandover, memoryResetSaveBinding, memorySaveBoundRevision } from "./memory-context.ts";
import { sendLeaderTurn, serializeChatOperation, waitForLeaderTurnToFinish, withChatOperationTimeout } from "./leader-turn.ts";
import { activeLeaderTurns, handoverReadTurns, chatClearGenerations, chatStore, dataRoot, describeError, fixedLeaderSettings, leaderInstances, leaders, pendingHandoverReads, savingTabs, settingsService, vaultCopyAttention, vaultSaveRetries } from "./state.ts";
import { effectiveMode, tabLocation } from "./tabs.ts";
import { refreshTabDetails } from "./workspace.ts";

export type SaveEligibility = { eligible: boolean; reason: string | null; state: string };
type Publication = { status: "saved" | "failed" | "skipped"; path: string | null; reason: string | null };
export type SaveReceipt = { requestId: string; local: Publication; vault: Publication; dailyLink: Publication };
type SaveRequest = { id: string; tabId: string; folder: string; instance: object; leader: object; generation: number; vaultSetting: string | null; mode: string; submitted: boolean; boundRevision?: number; receipt?: SaveReceipt };
const requests = new Map<string, SaveRequest>();
export const saveReceipts = new Map<string, SaveReceipt>();
function saveMode(tabId: string): string { return leaders.get(tabId)?.getPermissionMode?.() === "plan" ? "plan" : effectiveMode(tabId); }

export function saveEligibility(tabId: string): SaveEligibility {
  const refuse = (state: string, reason: string): SaveEligibility => ({ eligible: false, state, reason });
  const location = tabLocation(tabId);
  if (!location) return refuse("unknown-tab", `unknown tab: ${String(tabId)}`);
  if (hasPendingApproval(tabId)) return refuse("waiting-approval", approvalWaitMessage(tabId));
  if (savingTabs.has(tabId)) return refuse("saving", "Save is already running.");
  const leader = leaders.get(tabId);
  if (!leader || leader.isDead()) return refuse("no-leader", "this tab has no live leader session to save yet");
  const replacedSettings = isFixedTab(location.tab) && fixedLeaderSettings.get(tabId) !== fixedLeaderSignature(tabId);
  if (replacedSettings || leaderNeedsVaultReplacement(tabId) || pendingHandoverReads.has(tabId) && !(activeLeaderTurns.has(tabId) && handoverReadTurns.has(tabId))) return refuse("read-first", "send a message first so the leader reads the saved handover; saving now would overwrite it");
  try {
    const { revision, savedRevision } = chatStore.counters(tabId);
    if (revision === savedRevision && (saveMode(tabId) === "plan" || !vaultSaveRetries.has(tabId))) return refuse("nothing-new", "There is nothing new to save.");
  } catch { return refuse("unreadable-chat", "This chat could not be read. Clear it to start a new one."); }
  if (saveMode(tabId) === "plan") return { eligible: true, state: "plan-local-only", reason: "Plan mode saves in this project only. The vault copy is not written." };
  return { eligible: true, state: "ready", reason: null };
}

function assertCurrent(request: SaveRequest): void {
  if (requests.get(request.tabId) !== request || tabLocation(request.tabId)?.tab.folder !== request.folder
    || leaders.get(request.tabId) !== request.leader || leaderInstances.get(request.tabId) !== request.instance
    || (chatClearGenerations.get(request.tabId) ?? 0) !== request.generation || pendingHandoverReads.has(request.tabId)
    || (settingsService.state.vault.path ?? null) !== request.vaultSetting || saveMode(request.tabId) !== request.mode) {
    throw new Error("Save is no longer current. Nothing was published by this result.");
  }
  // A Save is bound to the revision the Leader's own dispatch carried (or the one the page named, which can only make it stricter).
  const bound = request.boundRevision ?? memorySaveBoundRevision(request.tabId);
  if (bound !== undefined) assertSaveBinding(dataRoot, request.tabId, bound);
}

// The checked write itself lives in server/memory/publish.ts (shared with the Memory manager); the write seam stays here so tests can inject a disk failure.
export async function publishHandover(destination: string, content: string, current: () => void): Promise<void> {
  return publishFile(destination, content, current, { writeFileSync });
}

function outcome(path: string | null, reason: string): Publication { return { status: "skipped", path, reason }; }

export function saveHandoverTools(actor: { tabId: string; instance: object }): LeaderToolSpec[] {
  return [{ name: "submit_handover", description: "Supply the concise handover text for the current Save request. The app owns paths, approval and publication. Never write handover files yourself. No paths accepted.",
    shape: { requestId: z.string(), content: z.string().min(1).max(100_000) }, handler: async ({ requestId, content }) => {
      const request = requests.get(actor.tabId);
      if (!request || request.id !== requestId || request.instance !== actor.instance) throw new Error("There is no matching Save request for this Leader");
      assertCurrent(request);
      if (request.submitted) throw new Error("This Save request already received content");
      if (typeof content !== "string" || !content.trim() || Buffer.byteLength(content) > 100_000 || /\u0000/u.test(content)) throw new Error("Handover must be nonempty text, at most 100000 bytes, without NUL characters");
      request.submitted = true;
      const location = tabLocation(actor.tabId)!;
      const local = handoverPath(request.folder, actor.tabId);
      const root = request.mode === "plan" ? null : resolvedVault(request.vaultSetting);
      let vault = root ? vaultHandoverPath(request.vaultSetting!, location.project.name, location.tab.name) : null;
      let vaultError: unknown, vaultText: string | null = null;
      if (vault) {
        try { vault = vaultDestination(vault, location.project.id, actor.tabId, vaultHandoverPath(request.vaultSetting!, location.project.name, location.tab.name, true)); }
        catch (error) { vaultError = error; }
      }
      const receipt: SaveReceipt = { requestId, local: outcome(local, "Not published"), vault: outcome(vault, request.mode === "plan" ? "Plan mode saves locally only" : "No connected vault"), dailyLink: outcome(null, "Not attempted: this operation publishes only the project handover and its vault copy. Daily notes were left unchanged.") };
      // Ask requires approval. Auto-accept permits the derived project and connected vault destinations.
      if (request.mode === "ask") {
        const allow = await askLeaderApproval(actor.tabId, actor.instance, "Write", { file_path: vault ?? local, paths: [local, ...(vault ? [vault] : [])], changes: `Save handover in this project${vault ? " and copy into the connected notes vault" : ""}.\n\n${content}` });
        if (!allow) throw new Error("The owner denied this Save. Nothing was published.");
      }
      assertCurrent(request);
      const publish = async (path: string, text: string): Promise<Publication> => {
        assertCurrent(request);
        try { await publishHandover(path, text, () => { assertCurrent(request); if (path === vault) assertVaultOwner(path, location.project.id, actor.tabId); }); return { status: "saved", path, reason: null }; }
        catch (error) { return { status: "failed", path, reason: describeError(error) }; }
      };
      receipt.local = await publish(local, content);
      if (vault) {
        try {
          if (vaultError) throw vaultError;
          vaultText = vaultHandoverText(content, "accept", location.project.name, location.tab.name, new Date().toISOString(), { projectId: location.project.id, tabId: actor.tabId })!;
          receipt.vault = await publish(vault, vaultText);
        } catch (error) { receipt.vault = { status: "failed", path: vault, reason: describeError(error) }; }
      } else if (request.vaultSetting && request.mode !== "plan") receipt.vault = { status: "failed", path: null, reason: "The connected vault is unavailable" };
      assertCurrent(request);
      if (receipt.local.status === "saved") {
        try {
          // The receipt is a memory change like any other: it waits behind a running handover operation of this tab instead of interleaving with it.
          const revision = await memoryExclusive(actor.tabId, async () => recordSaveReceipt({ dataRoot, tabId: actor.tabId, folder: request.folder, projectId: location.project.id, projectName: location.project.name, tabName: location.tab.name, vaultRoot: root },
            { projectPath: local, projectContent: content, vaultPath: vault, vaultText: receipt.vault.status === "saved" ? vaultText : null }));
          // The Save's own receipt is the one change it may make: the binding (the dispatch's, or the page's) moves to that revision and to nothing else.
          if ((request.boundRevision ?? memorySaveBoundRevision(actor.tabId)) !== undefined) request.boundRevision = revision;
          memoryLeaderSavedHandover(actor.tabId, actor.instance); // the Leader wrote it: its own Save does not make it stale
        } catch (error) { broadcast({ type: "chatNotice", tabId: actor.tabId, message: `Saved. The Memory record of this handover could not be updated: ${plainReason(error)}` }); }
      }
      request.receipt = receipt;
      saveReceipts.set(actor.tabId, receipt);
      broadcast(stateMessage());
      return { content: [{ type: "text", text: JSON.stringify(receipt) }] };
    } }];
}

export function onSave(ws: WebSocket, message: { tabId: string; boundRevision?: number }, options: { boundRevision?: number } = {}): void {
  const tabId = message.tabId;
  const eligibility = saveEligibility(tabId);
  if (!eligibility.eligible) {
    if (["saving", "nothing-new"].includes(eligibility.state) || savingTabs.has(tabId)) ws.send(JSON.stringify({ type: "chatNotice", tabId, message: eligibility.reason }));
    else sendError(ws, eligibility.reason!, { action: "save", tabId });
    return;
  }
  const location = tabLocation(tabId)!;
  const request: SaveRequest = { id: randomUUID(), tabId, folder: location.tab.folder, instance: leaderInstances.get(tabId)!, leader: leaders.get(tabId)!, generation: chatClearGenerations.get(tabId) ?? 0, mode: saveMode(tabId), vaultSetting: settingsService.state.vault.path ?? null, submitted: false, boundRevision: options.boundRevision ?? message.boundRevision };
  saveReceipts.delete(tabId);
  memoryResetSaveBinding(tabId);
  requests.set(tabId, request);
  savingTabs.set(tabId, 1); broadcast(stateMessage());
  void serializeChatOperation(tabId, async () => {
    try {
      await waitForLeaderTurnToFinish(tabId);
      assertCurrent(request);
      const retry = vaultSaveRetries.get(tabId)?.revision === chatStore.counters(tabId).revision;
      const vault = resolvedVault(request.vaultSetting);
      const turn = sendLeaderTurn(tabId, `Save a concise handover of this tab's current work. Include current decisions, open work, and exact files changed. Supply CONTENT ONLY through submit_handover with requestId ${request.id}. Never write a handover file yourself.${vaultNotice(vault)} Read the vault guide before supplying content; the app publishes only its own derived handover destinations. Daily notes remain append-only.`);
      let ok = false;
      try { ok = await withChatOperationTimeout(turn, "leader Save timed out", tabId); }
      catch (error) { if (!request.receipt) throw error; }
      assertCurrent(request);
      const receipt = request.receipt;
      if (!receipt) throw new Error("leader could not save the handover through submit_handover");
      if (!ok) broadcast({ type: "chatNotice", tabId, message: "The app received the handover. The Leader's reply did not finish." });
      const revision = chatStore.counters(tabId).revision;
      if (receipt.vault.status === "failed") {
        vaultCopyAttention.add(tabId);
        if (receipt.vault.path) vaultSaveRetries.set(tabId, { revision, path: receipt.vault.path });
        broadcast({ type: "chatNotice", tabId, message: receipt.local.status === "saved" ? "Saved in this project. The vault copy needs attention." : "The vault copy needs attention." });
      } else if (receipt.vault.status === "saved" || !request.vaultSetting) { vaultSaveRetries.delete(tabId); vaultCopyAttention.delete(tabId); }
      if (receipt.local.status !== "saved") throw new Error(`Local handover could not save: ${receipt.local.reason}`);
      if (!retry) await recordLeaderSession(tabId, receipt.local.path!);
      assertCurrent(request);
      const saved = chatStore.markSaved(tabId, revision);
      broadcast({ type: "saved", tabId, revision: saved.revision, savedRevision: saved.savedRevision, receipt });
      void refreshTabDetails(tabId);
    } finally {
      if (requests.get(tabId) === request) requests.delete(tabId);
      savingTabs.delete(tabId); broadcast(stateMessage());
    }
  }).catch((error) => sendError(ws, `leader could not save the handover: ${describeError(error)}`, { action: "save", tabId }));
}
