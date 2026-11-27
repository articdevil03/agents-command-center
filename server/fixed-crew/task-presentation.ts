import type { Task } from "./task-types.ts";
import type { Journal } from "./task-execution.ts";
// A replacement plan is pending while its Planner run is reserved or running, and from the moment that run ENDS until the Leader's
// decision on its report is recorded: accepted (the run is consumed and planVersion changes) or refused (settlePlannerReport).
// The decision window is held in this process only, so a restart, a replaced Leader (settlePlannerReportsForTab) or a Leader that
// never answers (DECISION_WINDOW_MS) can never lock the owner out: after that the plan the owner sees is approvable again, and a
// plan accepted later changes planVersion, which makes any earlier approval stale on its own.
export const DECISION_WINDOW_MS = 10 * 60 * 1000;
// A shorter window can be set for a test server only (CC_TEST_FAKE_CLI=1, like the repo's other test overrides; milliseconds, at least 50);
// in any other process the real 10 minutes always apply.
export const windowMs = () => {
  if (process.env.CC_TEST_FAKE_CLI !== "1") return DECISION_WINDOW_MS;
  const n = Number(process.env.CC_PLANNING_DECISION_WINDOW_MS);
  return Number.isInteger(n) && n >= 50 ? n : DECISION_WINDOW_MS;
};
type Awaiting = { tabId: string; endedAt: number; timer?: ReturnType<typeof setTimeout> };
const awaiting = new Map<string, Awaiting>();
function forget(runId: string): void { clearTimeout(awaiting.get(runId)?.timer); awaiting.delete(runId); }
// One timer per window, so the page hears when the window ends (onExpire broadcasts state). It never keeps the process alive.
export function plannerReportAwaitsDecision(tabId: string, runId: string, now = Date.now(), onExpire?: () => void): void {
  forget(runId);
  const entry: Awaiting = { tabId, endedAt: now };
  if (onExpire) {
    entry.timer = setTimeout(() => { if (awaiting.get(runId) === entry) { awaiting.delete(runId); onExpire(); } }, windowMs());
    entry.timer.unref();
  }
  awaiting.set(runId, entry);
}
export function settlePlannerReport(runId: string): void { forget(runId); }
export function settlePlannerReportsForTab(tabId: string): void { for (const [runId, entry] of [...awaiting]) if (entry.tabId === tabId) forget(runId); }
export function clearPlannerReportTimers(): void { for (const runId of [...awaiting.keys()]) forget(runId); }
export function planningPending(task: Task, journal: Journal, now = Date.now()): boolean {
  return journal.executions.some(run => run.taskId === task.id && run.planVersion >= task.planVersion
    && run.kind === "planning" && !run.consumed && (["reserved", "running"].includes(run.status)
      || run.status === "done" && run.processEnded && now - (awaiting.get(run.id)?.endedAt ?? -Infinity) < windowMs()));
}
