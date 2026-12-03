import { globalWork } from "./broadcast.ts";
import { tabHasActiveWork } from "./workspace.ts";
import { retiredLeaderState } from "./leader-session.ts";
import { fixedGitOperations } from "./fixed-task-actions.ts";
import { assertHeavySlotFree } from "./fixed-task-launch.ts";
import { workspaces, tabs, leaderJobs, leaders, leaderTurnResolvers, lateSteers, savingTabs, launchSafety, changeGeneration } from "./state.ts";
import type { LeaderHandle } from "../leader-common.ts";

let updateAdmissionClosed = false;
let updateRequestsInFlight = 0;
let updateLeaders: LeaderHandle[] = [];
let updateAcknowledged: Promise<boolean> = Promise.resolve(false);
export function updatesClosing(): boolean { return updateAdmissionClosed; }
export function trackUpdateRequest(): () => void {
  updateRequestsInFlight++;
  let finished = false;
  return () => { if (!finished) { finished = true; updateRequestsInFlight--; } };
}

export function updateWorkPending(): boolean {
  try {
    if (updateRequestsInFlight || globalWork().length || fixedGitOperations.ids().length || savingTabs.size || leaderTurnResolvers.size || lateSteers.size) return true;
    if (launchSafety.uncertain.length || launchSafety.released.length) return true;
    if ([...leaderJobs.values()].some((jobs) => jobs.length > 0)) return true;
    // Removed tabs retain a generation ID while their retired process may still be exiting.
    const ids = new Set([...changeGeneration.keys(), ...tabs.keys(), ...leaders.keys(), ...workspaces.projects.flatMap((project) => project.tabs.map((tab) => tab.id))]);
    for (const id of ids) if (tabHasActiveWork(id) || retiredLeaderState(id) !== "clear") return true;
    for (const leader of leaders.values()) {
      const state = leader.process?.();
      if (!state || typeof state.running !== "boolean" || state.killFailed || (leader.isDead() && state.running)) return true;
    }
    // Includes reservations and finalization from persisted journals, even for removed tabs.
    assertHeavySlotFree();
    return false;
  } catch { return true; }
}

export function bindUpdateShutdown(shutdown: (reason: string) => void, startupClear: () => boolean): void {
  process.on("message", (message: unknown) => {
    if (!message || typeof message !== "object") return;
    const request = message as { type?: unknown; id?: unknown };
    if (request.type !== "cc-update-drain" || typeof request.id !== "string" || !/^[a-f0-9]{32}$/.test(request.id)) return;
    if (!process.connected || updateAdmissionClosed || !startupClear() || updateWorkPending()) {
      process.send?.({ type: "cc-update-drain-result", id: request.id, accepted: false });
      return;
    }
    // Close ingress and worker admission in this tick. A fast drain still waits for the IPC flush.
    updateAdmissionClosed = true;
    updateLeaders = [...leaders.values()];
    let acknowledge!: (confirmed: boolean) => void;
    updateAcknowledged = new Promise((resolve) => { acknowledge = resolve; });
    shutdown("update install");
    try {
      process.send?.({ type: "cc-update-drain-result", id: request.id, accepted: true }, (error) => {
        acknowledge(!error);
      });
    } catch { acknowledge(false); }
  });
}

export async function drainUpdateLeaders(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const acknowledged = await Promise.race([updateAcknowledged, new Promise<false>((done) => { timer = setTimeout(() => done(false), 5_000); })]);
    if (!acknowledged) return false;
  } finally { clearTimeout(timer); }
  const deadline = Date.now() + 115_000;
  while (Date.now() < deadline) {
    try {
      const states = updateLeaders.map((leader) => leader.process?.());
      if (states.some((state) => !state || state.killFailed || typeof state.running !== "boolean")) return false;
      if (states.every((state) => state && !state.running)) return true;
    } catch { return false; }
    await new Promise((done) => setTimeout(done, 50));
  }
  return false;
}
