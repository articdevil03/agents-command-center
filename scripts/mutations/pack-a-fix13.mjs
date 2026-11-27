export const packAFix13Mutations = [
  ["ccpa-fix13-plan-hold", "server/fixed-crew/task-plan.ts",
    '  if (unsettled.length) throw new Error(`Reconcile executions before revising the plan. ${executionRecoveryText(unsettled)}`);',
    '  // Unsettled run hold removed.'],
  ["ccpa-fix13-check-reason", "server/main/fixed-task-tools.ts",
    'throw new Error(`Check verification requires checkName or checkNames from plan.checks; received checkName=${JSON.stringify(checkName)}.`)',
    'throw new Error("Unknown required check")'],
];

export function packAFix13Repoint(row) {
  const next = [...row];
  if (row[0] === "p26r4-finish-results") {
    next[2] = next[2].replaceAll('"Unresolved or unverified task execution."', (_, offset) =>
      offset === row[2].indexOf('"Unresolved or unverified task execution."')
        ? '`Unresolved or unverified task execution. ${executionRecoveryText(task.executions.filter((run) => ["reserved", "running", "interrupted"].includes(run.status) || run.processEnd !== "confirmed"))}`'
        : '`Unresolved or unverified task execution. ${executionRecoveryText(task.executions.filter((run) => run.status === "success" && !run.verified))}`');
  }
  if (row[0] === "fct-fix-gate") next[2] = next[2].replace('"Finish the accepted fixes before shipping."',
    "`Finish the accepted fixes before shipping. Open FIX ids: ${task.findings.filter((f) => f.real && task.triage[f.id]?.outcome === \"FIX\" && !task.reviews.some((r) => r.resolved.includes(f.id) && accepted(task, r.executionId) && clean(task, r))).slice(0, 10).map((f) => f.id).join(\", \")}. A fresh fix review or final review must list each id it verified as fixed in resolved, backed by a verified fix batch at this revision; otherwise it stays open. Only findings not yet triaged may receive a Planner PASS.`");
  if (row[0] === "fct-evidence-gate") next[2] = next[2].replace('"Duplicate or mismatched finding"',
    '`Duplicate or mismatched finding: findings[${finding.id}].id must be unique and executionId must be ${execution.id}`');
  return next;
}
