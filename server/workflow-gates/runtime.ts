import { join } from "node:path";
import { readOwnerRelease } from "../leader-common/process-receipts.ts";
import { gateOn, type GateHooks, type GatePolicy } from "./policy.ts";
import type { Task } from "../fixed-crew/task-types.ts";
import type { Assignment, FixedSlot } from "../fixed-crew/roster.ts";

// The catalog separates interrupted task holds from unsettled execution holds.
// Before a first task, the interrupted-work control owns the recovery hold.
export function processReleaseAllowed(policy: GatePolicy, task: Task | null): boolean {
  return task ? !gateOn(policy, "settled-executions") && (task.stage !== "interrupted" || !gateOn(policy, "interrupted-work-hold"))
    : !gateOn(policy, "interrupted-work-hold");
}
export function taskGateHooks(root: string, task: Task, role?: FixedSlot,
  assignmentFor?: (tabId: string, role: FixedSlot) => Assignment | undefined): GateHooks {
  const ownerReleases = task.executions.flatMap((run) => {
    const release = readOwnerRelease(join(root, "logs"), { runId: run.id, tabId: task.tabId, taskId: task.id });
    return release && task.policySnapshot && release.policyRevision === task.policySnapshot.revision ? [{ taskId: task.id, executionId: run.id,
      policyRevision: release.policyRevision!, ownerSessionId: release.ownerSessionId, reason: release.reason, time: release.releasedAt }] : [];
  });
  const leader = role && assignmentFor?.(task.tabId, "leader");
  const fallback = role && leader && !assignmentFor?.(task.tabId, role) && !gateOn(task.policySnapshot, "assigned-position");
  return { ownerReleases, ...(fallback ? { assignmentFallback: { taskId: task.id, role, policyRevision: task.policySnapshot!.revision,
    ownerSessionId: "browser-owner", reason: "Assigned position OFF: use this tab's Leader assignment in a fresh worker session.",
    time: new Date().toISOString(), assignment: structuredClone(leader) } } : {}) };
}
