export const packAFix14Mutations = [
  ["ccpa-fix14-off-hold", "server/fixed-crew/task-plan.ts",
    'const verificationRequired = gateOn(current.policySnapshot, "verified-execution") && gateOn(current.policySnapshot, "current-evidence");',
    'const verificationRequired = true;'],
  ["ccpa-fix14-process-end", "server/fixed-crew/task-plan.ts",
    '|| run.processEnd !== "confirmed" || verificationRequired',
    '|| verificationRequired'],
];

export function packAFix14Repoint(row) {
  if (row[0] !== "p26r4-finish-results") return row;
  const next = [...row];
  next[2] = next[2].replace('if (task.executions.some((run) => run.status === "success" && !run.verified))',
    'if (task.executions.some((run) => run.status === "success" && !run.verified) && !gateAllows(task, "current-evidence", "Evidence must be successful, ended and current", "complete", hooks))');
  return next;
}
