import type { GatePolicy } from "../workflow-gates/policy.ts";
import { fixedTasks } from "./state.ts";
import { taskNextStep } from "../fixed-crew/task-gates.ts";

// The Leader turn must start even when the tab's task is blocked (unreadable file, incomplete rollover): get() throws then, and the Leader
// is told the blocked notice by summary(). No snapshot means the caller falls back to the live settings.
export function taskPolicySnapshotOrUndefined(tabId: string): GatePolicy | undefined {
  try { return fixedTasks?.get(tabId)?.policySnapshot; } catch { return undefined; }
}
export function taskNextStepOrNotice(tabId: string): string {
  try {
    const task = fixedTasks?.get(tabId);
    return task ? taskNextStep(task) : "Ask the Planner for a saved plan, or read the current gate policy for an owner-supplied scope.";
  } catch { return "Read the blocked task notice and resolve it before continuing."; }
}
