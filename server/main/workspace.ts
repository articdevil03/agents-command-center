import { saveReceipts } from "./save-handover.ts";
import { isInternalDataPath } from "../project-folders.ts";
import { queueTabScratchCleanup } from "../fixed-crew/task-scratch-cleanup.ts";
import { readdirSync, realpathSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, isAbsolute, parse } from "node:path";
import { WebSocket } from "ws";
import { writeWorkspaces } from "../config.ts";
import { isRunning, logsDir } from "../runner.ts";
import { isTabSlug, readChatRequestId } from "../chat-store.ts";
import { readGitChanges, readTabNotes } from "../changes.ts";
import { memoryStoreFor } from "../memory/store.ts";
import { memoryBusy } from "./memory-context.ts";
import type { CliId } from "../settings.ts";
import { hasPendingApproval } from "./approvals.ts";
import { broadcast, sendError, stateMessage } from "./broadcast.ts";
import { persistLaunchSafety } from "./launch-safety.ts";
import { stopLeaderSession } from "./leader-session.ts";
import {
  acpClis, activeLeaderTurns, blockedSeatKeys, changeGeneration, changesByTab, chatClearGenerations, chatStore, cliRunner, describeError, expiredClearUndos,
  handoverReadTurns, launchSafety, notesByTab, pendingClearUndos, pendingHandoverReads, requestActions, requestsStore, runContexts, savingTabs,
  selectedTabId, setSelectedTabId, setWorkspaces, settingsService, tabs, workspaces, type WorkspacesShape,
  dataRoot, vaultSaveRetries, vaultCopyAttention,
} from "./state.ts";
import { clone, runtimeFor, tabLocation, watchTabFolders } from "./tabs.ts";
import { isInsideFolder, KNOWN_CLI_NAMES, resolveCliPath } from "../leader-common/cli-path.ts";
import { resolveClaudeCli } from "../leader/claude-cli.ts";
import { RELEASE_TOOLS } from "../settings/opencode/release-tools.ts";

function isBroadProjectFolder(folder: string): boolean {
  if (dirname(folder) === folder) return true;
  const env = process.env, home = homedir(), drive = parse(home).root;
  const protectedPaths = [home, env.USERPROFILE, dirname(env.USERPROFILE || home),
    env.APPDATA, env.LOCALAPPDATA, env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432,
    env.SystemRoot || join(drive, "Windows"), env.windir, join(drive, "Program Files")];
  if (protectedPaths.some((path) => path && isInsideFolder(path, folder))) return true;
  // Use the same resolvers and catalogue as launches, ignoring saved skip folders:
  // an old broad workspace must not hide an installation from this admission check.
  const names = new Set([...KNOWN_CLI_NAMES, ...Object.keys(RELEASE_TOOLS), ...acpClis.map((cli) => cli.program)]);
  const installs = [resolveClaudeCli(env), ...[...names].map((name) => resolveCliPath(name, env, undefined, true))];
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path");
  for (const entry of (pathKey ? env[pathKey] ?? "" : "").split(";")) {
    // Inspect each PATH entry so a second installation is protected too.
    const pathEnv = { ...env, [pathKey ?? "PATH"]: entry, PATH: entry, LOCALAPPDATA: undefined, CLAUDE_CLI_PATH: undefined };
    installs.push(resolveClaudeCli(pathEnv, ""), ...[...names].map((name) => resolveCliPath(name, pathEnv, undefined, true)));
  }
  return installs.some((path) => path && isInsideFolder(dirname(path), folder));
}

export function requiredRequestId(value: unknown): string {
  const requestId = readChatRequestId(value);
  if (!requestId) throw new Error("requestId is required");
  return requestId;
}
export function readCliId(value: unknown): CliId {
  if (value !== "claude" && value !== "codex" && value !== "opencode" && value !== "gemini") throw new Error("unknown CLI");
  return value;
}
export function validateFolderPath(value: unknown, label = "folder"): string {
  if (typeof value === "string" && !value.trim()) throw new Error(`${label} is required`);
  if (typeof value !== "string" || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${label} must be an absolute directory path`);
  const input = value.trim();
  if (!isAbsolute(input) || input.split(/[\\/]+/).includes("..")) throw new Error(`${label} must be an absolute directory path without traversal`);
  let canonical: string;
  try { canonical = realpathSync(input); } catch { throw new Error(`${label.endsWith("folder") ? label : `${label} folder`} does not exist`); }
  if (!statSync(canonical).isDirectory()) throw new Error(`${label} must be a directory`);
  if (isInternalDataPath(dataRoot, canonical)) throw new Error("Choose a project folder, not the Command Center app-data root or an internal state folder.");
  if (isBroadProjectFolder(canonical)) throw new Error("Choose a project folder, not your whole home folder or a system folder.");
  return canonical;
}
export function rememberRequestAction(requestId: string, status: "running" | "done" | "failed", message: string): void {
  if (status !== "running") delete requestActions[requestId]; // Order finished history by completion, not start.
  requestActions[requestId] = { requestId, status, message };
  const ids = Object.keys(requestActions).filter((id) => requestActions[id].status !== "running");
  for (const old of ids.slice(0, Math.max(0, ids.length - 32))) delete requestActions[old];
}
export function runAsyncAction(
  ws: WebSocket,
  action: string,
  requestId: string,
  work: () => unknown | Promise<unknown>,
  failure?: { cli?: unknown; tabId?: unknown },
): void {
  rememberRequestAction(requestId, "running", "Working");
  broadcast(stateMessage());
  void Promise.resolve().then(work).then((result) => {
    rememberRequestAction(requestId, "done", "Done");
    try {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "actionResult", action, requestId, ...(result && typeof result === "object" ? result as Record<string, unknown> : {}) }));
    } catch { /* a disconnected client cannot change the outcome of completed work */ }
    broadcast(stateMessage());
  }, (error) => {
    const message = describeError(error);
    rememberRequestAction(requestId, "failed", message);
    settingsService.recordFailure(action, failure?.cli, failure?.tabId, requestId, message);
    sendError(ws, message, { action, requestId });
    broadcast(stateMessage());
  });
}
export async function refreshTabDetails(tabId: string): Promise<void> {
  const location = tabLocation(tabId);
  if (!location) return;
  const folder = location.tab.folder;
  const generation = (changeGeneration.get(tabId) ?? 0) + 1;
  changeGeneration.set(tabId, generation);
  if (tabId === selectedTabId) settingsService.refreshProjectInstructions(folder);
  // A handover the owner deleted in Memory stays hidden here too, so the older shared file does not come back.
  // A store that cannot be opened hides nothing (no memory information); it never throws a raw error into the unattended refresh.
  const hidden = (() => { try { return memoryStoreFor(dataRoot).handoverSuppressed(tabId); } catch { return false; } })();
  const [changes, notes] = await Promise.all([readGitChanges(folder, cliRunner), hidden ? { path: null, content: "", truncated: false } : readTabNotes(folder, tabId)]);
  const current = tabLocation(tabId);
  if (!current || current.tab.folder !== folder || changeGeneration.get(tabId) !== generation) return;
  changesByTab.set(tabId, changes);
  notesByTab.set(tabId, notes);
  broadcast(stateMessage());
}
export function syncWorkspace(next: WorkspacesShape, afterPersist?: () => void): void {
  const nextTabIds = new Set(next.projects.flatMap((project) => project.tabs.map((tab) => tab.id)));
  const removedTabs = workspaces.projects.flatMap((project) => project.tabs).filter((tab) => !nextTabIds.has(tab.id));
  writeWorkspaces(next);
  setWorkspaces(next);
  afterPersist?.();
  // Only after the write holds: a failed write must leave the removed tabs' saved Ask/Plan modes alone.
  try { settingsService.removePermissionModes(removedTabs.map((tab) => tab.id)); }
  catch (err) { broadcast({ type: "error", message: `could not clear saved modes for removed tabs: ${describeError(err)}` }); }
  for (const tab of removedTabs) {
    try { queueTabScratchCleanup(dataRoot, tab.id); }
    catch (err) { console.error(`Scratch cleanup queue failed: ${describeError(err)}`); broadcast({ type: "error", message: `Scratch cleanup pending for removed tab: ${describeError(err)}` }); }
    try { requestsStore.markDestinationRemoved(tab.id); }
    catch (err) { broadcast({ type: "error", message: `could not update requests for removed tab: ${describeError(err)}` }); }
    stopLeaderSession(tab.id, true);
    pendingHandoverReads.delete(tab.id);
    vaultSaveRetries.delete(tab.id); vaultCopyAttention.delete(tab.id);
    saveReceipts.delete(tab.id);
    tabs.delete(tab.id);
    changesByTab.delete(tab.id); notesByTab.delete(tab.id); changeGeneration.set(tab.id, (changeGeneration.get(tab.id) ?? 0) + 1);
    // Nothing of a removed tab may linger in memory. Its chat file stays on disk (no transcript is deleted), and its id is never handed out again (makeTabId).
    chatStore.forget(tab.id); chatClearGenerations.delete(tab.id); expiredClearUndos.delete(tab.id); handoverReadTurns.delete(tab.id);
    const undo = pendingClearUndos.get(tab.id);
    if (undo) { clearTimeout(undo.timer); pendingClearUndos.delete(tab.id); }
  }
  if (removedTabs.length) {
    const belongsToRemoved = (seatKey: string) => removedTabs.some((tab) => seatKey.startsWith(`${tab.id}.`));
    const blockedBefore = blockedSeatKeys.size, noticesBefore = launchSafety.notices.length;
    for (const key of [...blockedSeatKeys]) if (belongsToRemoved(key)) blockedSeatKeys.delete(key);
    launchSafety.notices = launchSafety.notices.filter((notice) => !belongsToRemoved(notice.seatId));
    if (blockedSeatKeys.size !== blockedBefore || launchSafety.notices.length !== noticesBefore) {
      try { persistLaunchSafety(); } catch (err) { broadcast({ type: "error", message: `could not clear launch blocks of removed tabs: ${describeError(err)}` }); }
    }
  }
  for (const project of workspaces.projects) for (const tab of project.tabs) runtimeFor(tab);
  watchTabFolders();
  if (!tabLocation(selectedTabId)) setSelectedTabId(workspaces.projects[0]?.tabs[0]?.id ?? "");
  settingsService.refreshProjectInstructions(tabLocation(selectedTabId)?.tab.folder ?? null);
}
export function saveWorkspaceDraft(): WorkspacesShape { return clone(workspaces); }
export function tabHasActiveWork(tabId: string, allowApprovalStop = false): boolean {
  const runtime = tabs.get(tabId);
  // A process from an earlier session that was never confirmed closed may still be working in this tab's folder.
  return launchSafety.uncertain.some((row) => row.seatId.startsWith(`${tabId}.`)) || savingTabs.has(tabId) || memoryBusy(tabId) || (activeLeaderTurns.has(tabId) && !(allowApprovalStop && hasPendingApproval(tabId))) || [...runContexts.values()].some((context) => context.tabId === tabId && isRunning(context.run.runId)) || (runtime?.state.runs.some((run) => run.status === "working") ?? false);
}
// A launch counts from the moment it starts (runContexts), the engine's working run from its start event.
// A stop that was not confirmed may still be running, so its seat stays locked until the exit is confirmed or the owner releases it (a legacy row with no "." names no seat).
export function seatIsWorking(tabId: string, slot: string): boolean {
  return launchSafety.uncertain.some((row) => row.seatId === `${tabId}.${slot}`) || [...runContexts.values()].some((context) => context.tabId === tabId && context.slot === slot && isRunning(context.run.runId)) || (tabs.get(tabId)?.state.runs.some((run) => run.seatSlotId === slot && run.status === "working") ?? false);
}
function allTabIds(): Set<string> { return new Set(workspaces.projects.flatMap((project) => project.tabs.map((tab) => tab.id.toLowerCase()))); }
// An id that already has a saved chat or run history belongs to that history: handing it to a new tab would show the old chat and logs there.
function tabIdHasHistory(id: string): boolean {
  for (const folder of ["tasks", "executions"]) { try { statSync(join(dataRoot, folder, `${id}.json`)); return true; } catch { /* no task history */ } }
  try { statSync(join(chatStore.directory, `${id}.jsonl`)); return true; } catch { /* no chat file */ }
  // Saved notes outlive their tab (the owner manages them in Memory), so an id that still has any are not handed to a new tab.
  // A store that cannot be opened is "unknown", and an unknown history is treated as USED so a different id is tried; a raw system error never leaves here.
  try { if (memoryStoreFor(dataRoot).exists(id)) return true; } catch { return true; }
  try { return readdirSync(logsDir).some((name) => name.toLowerCase().startsWith(`${id.toLowerCase()}.`)); } catch { return false; }
}
export function makeTabId(requested: unknown, prefix: string): string {
  // A generated id is held to the same rules as a given one: it loops until it is free and has no history (saved notes, chat, task or logs).
  let id: unknown = requested;
  for (let attempt = 0; requested === undefined; attempt++) {
    id = `${prefix}-${randomUUID().slice(0, 8)}`;
    if (!isTabSlug(id) || (!allTabIds().has(id.toLowerCase()) && !tabIdHasHistory(id))) break; // an invalid prefix falls through to the error below
    if (attempt >= 50) throw new Error("could not find a free tab id");
  }
  if (!isTabSlug(id) || allTabIds().has(id.toLowerCase())) throw new Error(`invalid or duplicate tab id: ${String(id)}`);
  if (tabIdHasHistory(id)) throw new Error(`tab id was used before and still has history: ${id}`);
  return id;
}
