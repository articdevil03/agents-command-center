import { exactKeys } from "../fixed-crew/preferences.ts";
import { id, integer } from "../fixed-crew/task-types.ts";
import { GATE_CATALOG, type GateId } from "../workflow-gates/catalog.ts";
import { gateOn, enforcedPolicy } from "../workflow-gates/policy.ts";
import { createGateStore } from "../workflow-gates/store.ts";
import { executionJournal } from "../fixed-crew/task-execution.ts";
import { assertTaskRecoveryReady, assertWorkspaceRecoveryReady } from "../fixed-crew/recovery.ts";
import { dataRoot, fixedTasks, selectedTabId, workspaces, activeLeaderTurns, runContexts, savingTabs, pendingApprovals } from "./state.ts";
import { tabLocation } from "./tabs.ts";
import { broadcast, stateMessage } from "./broadcast.ts";
import { ownerTaskActor } from "./fixed-tasks.ts";
import type { MessageHandler } from "./messages/types.ts";

export function taskGateState(tabId?: string) {
  if (!dataRoot) return { catalog: GATE_CATALOG, unavailable: true, reason: "Workflow gates are not initialized.", offGates: [], mismatch: true };
  const read = createGateStore(dataRoot).read(tabId);
  let task;
  try { task = tabId ? fixedTasks?.get(tabId) : null; }
  catch (error) { return { catalog: GATE_CATALOG, unavailable: true, reason: (error as Error).message, offGates: [], mismatch: true }; }
  const policy = enforcedPolicy(task?.policySnapshot, read.policy);
  return { catalog: GATE_CATALOG, unavailable: !read.available, reason: read.reason, warnings: read.warnings,
    historicalPassAudit: !!task && !Object.hasOwn(task.policySnapshot?.gates ?? {}, "pass-audit"),
    policy, revision: read.policy.revision, defaults: read.settings?.defaults ?? null,
    overrides: tabId ? read.settings?.tabs[tabId] ?? {} : {}, mismatch: !!(task?.policyMismatch || task?.policyPublication),
    offGates: GATE_CATALOG.filter(({ id }) => !gateOn(policy, id)).map(({ id }) => id) };
}
function assertGatesIdle(tabId: string): void {
  if (activeLeaderTurns.has(tabId) || savingTabs.has(tabId) || [...pendingApprovals.values()].some((entry) => entry.tabId === tabId)
    || [...runContexts.values()].some((entry) => entry.tabId === tabId)
    || executionJournal(dataRoot, tabId).executions.some((run) => ["reserved", "running"].includes(run.status))
    || fixedTasks.get(tabId)?.executions.some((run) => ["reserved", "running"].includes(run.status))) throw new Error("Wait for the running work before changing gates.");
}
export function taskGateMessages(): Array<[string, MessageHandler]> {
  return ["getWorkflowGates", "setGlobalGateDefault", "setTabGateOverride", "retryGatePolicy"].map((type) => [type, (ws, message) => {
    const read = type === "getWorkflowGates", retry = type === "retryGatePolicy";
    exactKeys(message, ["type", "requestId", "tabId", ...(read ? [] : ["revision"]),
      ...(!read && !retry ? ["gateId", "enabled", "confirmation"] : []), ...(!read && type !== "setGlobalGateDefault" ? ["expected"] : [])]);
    id(message.requestId); id(message.tabId);
    if (!tabLocation(message.tabId)?.tab.fixedCrew) throw new Error("A current fixed crew tab is required.");
    if (!read) {
      assertTaskRecoveryReady(); assertWorkspaceRecoveryReady("gate-change");
      if (message.tabId !== selectedTabId) throw new Error("Select this tab before changing gates.");
      integer(message.revision);
      const gates = createGateStore(dataRoot), before = gates.read(message.tabId);
      if (!before.available) throw new Error(before.reason);
      if (before.policy.revision !== message.revision) throw new Error("Stale gate settings revision");
      if (type === "setGlobalGateDefault") {
        for (const tab of workspaces.projects.flatMap((project) => project.tabs)) assertGatesIdle(tab.id);
        gates.setGlobalDefault(message.gateId as GateId, message.enabled, message.confirmation, message.revision);
      } else {
        assertGatesIdle(message.tabId);
        const task = fixedTasks.get(message.tabId), expected = message.expected;
        if (task) {
          exactKeys(expected, ["taskId", "planVersion", "recordRevision"]);
          id(expected.taskId); integer(expected.planVersion); integer(expected.recordRevision);
          if (task.id !== expected.taskId || task.planVersion !== expected.planVersion || task.recordRevision !== expected.recordRevision) throw new Error("Stale task identity or revision.");
          const target = { ...expected, tabId: message.tabId };
          if (retry) fixedTasks.retryPolicyChange(target, ownerTaskActor());
          else if (message.enabled === null) gates.setTabOverride(message.tabId, message.gateId, null, undefined, message.revision);
          else fixedTasks.changeTabPolicy(target, message.gateId, message.enabled, message.confirmation, ownerTaskActor());
        } else {
          if (expected !== null) throw new Error("Stale task identity. Expected null for an empty tab.");
          if (retry) throw new Error("No task policy mismatch to retry.");
          gates.setTabOverride(message.tabId, message.gateId, message.enabled, message.confirmation, message.revision);
        }
      }
      broadcast(stateMessage());
    }
    ws.send(JSON.stringify({ type: "workflowGates", tabId: message.tabId, requestId: message.requestId, ...taskGateState(message.tabId) }));
  }]);
}
