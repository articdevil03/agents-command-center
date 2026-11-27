// Pack A post-final fix guards: one executed mutation per fix. Each target text is found exactly once.
export const packAFix4Mutations = [
  ["ccpa-fix4-store-preserve", "server/workflow-gates/store.ts", "const bytes = JSON.stringify(stored, null, 2) + \"\\n\";", "const bytes = JSON.stringify(settings, null, 2) + \"\\n\";"],
  ["ccpa-fix4-gate-source-policy", "server/workflow-gates/policy.ts", "for (const gate of LIVE_GATES) gates[gate] = live.gates[gate];", "void LIVE_GATES;"],
  ["ccpa-fix4-gate-source-badge", "server/main/task-gate-messages.ts", "const policy = enforcedPolicy(task?.policySnapshot, read.policy);", "const policy = task?.policySnapshot ?? read.policy;"],
  ["ccpa-fix4-gate-source-leader", "server/leader/crew-policy.ts", "const policy = enforcedPolicy(snapshot, dataRoot ? createGateStore(dataRoot).read(tab.id).policy : defaultPolicy());", "const policy = snapshot ?? (dataRoot ? createGateStore(dataRoot).read(tab.id).policy : defaultPolicy());"],
  ["ccpa-fix4-runner-repo-logs", "test/pack-a-runner.test.ts", "registryDir: () => runner.logsDir, sweepAtFirstWatch: false", "registryDir: () => repoLogs, sweepAtFirstWatch: false"],
  ["ccpa-fix5-blocked-task-snapshot", "server/main/task-policy-snapshot.ts", "try { return fixedTasks?.get(tabId)?.policySnapshot; } catch { return undefined; }", "return fixedTasks?.get(tabId)?.policySnapshot;"],
  ["ccpa-fix4-confirm-trailing-space", "public/app/05a-confirmations.js", "input.value.trimEnd() !== input.dataset.phrase;", "input.value !== input.dataset.phrase;"],
];
export const packAFix4CatchMap = {
  "ccpa-fix4-store-preserve": "test/pack-a-store-preserve.test.ts",
  "ccpa-fix4-gate-source-policy": "test/pack-a-gate-sources.test.ts",
  "ccpa-fix4-gate-source-badge": "test/pack-a-gate-sources.test.ts",
  "ccpa-fix4-gate-source-leader": "test/pack-a-gate-sources.test.ts",
  "ccpa-fix4-runner-repo-logs": "test/pack-a-runner.test.ts",
  "ccpa-fix4-confirm-trailing-space": "test/pack-a-ui-redraw.test.ts",
  "ccpa-fix5-blocked-task-snapshot": "test/pack-a-fix5-leader.test.ts",
};
