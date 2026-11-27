import { BROWSER_SCRATCH_INSTRUCTIONS, SCRATCH_FOLDERS } from "../fixed-crew/task-scratch.ts";
import { SHIPPING_GUIDANCE } from "../fixed-crew/task-shipping.ts";
import type { WorkspaceTab } from "../config.ts";
import { fixedMembers } from "../fixed-crew/runtime.ts";
import { defaultPolicy } from "../workflow-gates/policy.ts";
import { createGateStore } from "../workflow-gates/store.ts";
import { gateOn, enforcedPolicy, type GatePolicy } from "../workflow-gates/policy.ts";

export type CrewPolicyReader = () => boolean;
export const CREW_ONLY_OFF_NOTICE = "Crew-only is OFF: the Leader may run workers directly; they may be untracked";
export const CREW_ONLY_REFUSAL = "Crew-only is ON. Use the app crew tools to run workers. General shell, subagent and unknown tools are blocked. This does not prevent arbitrary scripts or external MCP side effects.";
export const CREW_UNSUPPORTED = "Crew-only is ON, but this adapter has no proven shell and subagent restriction. Choose Claude or OpenCode as the Leader, or switch Crew-only OFF in Settings > Gates. These restrictions do not prevent arbitrary scripts or external MCP side effects.";

// Read the effective tab policy at every decision. Missing or unreadable settings fail closed.
export function crewOnlyOn(dataRoot: string, tabId: string): boolean {
  try {
    if (!dataRoot) return true;
    const read = createGateStore(dataRoot).read(tabId);
    return !read.available || gateOn(read.policy, "crew-only");
  } catch { return true; }
}
export function assertCrewAdapter(kind: string, crewOnly: CrewPolicyReader): void {
  if (crewOnly() && !["claude", "opencode"].includes(kind)) throw new Error(CREW_UNSUPPORTED);
}
export const CLAUDE_PROCESS_TOOLS = ["Bash", "PowerShell", "Task", "Agent", "Skill", "TaskOutput", "KillShell", "BashOutput", "NotebookExecute", "Edit", "Write", "MultiEdit", "NotebookEdit"];
const LOCAL_TOOLS = new Set(["WebFetch", "WebSearch", "Read", "Glob", "Grep", "LS", "TodoWrite", "TodoRead", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "ToolSearch", "ListMcpResources", "ReadMcpResource", "EnterPlanMode", "ExitPlanMode"]);
export function claudeCrewRefusal(tool: string, crewOnly: CrewPolicyReader, crewTools: readonly string[] = []): string | null {
  return crewOnly() && !LOCAL_TOOLS.has(tool) && !(tool.startsWith("mcp__tab-crew__") && crewTools.includes(tool)) ? CREW_ONLY_REFUSAL : null;
}
export function gateFacts(policy: GatePolicy): string {
  return Object.entries(policy.gates).map(([id, on]) => `${id}=${on === false ? "OFF" : "ON"}`).join(", ");
}

// The gates told to the Leader come from the source each is enforced from: the task's saved snapshot for task gates, the live tab settings for crew-only.
export function appLeaderInstructions(tab: WorkspaceTab, dataRoot: string, snapshot?: GatePolicy): string {
  const policy = enforcedPolicy(snapshot, dataRoot ? createGateStore(dataRoot).read(tab.id).policy : defaultPolicy());
  const seats = fixedMembers(tab).map(({ slot, cli, model, effort }) => `${slot}: ${cli}/${model} (${effort})`).join("; ");
  return `App crew assignments for this tab: ${seats}. Unlisted seats are unassigned. The app assignments win over personal terminal rosters. Current gates: ${gateFacts(policy)}. When plan-required is ON, ask the assigned Planner for a saved plan before implementation; OFF permits an explicit Leader work record. Follow the app's Next step line. For visible rough work with leader-inspection ON: verify visualCheck, then the Leader still has to inspect the rough. Run and verify that inspection next. The Approve rough button appears after that. Only then ask for owner rough approval. Each fixed worker is assigned its own .command-center-scratch/<tabId>/<runId>/ inside the project. Tell visual-check workers to use their assigned ${SCRATCH_FOLDERS.evidence}/ for screenshots, ${SCRATCH_FOLDERS.browser}/ for browser profiles and ${SCRATCH_FOLDERS.temp}/ for scratch copies, and report the assigned project-relative evidence prefix. ${BROWSER_SCRATCH_INSTRUCTIONS} Never invent a screenshot directory in app data or user Temp. Classify risk by consequences and reach: payments, authentication, authorization, secrets, privacy and stored-data loss are high risk and need final review. Shared behavior needs consumer checks; unknown risk takes fuller review. With crew-only ON, use only app crew tools to launch workers. These restrictions do not prevent arbitrary scripts or external MCP side effects. ${SHIPPING_GUIDANCE}`;
}
