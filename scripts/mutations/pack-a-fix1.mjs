// Existing row identities follow their current production call sites.
export const packAFix1Repoints = {
  "p30-mode-before-patch": [
    "p30-mode-before-patch",
    "server/leader-opencode.ts",
    "const previous = mode; mode = next;\n    try {\n      await ready;\n      const patch = api(\"PATCH\", `/session/${sessionId}`, { permission: opencodeRules(effectiveMode(next), deps.vaultPath?.(), deps.crewOnly?.() ?? true) });\n      const own: Promise<void> = patch.then(() => {}, () => {}).then(() => { if (modePatch === own) modePatch = null; });\n      modePatch = own;\n      await patch;\n",
    "const previous = mode;\n    try {\n      await ready;\n      const patch = api(\"PATCH\", `/session/${sessionId}`, { permission: opencodeRules(effectiveMode(next), deps.vaultPath?.(), deps.crewOnly?.() ?? true) });\n      const own: Promise<void> = patch.then(() => {}, () => {}).then(() => { if (modePatch === own) modePatch = null; });\n      modePatch = own;\n      await patch; mode = next;\n"
  ],
  "p36-prompt-skips-mode-patch": [
    "p36-prompt-skips-mode-patch",
    "server/leader-opencode.ts",
    "    return afterModePatch(async () => {\n      await api(\"PATCH\", `/session/${sessionId}`, { permission: opencodeRules(effectiveMode(), deps.vaultPath?.(), (deps.crewOnly?.() ?? true)) });\n      return prompt(text, images);\n    }).then(() => {}, (error: Error) => {\n",
    "    return prompt(text, images).then(() => {}, (error: Error) => {\n"
  ],
  "fcx-historical-seat-setter": [
    "fcx-historical-seat-setter",
    "server/main/fixed-task-tools.ts",
    "for (const run of task?.executions ?? []) if (!seats[run.role] && task!.seats[run.role]) seats[run.role] = task!.seats[run.role];",
    "void task;"
  ],
  "b5-fixed-heavy-gate": [
    "b5-fixed-heavy-gate",
    "server/main/fixed-task-launch.ts",
    "export function assertHeavySlotFree(): void {\n  const tabIds = new Set(workspaces.projects.flatMap((p) => p.tabs).filter(isFixedTab).map((tab) => tab.id));\n  try { for (const name of readdirSync(join(dataRoot, \"executions\"))) if (/^[A-Za-z0-9_-]+\\.json$/.test(name)) tabIds.add(name.slice(0, -5)); }\n  catch (error) { if ((error as NodeJS.ErrnoException).code !== \"ENOENT\") throw error; }\n  for (const tabId of tabIds) {\n    const journal = executionJournal(dataRoot, tabId);\n    const released = (run: FixedExecution) => hasCurrentProcessRelease(tabId, run);\n    for (const execution of journal.executions) if (!released(execution)) assertExecutionEnded(execution);\n    if (journal.activeExecutionId && !journal.executions.some((run) => run.id === journal.activeExecutionId && released(run))) throw new Error(\"A fixed crew execution is already reserved.\");\n  }\n}",
    "export function assertHeavySlotFree(): void {}\n"
  ],
  "guard-pack12-steer-folder-busy-call-site": [
    "guard-pack12-steer-folder-busy-call-site",
    "server/main/leader-turn.ts",
    "  if (refuseIfFolderBusy(ws, message, \"chat\", location.tab.folder)) return;\n  // Steers carry raw owner text",
    "  // Steers carry raw owner text"
  ],
  "guard-approval-hook-registration": [
    "guard-approval-hook-registration",
    "server/leader/claude-options.ts",
    "    hooks: { PreToolUse: [{ timeout: 86400, hooks: [async (event, _id, context) => {\n      try {\n      if (event.hook_event_name !== \"PreToolUse\") return {};\n      // This SDK hook has no agent identifier: preserve its observed live mode.\n      if (event.permission_mode) observeMode(event.permission_mode);\n      const crewDenied = event.tool_name === \"AskUserQuestion\" ? QUESTION_UNAVAILABLE : claudeCrewRefusal(event.tool_name, crewOnly, tools?.allowedTools);\n      if (crewDenied) return { hookSpecificOutput: { hookEventName: \"PreToolUse\", permissionDecision: \"deny\", permissionDecisionReason: crewDenied } };\n      // The CLI enforces its live Plan mode, including the existing local Save path.\n      if (holdsPlan() && event.permission_mode === \"plan\") return {};\n      if (holdsPlan() && ![\"Edit\", \"MultiEdit\", \"Write\", \"NotebookEdit\", \"Bash\", \"PowerShell\"].includes(event.tool_name)) return {};\n      const denied = refusal(event.tool_name, event.tool_input as Record<string, unknown>);\n      if (denied) return { hookSpecificOutput: { hookEventName: \"PreToolUse\", permissionDecision: \"deny\", permissionDecisionReason: denied } };\n      const input = event.tool_input as Record<string, unknown>;\n      if (!needsApproval(event.tool_name, input) && !(effectiveMode() !== \"bypass\" && event.permission_mode === \"default\" && [\"Edit\", \"MultiEdit\", \"Write\", \"NotebookEdit\", \"Bash\", \"PowerShell\"].includes(event.tool_name))) return {};\n      const allow = await approve(event.tool_name, input, context.signal);\n      return { hookSpecificOutput: { hookEventName: \"PreToolUse\", permissionDecision: allow ? \"allow\" : \"deny\", ...(allow ? {} : { permissionDecisionReason: USER_DENIED }) } };\n      } catch { return { hookSpecificOutput: { hookEventName: \"PreToolUse\", permissionDecision: \"deny\", permissionDecisionReason: USER_DENIED } }; }\n    }] }] },\n    // There is no screen for a question: \"Allow\" would hand the model an empty answer. Say so, as the Codex and OpenCode leaders do.",
    ""
  ]
};
