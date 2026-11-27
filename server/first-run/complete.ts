import { validateNewName } from "../main/tab-names.ts";
import { existsSync } from "node:fs";
import { validateFirstRunFolder } from "./folder-validation.ts";
import { assertCrewAdapter, crewOnlyOn } from "../leader/crew-policy.ts";
import { PERMISSION_MODES } from "../settings/constants.ts";
import type { PermissionMode } from "../settings/types.ts";
import { assertCatalogLeaderEligible } from "../settings/catalog-acp.ts";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { dataRoot } from "../config-files.ts";
import { isAcpKind, acpKindOf, validateAcpCli } from "../config.ts";
import { isTabSlug } from "../chat-store.ts";
import { memoryStoreFor } from "../memory/store.ts";
import { autoFillPreferences } from "../fixed-crew/assignment.ts";
import { assertWorkspaceRecoveryReady } from "../fixed-crew/recovery.ts";
import { fixedCatalogue } from "../main/fixed-crew.ts";
import { createProject } from "../main/messages/projects.ts";
import { resolveCliOrThrow } from "../leader-common.ts";
import { acpClis, chatStore, settingsService, workspaces } from "../main/state.ts";
import { tabHasActiveWork } from "../main/workspace.ts";
import { exampleHasFiles, finishFirstRun, firstRunMarker, isSeededExample, workspaceHasRealProject } from "./state.ts";

export function assertFirstRunPending(): void {
  assertWorkspaceRecoveryReady("first-run");
  if (firstRunMarker()?.status !== "pending" || workspaceHasRealProject(workspaces)) throw new Error("setup is already finished");
}
function exampleUntouched(project: typeof workspaces.projects[number]): boolean {
  if (!isSeededExample(project) || exampleHasFiles() || tabHasActiveWork("example-development")) return false;
  // Even an unreadable/empty transcript or task record is history worth keeping.
  if ([join(chatStore.directory, "example-development.jsonl"), ...["tasks", "executions"].map((dir) => join(dataRoot, dir, "example-development.json"))].some(existsSync)) return false;
  // Saved notes, a handover receipt, a deleted handover or the switch turned off are the owner's work: setup keeps that tab.
  // A store that cannot be opened counts as touched too (the notes may be there): setup keeps the tab and sends no raw error.
  try { if (memoryStoreFor(dataRoot).touched("example-development")) return false; } catch { return false; }
  try { return chatStore.snapshotOrEmpty("example-development").messages.length === 0; }
  catch { return false; }
}
// The tool is named the way the wizard shows it (an added tool by its own name), never by its internal id such as "acp:qwen".
export function notReadyMessage(cli: string, registered?: { name: string }): string { return `${registered?.name ?? cli} is not ready: no supported leader model`; }
export function completeFirstRun(ws: WebSocket, message: any): void {
  assertFirstRunPending();
  const permissionMode = message.permissionMode === undefined ? "ask" : message.permissionMode;
  if (!PERMISSION_MODES.has(permissionMode as PermissionMode)) throw new Error("invalid permission mode");
  if (message.confirmBypass !== undefined && typeof message.confirmBypass !== "boolean") throw new Error("confirmBypass must be true or false");
  if (permissionMode === "bypass" && message.confirmBypass !== true) throw new Error("bypass mode confirmation is required");
  const cli = message.cli;
  const acp = isAcpKind(cli);
  const registered = acp ? acpClis.find((item) => acpKindOf(item) === cli) : undefined;
  if (acp && !registered) throw new Error(`unknown leader CLI: ${String(cli).slice(0, 40)}`);
  if (registered) assertCatalogLeaderEligible(registered, settingsService.state);
  if (!acp) {
    if (typeof cli !== "string" || !Object.hasOwn(settingsService.state.tools, cli)) throw new Error(`unknown leader CLI: ${String(cli).slice(0, 40)}`);
    const tool = settingsService.state.tools[cli as keyof typeof settingsService.state.tools];
    if (tool.installed !== true || tool.signedIn !== true) {
      throw new Error(`${cli} is not ready: ${tool.installed !== true ? tool.installed === false ? "not installed" : "installation status unknown" : tool.signedIn === false ? "not signed in" : "sign-in status unknown"}`);
    }
  }
  const name = validateNewName(message.name, [], "project");
  if (!/[\p{L}\p{N}]/u.test(name)) throw new Error("project name must contain a letter or number");
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
  if (!isTabSlug(slug)) throw new Error(`invalid or duplicate project id: ${slug}`);
  let id = slug;
  for (let suffix = 2; workspaces.projects.some((project) => project.id.toLowerCase() === id); suffix++) id = `${slug}-${suffix}`;
  const folder = validateFirstRunFolder(message.folder);
  if (acp) {
    const checked = validateAcpCli(registered);
    resolveCliOrThrow(checked.program, process.env, [process.cwd(), folder]);
    if (message.acpConsent !== true) throw new Error(`Choose Full access to use ${checked.name}: it can edit files and run commands without asking.`);
  }
  const catalogue = fixedCatalogue();
  const leader = autoFillPreferences({}, { ...catalogue, clis: catalogue.clis.filter((item) => item.id === cli) }, true).leader.assignment;
  if (!leader || leader.cli !== cli) throw new Error(notReadyMessage(cli, registered));
  createProject(ws, { type: "addProject", requestId: message.requestId, id, name, folder,
    fixedCrewVersion: 1, crewChoices: { leader }, autoAssign: true, projectOnly: message.projectOnly }, {
    prepareDraft(draft) {
      draft.projects = draft.projects.filter((project) => !exampleUntouched(project));
      // Only this server-owned setup path can mark its automatic choice.
      const tab = draft.projects.find((project) => project.id === id)?.tabs[0];
      if (tab?.fixedCrew) tab.fixedCrew.preferences.leader.source = "auto";
    },
    beforePublish(tabId) {
      assertCrewAdapter(cli, () => crewOnlyOn(dataRoot, tabId));
      settingsService.saveSetupPermissionMode(tabId, permissionMode);
      return () => settingsService.removePermissionModes([tabId]);
    },
    afterSave: finishFirstRun,
  });
}
