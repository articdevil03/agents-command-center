export const packAFix12Mutations = [
  [
    "ccpa-fix12-review-check",
    "server/fixed-crew/plan-schema.ts",
    "  rejectReviewChecks(raw);",
    "  // admission refusal removed"
  ],
  [
    "ccpa-fix12-report-reason",
    "server/main/fixed-task-tools.ts",
    "if (report.plan !== null) throw new Error(\"Execution report plan must be null.\");\n  if (report.decisions.length) throw new Error(\"Execution report decisions must be []; only Planner triage may supply decisions.\");\n  if (!report.evidence.length) throw new Error(\"Execution report evidence must not be empty.\");",
    "if (report.plan !== null || report.decisions.length || !report.evidence.length) throw new Error(\"Expected bounded execution evidence.\");"
  ]
];

// Keep existing gate mutations aimed at the enriched refusal call sites.
export function packAFix12Repoint(row) {
  if (!["ccpa-fct-checks-gate", "fct-checks-gate", "p26r4-finish-checks"].includes(row[0])) return row;
  const next = [...row];
  next[2] = next[2].replace(/"required-checks", "([^"]+)"/, '"required-checks", requiredChecksRefusal(task, revision, "$1")');
  return next;
}
