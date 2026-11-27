import { createWorkRulesStore } from "../work-rules/store.ts";
import { appLeaderInstructions, crewOnlyOn, CREW_ONLY_OFF_NOTICE, CREW_UNSUPPORTED } from "../leader/crew-policy.ts";
import type { WebSocket } from "ws";
import type { LeaderHandle } from "../leader-common.ts";
import { bankUsage } from "../usage.ts";
import { chatMessageEvent, chatRequestErrorDetails, readChatRequestId } from "../chat-store.ts";
import { beginTurnWindow, endTurnWindow, setLeaderActivity } from "./activity.ts";
import { approvalWaitMessage, hasPendingApproval, leaderNameOf } from "./approvals.ts";
import { broadcast, sendError, stateMessage } from "./broadcast.ts";
import { refuseIfFolderBusy } from "./launch-gates.ts";
import { createTabLeader, fixedLeaderSignature, leaderNeedsVaultReplacement, retiredLeaderState, stopLeaderSession, waitForRetiredLeaders } from "./leader-session.ts";
import { fixedLeaderSettings, fixedTasks } from "./state.ts";
import { taskPolicySnapshotOrUndefined, taskNextStepOrNotice } from "./task-policy-snapshot.ts";
import { fixedCrewOf, isFixedTab } from "../fixed-crew/runtime.ts";
import { composeCrewRolePrompt } from "../fixed-crew/role-prompts.ts";
import { leaderTaskStatus } from "../fixed-crew/task-discard.ts";
import {
  dataRoot, activeLeaderTurns, approvalSettledListeners, chatStore, describeError, handoverReadTurns, lateSteers, leaderTurnResolvers, leaderTurnText,
  leaderTurnWaiters, leaderUsage, leaders, pendingHandoverReads, savingTabs, steeredTurns,
} from "./state.ts";
import { tabLocation } from "./tabs.ts";
import { validateFiles, validateImages } from "./uploads.ts";
import { attachmentNames } from "./attachment-metadata.ts";
import { handoverRecoveryText } from "./leader-context.ts";
import { memoryForLeaderMessage, memoryLeaderIsStale } from "./memory-context.ts";
import { refreshTabDetails } from "./workspace.ts";

const LEADER_DELIVERY_FAILURE = "The leader could not answer your message. Send it again.";

// The rules saved in Settings right now (undefined when they cannot be read), so the Leader can tell what was saved after its task started.
function liveSavedRules(tabId: string) {
  try { const read = createWorkRulesStore(dataRoot).read(tabId); return read.available ? read.snapshot : undefined; } catch { return undefined; }
}
function leaderWorkRules(tabId: string) {
  try {
    const activeTask = fixedTasks.get(tabId);
    return activeTask ? { available: true, snapshot: activeTask.rulesSnapshot, taskRunning: true }
      : { ...createWorkRulesStore(dataRoot).read(tabId), taskRunning: false };
  } catch { return { available: false, snapshot: undefined, taskRunning: false }; }
}

export function knownLeaderStartFailure(message: string): string | null {
  if (message === CREW_UNSUPPORTED) return message;
  if (/^The CLI ".*" was removed in Settings\. Pick another leader CLI for /.test(message)) return "The CLI was removed in Settings. Pick another leader CLI for this tab.";
  if (/^The Claude CLI \(.*\) lies inside the tab folder \(/.test(message)) return "The CLI is inside the tab folder. Choose a different project folder or install it outside project folders.";
  const hidden = /(?:^|: )(claude|codex|opencode|gemini) was found only inside a project folder /.exec(message);
  if (hidden) return hidden[1] + " was found only inside a project folder. Choose a different project folder or install it outside project folders.";
  if (/ was found only inside a project folder \(/.test(message)) return "The CLI was found only inside a project folder. Choose a different project folder or install it outside project folders.";
  if (/ was not found on PATH$/.test(message)) return "The CLI was not found. Install it from Settings.";
  if (/^The previous leader on this tab (could not be confirmed stopped|did not exit within [\d.]+ seconds) and may still be running,/.test(message)) return "The previous leader on this tab could not be confirmed stopped and may still be running. Close it in Task Manager before starting another leader.";
  if (/^[A-Za-z][A-Za-z0-9 &-]{0,40} has no model\. Choose one in Settings before continuing\.$/.test(message)) return message;
  if (["OpenCode 1 is needed.", "Install the tool first.", "This tool is being removed. Try again when it finishes.", "This tool is unavailable or its saved connection does not match. Check installation and add its connection again."].includes(message)) return message;
  if (message === "leader could not start" || message === "opencode could not start") return message + ". Try again.";
  return null;
}
function startFailure(error: unknown): string {
  return (error instanceof Error ? knownLeaderStartFailure(error.message) : null) ?? LEADER_DELIVERY_FAILURE;
}

export function finishLeaderTurn(tabId: string, failed: boolean, error?: string): void {
  const text = leaderTurnText.get(tabId) ?? "";
  leaderTurnText.delete(tabId);
  const pending = leaderTurnResolvers.get(tabId);
  leaderTurnResolvers.delete(tabId);
  activeLeaderTurns.delete(tabId);
  setLeaderActivity(tabId, null);
  endTurnWindow(tabId);
  if (!failed && handoverReadTurns.has(tabId)) pendingHandoverReads.delete(tabId);
  handoverReadTurns.delete(tabId);
  // The turn ends even when its answer cannot be written down: a failed write is reported, never left half-finished.
  if (text || error) {
    try {
      const message = chatStore.appendMessage(tabId, "assistant", error ? `${text}${text ? "\n" : ""}${error}` : text);
      broadcast({ type: "chatMessage", ...message });
    } catch (err) { broadcast({ type: "error", message: `could not save the answer to the chat log: ${describeError(err)}` }); }
  }
  // One notice per ended reply: a steer in this reply, or a handed-back one still waiting behind it, may never be answered.
  const waitingBehind = (lateSteers.get(tabId)?.length ?? 0) > 0;
  if ((steeredTurns.delete(tabId) || waitingBehind) && failed) noteUnansweredSteer(tabId);
  let counters = { revision: 0, savedRevision: 0 };
  try { counters = chatStore.counters(tabId); } catch { /* the transcript cannot be read: the turn still ends */ }
  broadcast({ type: failed ? "chatError" : "chatDone", tabId, revision: counters.revision, savedRevision: counters.savedRevision, ...(error ? { message: error } : {}) });
  const reply = (pending?.earlier ?? "") + text;
  pending?.onReply?.(error ? `${reply}${reply ? "\n" : ""}${error}` : reply);
  pending?.resolve(!failed);
  broadcast(stateMessage());
  void refreshTabDetails(tabId);
  // A steer the CLI handed back during this turn goes out now, as the next turn. After a failed turn nothing goes out on its own (the message stays in the chat).
  const late = lateSteers.get(tabId);
  if (late?.length && !failed) sendMissedSteer(tabId, late.shift()!);
  if (!late?.length || failed) lateSteers.delete(tabId);
  // Last, so a waiter (Save) sees the turn that handed-back steer just started and keeps waiting.
  settleLeaderTurnWaiters(tabId);
}
export function noteUnansweredSteer(tabId: string): void {
  try { broadcast(chatMessageEvent(chatStore.appendMessage(tabId, "notice", "This reply ended before it finished. A message you steered into it may not have been answered; send it again if you need it."))); }
  catch { /* an unreadable chat still ends the turn */ }
}
function sendMissedSteer(tabId: string, steer: { text: string; images: string[] }): void {
  steeredTurns.add(tabId);
  void sendLeaderTurn(tabId, steer.text, steer.images).catch((err) => {
    console.warn("[Leader] Reply delivery failed", { reason: "steer-delivery", kind: err instanceof Error ? err.name.slice(0, 64) : "unknown" });
    finishLeaderTurn(tabId, true, LEADER_DELIVERY_FAILURE);
  });
  broadcast(stateMessage());
}
// A steer is already in the chat when the CLI hands it back: it is not appended again, only sent once the running turn (if any) is over.
export function handleMissedSteer(tabId: string, text: string, images: string[]): void {
  if (!activeLeaderTurns.has(tabId)) { sendMissedSteer(tabId, { text, images }); return; }
  lateSteers.set(tabId, [...(lateSteers.get(tabId) ?? []), { text, images }]);
}
// Only the fake-CLI test runner may shorten it, to prove Save's timeout waits for the user's answer.
const CHAT_OPERATION_TIMEOUT_MS = process.env.CC_TEST_FAKE_CLI === "1" && process.env.CC_TEST_CHAT_TIMEOUT_MS ? Number(process.env.CC_TEST_CHAT_TIMEOUT_MS) : 30_000;
export function settleLeaderTurnWaiters(tabId: string): void {
  const waiters = leaderTurnWaiters.get(tabId);
  if (!waiters) return;
  leaderTurnWaiters.delete(tabId);
  for (const settle of waiters) settle();
}
export function waitForLeaderTurnToFinish(tabId: string): Promise<void> {
  if (hasPendingApproval(tabId)) return Promise.reject(new Error(approvalWaitMessage(tabId)));
  if (!activeLeaderTurns.has(tabId)) return Promise.resolve();
  return new Promise((resolvePromise, rejectPromise) => {
    let timeout: ReturnType<typeof setTimeout>;
    const register = () => {
      const waiters = leaderTurnWaiters.get(tabId) ?? new Set<() => void>();
      waiters.add(settle);
      leaderTurnWaiters.set(tabId, waiters);
    };
    const settle = () => {
      leaderTurnWaiters.get(tabId)?.delete(settle);
      if (hasPendingApproval(tabId)) { clearTimeout(timeout); rejectPromise(new Error(approvalWaitMessage(tabId))); }
      else if (activeLeaderTurns.has(tabId)) register(); // a handed-back steer started the next turn: wait for it too, within the same deadline
      else { clearTimeout(timeout); resolvePromise(); }
    };
    register();
    timeout = setTimeout(() => {
      const waiters = leaderTurnWaiters.get(tabId);
      waiters?.delete(settle);
      if (waiters?.size === 0) leaderTurnWaiters.delete(tabId);
      rejectPromise(new Error("timed out waiting for the active leader turn"));
    }, CHAT_OPERATION_TIMEOUT_MS);
  });
}
// Save's own leader turn may ask the user (its Write in Ask mode). The timeout waits for the answer: it re-arms while an
// approval is pending and resets to a full budget when it settles. An approval already pending before Save started is refused earlier, in the save handler
// and in waitForLeaderTurnToFinish.
export function withChatOperationTimeout<T>(operation: Promise<T>, message: string, tabId: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout>;
  let arm: () => void;
  const listeners = approvalSettledListeners.get(tabId) ?? new Set<() => void>();
  approvalSettledListeners.set(tabId, listeners);
  return Promise.race([
    operation,
    new Promise<T>((_resolve, reject) => {
      arm = () => { clearTimeout(timeout); timeout = setTimeout(() => { if (hasPendingApproval(tabId)) arm(); else reject(new Error(message)); }, CHAT_OPERATION_TIMEOUT_MS); };
      listeners.add(arm);
      arm();
    }),
  ]).finally(() => {
    clearTimeout(timeout);
    listeners.delete(arm);
    if (!listeners.size) approvalSettledListeners.delete(tabId);
  });
}
export function sendLeaderTurn(tabId: string, text: string, images: string[] = [], files: string[] = [], currentRevision?: number, onReply?: (text: string) => void): Promise<boolean> {
  if (activeLeaderTurns.has(tabId)) return Promise.resolve(false);
  // SDK directory grants cannot be removed live. Replace the session at the
  // next turn on connect/disconnect, using the existing read-first recovery.
  if (leaderNeedsVaultReplacement(tabId)) stopLeaderSession(tabId, false, undefined, true);
  const fixedTab = tabLocation(tabId)?.tab;
  if (fixedTab && isFixedTab(fixedTab) && leaders.has(tabId) && fixedLeaderSettings.get(tabId) !== fixedLeaderSignature(tabId)) stopLeaderSession(tabId, false, undefined, true);
  // The owner changed, deleted or switched off the notes this Leader was shown: it is replaced before this message, never in the middle of a reply (none runs here).
  // A Save's own message is not one of those: it runs on this Leader and its Save is refused by the revision it was sent (never by replacing it mid-Save).
  if (leaders.has(tabId) && !savingTabs.has(tabId) && memoryLeaderIsStale(tabId)) stopLeaderSession(tabId, false, undefined, true);
  const leader = leaders.get(tabId);
  let afterRetired = false;
  const needsNewLeader = !leader || leader.isDead();
  if (needsNewLeader) {
    if (leader) {
      const usage = leaderUsage.get(tabId);
      if (usage) leaderUsage.set(tabId, bankUsage(usage));
    }
    stopLeaderSession(tabId, false, undefined, true);
    // The old leader may still be exiting: the turn is already this tab's (Stop, Clear and a second message see it) and the new leader starts when the old one is gone.
    afterRetired = retiredLeaderState(tabId) !== "clear";
  }
  activeLeaderTurns.add(tabId);
  beginTurnWindow(tabId);
  leaderTurnText.set(tabId, "");
  return new Promise((resolvePromise) => {
    const entry = { resolve: resolvePromise, text, onReply };
    leaderTurnResolvers.set(tabId, entry);
    const deliver = (live: LeaderHandle): void => {
      let outgoingText = text;
      // This message's copy of the saved notes, loaded now and fixed for this message; the Leader's Save binds to the revision it carries.
      const memory = memoryForLeaderMessage(tabId);
      if (pendingHandoverReads.has(tabId)) {
        outgoingText = handoverRecoveryText(tabId, text, currentRevision, memory, !!(fixedTab && isFixedTab(fixedTab)));
        handoverReadTurns.add(tabId);
      }
      if (files.length) outgoingText += `\n\nAttached files. Read these local paths if they are useful:\n${files.map((path) => `- ${path}`).join("\n")}`;
      const rules = fixedTab && isFixedTab(fixedTab) ? leaderWorkRules(tabId) : null;
      if (rules && !rules.available) broadcast({ type: "chatNotice", tabId, message: "Work rules are unavailable; Leader chat continues without editable rules." });
      if (fixedTab && isFixedTab(fixedTab)) outgoingText = composeCrewRolePrompt("leader", fixedCrewOf(fixedTab).roleExtras.leader ?? "",
        `Use get_fixed_task before each task operation. Ask begin_planning for a saved plan and accept_planner_report for its ended report. Only the owner approves scope and rough. Use request_task_action and verify_task_evidence for execution. Legacy crew/step tools are unavailable. Saved task status: ${JSON.stringify(leaderTaskStatus(fixedTasks.summary(tabId)))}\nNext step: ${taskNextStepOrNotice(tabId)}\n\nCurrent message:\n${outgoingText}`, rules?.available ? rules.snapshot : undefined, rules?.taskRunning === true, rules?.taskRunning ? liveSavedRules(tabId) : undefined, memory.text);
      if (fixedTab && isFixedTab(fixedTab)) outgoingText = appLeaderInstructions(fixedTab, dataRoot, taskPolicySnapshotOrUndefined(tabId)) + "\n\n" + outgoingText;
      if (!crewOnlyOn(dataRoot, tabId)) broadcast({ type: "chatNotice", tabId, message: CREW_ONLY_OFF_NOTICE });
      live.send(outgoingText, images);
    };
    const start = (): void => {
      if (leaderTurnResolvers.get(tabId) !== entry) return; // Stop or Clear ended this turn while it waited
      try { deliver(needsNewLeader ? createTabLeader(tabId) : leader!); }
      catch (err) {
        // Launch exceptions can carry SDK details and paths. End and save an honest plain failure, including any unanswered steer notice.
        console.warn("[Leader] Reply could not start", { reason: "start", kind: err instanceof Error ? err.name.slice(0, 64) : "unknown" });
        finishLeaderTurn(tabId, true, startFailure(err));
      }
    };
    if (!afterRetired) start();
    else void waitForRetiredLeaders(tabId).then(start);
  });
}
// Per tab: one tab's Save waiting on its own approval must not hold up another tab's Save.
const chatOperationQueues = new Map<string, Promise<void>>();
export function serializeChatOperation<T>(tabId: string, task: () => Promise<T>): Promise<T> {
  const result = (chatOperationQueues.get(tabId) ?? Promise.resolve()).then(task, task);
  const tail = result.then(() => undefined, () => undefined);
  chatOperationQueues.set(tabId, tail);
  void tail.then(() => { if (chatOperationQueues.get(tabId) === tail) chatOperationQueues.delete(tabId); });
  return result;
}
// A normal message. A busy leader answers with a typed reply (reason "busy", the same error text) so a page that queued this message can put it back.
export function acceptChat(ws: WebSocket, message: any): void {
  const requestId = readChatRequestId(message.requestId);
  const location = tabLocation(message.tabId); if (!location) throw new Error(`unknown tab: ${String(message.tabId)}`);
  const images = validateImages(message.images);
  const files = validateFiles(message.files);
  if (typeof message.text !== "string" || (!message.text.trim() && !images.length && !files.length)) throw new Error("chat text or an attachment is required");
  if (hasPendingApproval(message.tabId, true)) throw new Error(approvalWaitMessage(message.tabId, true));
  if (activeLeaderTurns.has(message.tabId)) { sendError(ws, "leader is still answering the previous message", { ...chatRequestErrorDetails(message), reason: "busy" }); return; }
  try { chatStore.counters(message.tabId); } catch { throw new Error("This chat could not be read. Clear it to start a new one."); }
  if (refuseIfFolderBusy(ws, message, "chat", location.tab.folder)) return;
  const userMessage = chatStore.appendMessage(message.tabId, "user", message.text, images, Date.now(), requestId, files, attachmentNames(message, images, files));
  broadcast(chatMessageEvent(userMessage));
  void sendLeaderTurn(message.tabId, message.text, images, files, userMessage.revision).catch((err) => {
    console.warn("[Leader] Reply delivery failed", { kind: err instanceof Error ? "error" : "unknown" });
    finishLeaderTurn(message.tabId, true, LEADER_DELIVERY_FAILURE);
  });
  broadcast(stateMessage());
}
// A message pushed into the reply that is running now (the page's queued message, after its Steer click). It is its own function, never sendLeaderTurn: that starts a turn.
export function steerLeaderTurn(ws: WebSocket, message: any): void {
  const tabId = message.tabId;
  // The reply ended before the click arrived: this is simply a message.
  if (!activeLeaderTurns.has(tabId)) { acceptChat(ws, message); return; }
  const requestId = readChatRequestId(message.requestId);
  const location = tabLocation(tabId); if (!location) throw new Error(`unknown tab: ${String(tabId)}`);
  const images = validateImages(message.images);
  const files = validateFiles(message.files);
  const names = attachmentNames(message, images, files);
  if (typeof message.text !== "string" || (!message.text.trim() && !images.length && !files.length)) throw new Error("chat text or an attachment is required");
  const refuse = (reason: string, text: string) => ws.send(JSON.stringify({ type: "steerRefused", tabId, ...(requestId ? { requestId } : {}), reason, message: text }));
  if (hasPendingApproval(tabId, true)) { refuse("approval", approvalWaitMessage(tabId, true)); return; }
  if (savingTabs.has(tabId)) { refuse("save", "Save is running. Send it when Save is done."); return; }
  try { chatStore.counters(tabId); } catch { throw new Error("This chat could not be read. Clear it to start a new one."); }
  const live = leaders.get(tabId);
  const running = leaderTurnResolvers.get(tabId);
  if (!live || live.isDead() || !running) { refuse("starting", `${leaderNameOf(tabId)} has not started this reply yet.`); return; }
  // A reply the CLI started by itself has no message of ours in it: nothing to steer into. The message waits for it to end.
  if (running.unprompted) { refuse("unavailable", `${leaderNameOf(tabId)} is answering on its own. Send it when that reply is done.`); return; }
  if (refuseIfFolderBusy(ws, message, "chat", location.tab.folder)) return;
  // Steers carry raw owner text so a missed steer can use normal delivery once.
  const outgoing = (files.length ? `${message.text}\n\nAttached files. Read these local paths if they are useful:\n${files.map((path) => `- ${path}`).join("\n")}` : message.text);
  if (!live.steer(outgoing, images)) { refuse("unavailable", `${leaderNameOf(tabId)} cannot take a message in the middle of this reply.`); return; }
  steeredTurns.add(tabId);
  // From here the message is in the running reply. In the same tick the reply so far is written down and the steer follows it, so the chat reads [reply so far][steer][rest of the reply].
  try {
    const sofar = leaderTurnText.get(tabId) ?? "";
    if (sofar.trim()) {
      const partial = chatStore.appendMessage(tabId, "assistant", sofar);
      running.earlier = (running.earlier ?? "") + sofar;
      leaderTurnText.set(tabId, "");
      broadcast({ ...chatMessageEvent(partial), split: true });
    }
    broadcast(chatMessageEvent(chatStore.appendMessage(tabId, "user", message.text, images, Date.now(), requestId, files, names)));
  } catch (err) { broadcast({ type: "error", message: `could not save the steered message to the chat log: ${describeError(err)}` }); }
}
