// Mutation rows for the shipping audit fixes (findings 3 and 10). Each `from` text occurs exactly once in its target.
export const afShippingMutations = [
  ["ccaf-b1-repository-relative-ownership", "server/main/fixed-task-actions.ts",
    'name === prefix + p || name.startsWith(prefix + p + "/")',
    'name === p || name.startsWith(p + "/")'],
  ["ccaf-b2-branch-before-index-change", "server/main/fixed-task-actions.ts",
    "if (await currentBranch() !== approvedBranch) throw branchError();",
    "if (false) throw branchError();"],
  ["ccaf-b3-branch-before-commit", "server/main/fixed-task-actions.ts",
    "if (await currentBranch() !== approvedBranch) { branchDrifted = true; throw branchError(); }",
    "if (false) { branchDrifted = true; throw branchError(); }"],
  ["ccaf-b4-branch-drift-recovery-base", "server/main/fixed-task-actions.ts",
    "now !== before && !branchDrifted",
    "now !== before"],
];
export const afShippingCatches = {
  "ccaf-b1-repository-relative-ownership": "test/af-shipping.test.ts",
  "ccaf-b2-branch-before-index-change": "test/af-shipping.test.ts",
  "ccaf-b3-branch-before-commit": "test/af-shipping.test.ts",
  "ccaf-b4-branch-drift-recovery-base": "test/af-shipping.test.ts",
};
