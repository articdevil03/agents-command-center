import { CLAUDE_PROCESS_TOOLS, claudeCrewRefusal, type CrewPolicyReader } from "./crew-policy.ts";
import { planRefusesTool } from "../leader-common/plan-tools.ts";
import type { Options, McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { resolve, isAbsolute, relative } from "node:path";
import { permissionModeForSdk, type PermissionMode } from "../settings.ts";
import { isInsideFolder, leaderChildEnv, spawnTrackedClaude, USER_DENIED, type AskApproval } from "../leader-common.ts";
const QUESTION_UNAVAILABLE = "Questions cannot be answered here. Decide yourself, state your assumption in the reply, and continue.";

export type LeaderOptions = {
  env: NodeJS.ProcessEnv;
  cwd: string;
  additionalDirectories?: Options["additionalDirectories"];
  model: string;
  permissionMode: "default" | "acceptEdits" | "plan" | "bypassPermissions";
  allowDangerouslySkipPermissions: true;
  includePartialMessages: true;
  settingSources: ["user", "project", "local"];
  pathToClaudeCodeExecutable?: string;
  spawnClaudeCodeProcess?: Options["spawnClaudeCodeProcess"];
  extraArgs?: Record<string, string | null>;
  mcpServers?: Record<string, McpServerConfig>;
  allowedTools?: string[];
  disallowedTools?: string[];
  hooks: Options["hooks"];
  canUseTool: Options["canUseTool"];
};

// The leader's own in-process tools (see server/leader-tools.ts).
export type LeaderTools = { mcpServers: Record<string, McpServerConfig>; allowedTools: string[] };

// The streaming leader uses these SDK options.
// Its child may not inherit the app's private data root.
// advisor: the Claude model passed as --advisor; it is read when the session starts and only with the native CLI.
export type LeaderSettings = { model: string; effort: string; advisor?: string };
// holdsPlan: the tab is meant to be in Plan. An approved ExitPlanMode puts the live session back in its earlier mode (edits allowed), which must not read as "the user allowed edits".
export function buildLeaderOptions(seat: LeaderSettings, tabFolder: string, cliPath: string | null, tools?: LeaderTools, mode: PermissionMode = "accept", ask: AskApproval = async () => false, savedAsks: () => boolean = () => false, observeMode: (mode: string) => void = () => {}, holdsPlan: () => boolean = () => mode === "plan", vaultPath: string | null = null, currentMode: () => PermissionMode = () => mode, crewOnly: CrewPolicyReader = () => true): LeaderOptions {
  // The path is resolved once but used for every tab: an executable inside this tab's folder is a planted one.
  if (cliPath && isInsideFolder(cliPath, tabFolder)) throw new Error(`The Claude CLI (${cliPath}) lies inside the tab folder (${tabFolder}); refusing to start it from there.`);
  const approve: AskApproval = async (tool, input, signal) => {
    try { return !signal?.aborted && await ask(tool, input, signal) && !signal?.aborted; }
    catch { return false; }
  };
  const effectiveMode = (): PermissionMode => savedAsks() ? "ask" : holdsPlan() ? "plan" : currentMode();
  // Ignore special characters belonging to either allowed root, but ask for ambiguous filenames below it.
  const allowedRoots = [tabFolder, vaultPath].filter((root): root is string => !!root);
  const expandsOutside = (value: string): boolean => {
    const text = value.trim();
    const root = isAbsolute(text) ? allowedRoots.find((root) => isInsideFolder(resolve(text), root)) : undefined;
    return /^~/.test(text) || /[%$]/.test(root ? relative(root, resolve(text)) : text);
  };
  const safeLocalTool = (tool: string, input: Record<string, unknown>): boolean => {
    if (!["Read", "Glob", "Grep", "LS", "Edit", "MultiEdit", "Write", "NotebookEdit"].includes(tool)) return tools?.allowedTools.includes(tool) ?? false;
    const pattern = typeof input.pattern === "string" ? input.pattern.trim() : "";
    if (tool === "Glob" && (isAbsolute(pattern) || pattern.split(/[\\/]/).includes("..") || expandsOutside(pattern))) return false;
    const value = input.file_path ?? input.notebook_path ?? input.path ?? ".";
    if (typeof value !== "string") return false;
    const path = value.trim();
    return !expandsOutside(value) && allowedRoots.some((root) => isInsideFolder(resolve(tabFolder, path), root));
  };
  // Built-ins that run nothing and touch no file.
  const harmless = new Set(["TodoWrite", "Task", "Agent", "Skill", "ToolSearch", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "TaskOutput", "TodoRead", "KillShell", "ListMcpResources"]);
  // The CLI's own prompts (sensitive files, the user's ask rules) arrive in canUseTool: only these never need a card there.
  const needsNoCard = (tool: string): boolean => harmless.has(tool) || (tools?.allowedTools.includes(tool) ?? false);
  const refusal = (tool: string, input: Record<string, unknown>): string | null => {
    if (tool === "AskUserQuestion") return QUESTION_UNAVAILABLE;
    const crewDenied = claudeCrewRefusal(tool, crewOnly, tools?.allowedTools);
    if (crewDenied) return crewDenied;
    return null;
  };
  const needsApproval = (tool: string, input: Record<string, unknown>): boolean => {
    const effective = effectiveMode();
    if (effective === "bypass") return false;
    // Crew tools enforce their own app policy at their entry points.
    if (needsNoCard(tool)) return false;
    const readOnly = ["Read", "Glob", "Grep", "LS"].includes(tool);
    if (readOnly && safeLocalTool(tool, input)) return false;
    return effective !== "accept" || !safeLocalTool(tool, input);
  };
  const options: LeaderOptions = {
    ...(crewOnly() ? { disallowedTools: [...CLAUDE_PROCESS_TOOLS] } : {}),
    env: leaderChildEnv(),
    cwd: tabFolder,
    ...(vaultPath ? { additionalDirectories: [vaultPath] } : {}),
    model: seat.model,
    permissionMode: permissionModeForSdk(mode),
    // Without this the SDK refuses a live switch to bypassPermissions on a running
    // session. It changes nothing at start: the mode above still decides that.
    allowDangerouslySkipPermissions: true,
    includePartialMessages: true,
    settingSources: ["user", "project", "local"],
    hooks: { PreToolUse: [{ timeout: 86400, hooks: [async (event, _id, context) => {
      try {
      if (event.hook_event_name !== "PreToolUse") return {};
      // This SDK hook has no agent identifier: preserve its observed live mode.
      if (event.permission_mode) observeMode(event.permission_mode);
      const crewDenied = event.tool_name === "AskUserQuestion" ? QUESTION_UNAVAILABLE : claudeCrewRefusal(event.tool_name, crewOnly, tools?.allowedTools);
      if (crewDenied) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: crewDenied } };
      // The CLI enforces its live Plan mode, including the existing local Save path.
      if (holdsPlan() && event.permission_mode === "plan") return {};
      if (holdsPlan() && !planRefusesTool(event.tool_name)) return {};
      const denied = refusal(event.tool_name, event.tool_input as Record<string, unknown>);
      if (denied) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: denied } };
      const input = event.tool_input as Record<string, unknown>;
      if (!needsApproval(event.tool_name, input) && !(effectiveMode() !== "bypass" && event.permission_mode === "default" && planRefusesTool(event.tool_name))) return {};
      const allow = await approve(event.tool_name, input, context.signal);
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: allow ? "allow" : "deny", ...(allow ? {} : { permissionDecisionReason: USER_DENIED }) } };
      } catch { return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: USER_DENIED } }; }
    }] }] },
    // There is no screen for a question: "Allow" would hand the model an empty answer. Say so, as the Codex and OpenCode leaders do.
    canUseTool: async (tool, input, context) => {
      try {
        const denied = refusal(tool, input);
        if (denied) return { behavior: "deny", message: denied };
        return (!context.signal?.aborted && (needsNoCard(tool) || await approve(tool, input, context.signal)))
          ? { behavior: "allow", updatedInput: input }
          : { behavior: "deny", message: USER_DENIED };
      } catch { return { behavior: "deny", message: USER_DENIED }; }
    },
  };
  // The SDK's own spawn kills only claude.exe on abort; this one tracks and kills the whole tree (background shells, MCP servers).
  options.spawnClaudeCodeProcess = spawnTrackedClaude;
  if (cliPath) {
    options.pathToClaudeCodeExecutable = cliPath;
    // replay-user-messages: the CLI echoes each message we give it the moment it starts on it, which is how a steer is told apart from a message that waits for the next turn (probed 2026-10-16).
    options.extraArgs = { effort: seat.effort, ...(seat.advisor ? { advisor: seat.advisor } : {}), "replay-user-messages": null };
  }
  if (tools) {
    options.mcpServers = tools.mcpServers;
    // Keep crew tools pre-allowed. Any SDK prompt that still reaches this
    // headless leader is answered through canUseTool's browser approval flow.
    options.allowedTools = tools.allowedTools;
  }
  return options;
}

