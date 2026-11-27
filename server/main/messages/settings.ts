import { WebSocket } from "ws";
import { managedToolInUse } from "../managed-tool-use.ts";
import { refreshProcessPath } from "../../leader-common/path-refresh.ts";
import { writeAcpClis, validateAcpCli, parseAcpStartCommand, acpKindOf, ACP_MAX_CLIS } from "../../config.ts";
import { resolveCliOrThrow, type LeaderHandle } from "../../leader-common.ts";
import { readChatRequestId } from "../../chat-store.ts";
import { ModeBusyError } from "../../settings.ts";
import { validateInstallRequest, validateRemoveRequest } from "../../settings/cli-install.ts";
import { broadcast, sendError, stateMessage } from "../broadcast.ts";
import { stopLeaderSession } from "../leader-session.ts";
import { denyLeaderApprovals, hasPendingApproval } from "../approvals.ts";
import type { MessageHandler } from "./types.ts";
import {
  acpClis, activeLeaderTurns, describeError, leaders, pendingHandoverReads, selectedTabId, setAcpClis, settingsService, workspaces, vaultCopyAttention, vaultSaveRetries,
} from "../state.ts";
import { acpLeaderOf, hasAcpLeader, leaderSeatOf, tabLocation } from "../tabs.ts";
import { readCliId, requiredRequestId, runAsyncAction, validateFolderPath } from "../workspace.ts";

function onRefreshSettings(ws: WebSocket, message: any): void {
  const folder = tabLocation(selectedTabId)?.tab.folder ?? null;
  const requestId = readChatRequestId(message.requestId);
  const refresh = async () => {
    await refreshProcessPath();
    await settingsService.refreshAll(folder);
    try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "settingsRefreshed" })); } catch { /* a closed socket cannot change the outcome */ }
  };
  // With a requestId the page gets the normal actionResult or error for it (also when the check fails); without one, a failure is still reported.
  if (requestId !== undefined) runAsyncAction(ws, message.type, requestId, refresh);
  else void refresh().catch((err) => sendError(ws, describeError(err), { action: message.type }));
  return;
}
function onInstallCli(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  const cli = message.cli;
  runAsyncAction(ws, message.type, requestId, () => { validateInstallRequest(message); return settingsService.installCli(message); }, { cli });
  return;
}
function onCancelCliInstall(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  runAsyncAction(ws, message.type, requestId, () => { validateInstallRequest(message, true); return settingsService.cancelCliInstall(message); }, { cli: message.cli });
}
function onGhLogin(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  runAsyncAction(ws, message.type, requestId, () => settingsService.loginGitHub(requestId, (event) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event)); }));
  return;
}
function onSetNotesVault(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  runAsyncAction(ws, message.type, requestId, async () => {
    await settingsService.setNotesVault(requestId, message.path);
    if (!settingsService.state.vault.path) { vaultCopyAttention.clear(); vaultSaveRetries.clear(); }
  });
  return;
}
function onSetDefaultProjectFolder(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  runAsyncAction(ws, message.type, requestId, () => settingsService.setDefaultProjectFolder(requestId, validateFolderPath(message.folder, "Default project folder")));
  return;
}
function onMcpAdd(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  const cli = message.cli;
  runAsyncAction(ws, message.type, requestId, () => settingsService.addMcp(readCliId(cli), requestId, message.name, message.commandOrUrl), { cli });
  return;
}
function onMcpRemove(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  const cli = message.cli;
  runAsyncAction(ws, message.type, requestId, () => settingsService.removeMcp(readCliId(cli), requestId, message.name, message.confirm), { cli });
  return;
}
function onPluginInstall(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  runAsyncAction(ws, message.type, requestId, () => settingsService.installPlugin(requestId, message.name), { cli: "claude" });
  return;
}
function onPluginUninstall(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  runAsyncAction(ws, message.type, requestId, () => settingsService.uninstallPlugin(requestId, message.name, message.confirm), { cli: "claude" });
  return;
}
function onAddAcpCli(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  runAsyncAction(ws, message.type, requestId, () => {
    const { program, args } = parseAcpStartCommand(message.command);
    const cli = validateAcpCli({ name: message.name, program, args });
    if (acpClis.some((item) => item.id === cli.id)) throw new Error(`There is already a CLI named "${cli.name}"`);
    if (acpClis.length >= ACP_MAX_CLIS) throw new Error(`At most ${ACP_MAX_CLIS} ACP CLIs`);
    try { resolveCliOrThrow(cli.program, process.env, process.cwd()); }
    catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      throw new Error(/was not found on PATH$/.test(text) ? `${cli.program} was not found. Install it first, or check the name.` : text.charAt(0).toUpperCase() + text.slice(1));
    }
    writeAcpClis([...acpClis, cli]);
    setAcpClis([...acpClis, cli]);
    broadcast(stateMessage());
    return { id: cli.id };
  });
  return;
}
function onRemoveAcpCli(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  runAsyncAction(ws, message.type, requestId, () => {
    const cli = acpClis.find((item) => item.id === message.id);
    if (!cli) throw new Error("Unknown ACP CLI");
    const kind = acpKindOf(cli);
    for (const tab of workspaces.projects.flatMap((project) => project.tabs)) {
      if (tab.fixedCrew?.version === 1 && Object.values(tab.fixedCrew.preferences).some((preference) => preference.assignment?.cli === kind)) throw new Error(`${cli.name} is used by the fixed crew in "${tab.name}". Pick another CLI first.`);
      if (tab.fixedCrew && tab.fixedCrew.version !== 1) throw new Error("A newer crew configuration is unavailable. Keep its ACP CLIs until it can be read");
      const member = tab.crew.find((seat) => seat.cli === kind);
      if (member) throw new Error(`${cli.name} is used by ${member.name} (${member.role}) in "${tab.name}". Pick another CLI for that seat first.`);
    }
    writeAcpClis(acpClis.filter((item) => item !== cli));
    setAcpClis(acpClis.filter((item) => item !== cli));
    broadcast(stateMessage());
    return { id: cli.id };
  });
  return;
}
function onSetPermissionMode(ws: WebSocket, message: any): void {
  const requestId = requiredRequestId(message.requestId);
  const tabId = message.tabId;
  runAsyncAction(ws, message.type, requestId, async () => {
    if (typeof tabId !== "string" || !tabLocation(tabId)) throw new Error("unknown tab");
    // An ACP leader has Full access only: anything else is refused, and Full access needs no change (it is what the leader runs in; the tab's saved mode is left as it is).
    if (hasAcpLeader(tabId)) {
      if (message.mode !== "bypass") throw new Error(`${acpLeaderOf(tabId)?.name ?? "This leader"} can only run with Full access: it may edit files and run commands without asking, and Command Center cannot make it ask yet.`);
      return { tabId, mode: "bypass" };
    }
    // Codex and OpenCode keep the policy of the running turn. Refuse now, never queue a mode change for later.
    const busy = () => {
      const location = tabLocation(tabId);
      return new ModeBusyError(`Finish or stop ${(location && leaderSeatOf(location.tab))?.name ?? "the leader"}'s current turn first, then change the mode.`);
    };
    const running = leaders.get(tabId);
    const refusePendingForPlan = message.mode === "plan" && hasPendingApproval(tabId, true) && running?.planWhileApprovalPending === true;
    if (running && !running.isDead() && running.modeLocked?.() && !refusePendingForPlan) throw busy();
    let appliedLeader: LeaderHandle | undefined;
    const mode = await settingsService.setPermissionMode(tabId, requestId, message.mode, message.confirm, async (nextMode) => {
      const leader = leaders.get(tabId);
      if (!leader || leader.isDead()) return true;
      // The real guard: this runs after earlier queued changes, so the leader (and its lock) may be a different one than at request time.
      if (leader.modeLocked?.() && !(refusePendingForPlan && leader === running && nextMode === "plan")) throw busy();
      // Release the pending vendor callback before its mode control request. The old card cannot authorize a Plan-only edit.
      if (nextMode === "plan") denyLeaderApprovals(tabId, undefined, true);
      appliedLeader = leader;
      return leader.setPermissionMode(nextMode);
    }, (reason) => {
      if (!appliedLeader || leaders.get(tabId) !== appliedLeader) return false;
      const leader = appliedLeader;
      const chatWasRunning = Boolean((leader && !leader.isDead()) || activeLeaderTurns.has(tabId));
      stopLeaderSession(tabId, false, reason);
      pendingHandoverReads.add(tabId);
      return chatWasRunning;
    }, () => tabLocation(tabId) !== null);
    return { tabId, mode };
  });
  return;
}
export function settingsMessages(): Array<[string, MessageHandler]> {
  return [
    ["refreshSettings", onRefreshSettings],
    ["refreshOpenCodeModels", (ws, message) => { runAsyncAction(ws, message.type, requiredRequestId(message.requestId), () => settingsService.models.refresh()); }],
    ["installCli", onInstallCli],
    ["cancelCliInstall", onCancelCliInstall],
    ["removeCliInstall", (ws, message) => {
      runAsyncAction(ws, message.type, requiredRequestId(message.requestId), () => {
        validateRemoveRequest(message);
        return settingsService.removeCliInstall(message, () => managedToolInUse(message.cli));
      }, { cli: message.cli });
    }],
    ["ghLogin", onGhLogin],
    ["setNotesVault", onSetNotesVault],
    ["setDefaultProjectFolder", onSetDefaultProjectFolder],
    ["mcpAdd", onMcpAdd],
    ["mcpRemove", onMcpRemove],
    ["pluginInstall", onPluginInstall],
    ["pluginUninstall", onPluginUninstall],
    ["addAcpCli", onAddAcpCli],
    ["removeAcpCli", onRemoveAcpCli],
    ["setPermissionMode", onSetPermissionMode],
  ];
}
