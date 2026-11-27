// Mutation rows for the plan/revision audit fixes (findings 7, 8, 9). Each `from` text occurs exactly once in its target.
export const afPlanMutations = [
  ["ccaf-d1-null-prototype-fingerprint", "server/fixed-crew/task-revision.ts",
    "const files: Record<string, string> = Object.create(null);",
    "const files: Record<string, string> = {};"],
  ["ccaf-d2-block-overlap-ancestor", "server/fixed-crew/plan-schema.ts",
    'a.slice(0, b.length).join("/") === b.join("/") || b.slice(0, a.length).join("/") === a.join("/")',
    'a.join("/") === b.join("/")'],
  ["ccaf-d2-block-overlap-case", "server/fixed-crew/plan-schema.ts",
    "p.split(\"/\").map((part) => part.toLowerCase())",
    "p.split(\"/\").map((part) => part)"],
  ["ccaf-d3-current-plan-check-membership", "server/fixed-crew/task-types.ts",
    "executions.get(c.executionId)!.planVersion === raw.planVersion && !raw.plan.checks.includes(c.name)",
    "false"],
];
export const afPlanCatches = {
  "ccaf-d1-null-prototype-fingerprint": "test/af-revision.test.ts",
  "ccaf-d2-block-overlap-ancestor": "test/af-revision.test.ts",
  "ccaf-d2-block-overlap-case": "test/af-revision.test.ts",
  "ccaf-d3-current-plan-check-membership": "test/af-revision.test.ts",
};
