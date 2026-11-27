export const packAFix15Mutations = [
  ["ccpa-fix15-open-batch", "server/main/fixed-task-launch.ts",
    'batch: action.kind === "fix" ? openFixFindings(task).map((f) => f.id) : []',
    'batch: action.kind === "fix" ? task.findings.filter((f) => f.real && task.triage[f.id]?.outcome === "FIX" && !task.reviews.some((r) => r.resolved.includes(f.id))).map((f) => f.id) : []'],
  ["ccpa-fix15-empty-commit", "server/main/fixed-task-actions.ts",
    'const emptyCommit = action.kind === "commit" && !pending;',
    'const emptyCommit = false;'],
];
export function packAFix15Repoint(row) {
  if (!["ccpa-fct-batch-gate", "fct-batch-gate", "fct-fix-gate", "fcx-checkpoint-verification", "p26r2c-git-after-add-hash", "fct-evidence-gate"].includes(row[0])) return row;
  const next = [...row];
  next[2] = next[2]
    .replace('"Fix every accepted finding in one sequential batch."', '`Fix every accepted finding in one sequential batch. Open ids: ${findingIds(fixes.map((f) => f.id))}. Batch ids: ${findingIds(execution.batch)}.`')
    .replace('task.findings.filter((f) => f.real && task.triage[f.id]?.outcome === "FIX" && !task.reviews.some((r) => r.resolved.includes(f.id) && accepted(task, r.executionId) && clean(task, r))).slice(0, 10).map((f) => f.id).join(", ")', 'findingIds(openFixFindings(task).map((f) => f.id))')
    .replace('hash === before || !committed.length', 'hash === before || (!emptyCommit && !committed.length)')
    .replace('await run("add", "--", ...owned);', 'if (!emptyCommit) await run("add", "--", ...owned);')
    .replace('"A fresh follow-up must verify the accepted batch"', '`A fresh follow-up must verify the accepted batch. Finding ${findingId}: ${!fix ? "no verified fix batch at the current revision lists it" : next.triage[findingId]?.outcome !== "FIX" ? "it is not triaged FIX" : "the review seat does not match"}.`');
  if (row[0] === "p26r2c-git-after-add-hash") next[3] = next[3].replace('await run("add", "--", ...owned);', 'if (!emptyCommit) await run("add", "--", ...owned);');
  return next;
}
