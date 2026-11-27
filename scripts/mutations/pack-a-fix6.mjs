export const packAFix6Mutations = [
  ["ccpa-fix6-rough-next-step", "server/fixed-crew/task-gates.ts", "if (!roughApprovalReady(task)) requireGate(task, \"rough-approval\"", "if (false) requireGate(task, \"rough-approval\""],
  ["ccpa-fix6-task-output", "server/main/task-tool-output.ts", "if (JSON.stringify(full).length < 38_000) return full;", "if (JSON.stringify(full).length < 3_800_000) return full;"],
  ["ccpa-fix6-multiple-checks", "server/fixed-crew/task-transitions.ts", "for (const name of names) { const check: Check", "for (const name of names.slice(0, 1)) { const check: Check"],
  ["ccpa-fix6-approval-notice", "server/main/task-continuation.ts", "if (!token || activeLeaderTurns.has(tabId) || leaderNeedsVaultReplacement(tabId)", "if (token || activeLeaderTurns.has(tabId) || leaderNeedsVaultReplacement(tabId)"],
  ["ccpa-fix6-plan-refuses-card", "server/main/messages/settings.ts", "if (nextMode === \"plan\") denyLeaderApprovals(tabId);", "if (false) denyLeaderApprovals(tabId);"],
];
export const packAFix6CatchMap = {
  "ccpa-fix6-rough-next-step": "test/pack-a-fix6-rough.test.ts",
  "ccpa-fix6-task-output": "test/pack-a-fix6-server.test.ts",
  "ccpa-fix6-multiple-checks": "test/pack-a-fix6-server.test.ts",
  "ccpa-fix6-approval-notice": "test/pack-a-fix6-server.test.ts",
  "ccpa-fix6-plan-refuses-card": "test/pack-a-fix6-server.test.ts",
};

// Keep existing guard identities at the call sites this fix changed.
export function packAFix6Repoint(row) {
  const [name, file, from, to] = row;
  if (["ccpa-rough-on", "fct-rough-gate"].includes(name)) return [name, file,
    "if (needsRoughApproval(task, action)) {", "if (false) {"];
  if (["ccpa-crew-personal-roster", "ccpa-crew-missing-assignments"].includes(name)) {
    const update = (text) => text.replace("Classify risk by consequences", "Follow the app's Next step line. For visible rough work with leader-inspection ON: verify visualCheck, then inspect, then ask for owner rough approval. Classify risk by consequences");
    return [name, file, update(from), update(to)];
  }
  if (name === "fcbui-status-rough") return [name, file, from.replace('task.stage === "inspected"', "taskState.roughReady(task)"), to];
  if (name === "guard-pack6-mode-callback-checks-busy") return [name, file,
    '      if (leader.modeLocked?.() && !(refusePendingForPlan && leader === running && nextMode === "plan")) throw busy();\n', to];
  return row;
}
