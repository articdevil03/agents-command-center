// Mutation rows for the page truth fixes (findings 12 and 17: preference rollback, recovery wording). Each `from` text occurs exactly once in its target.
export const afPageMutations = [
  ["ccaf-g1-refusal-needs-newest-request", "public/app/01-markdown-state.js",
    "if (prefRequests.get(key) !== record) return false;",
    "if (false) return false;"],
  ["ccaf-g2-install-request-before-send", "public/app/01-markdown-state.js",
    "clientPrefOverrides.set(key, value); prefRequests.set(key, record);",
    "clientPrefOverrides.set(key, value);"],
  ["ccaf-g3-recovery-wording-uses-card-predicate", "public/app/09-needs-you-stopping.js",
    "run.runId === runId && recoveryNeedsYou(run))",
    "run.runId === runId)"],
];
export const afPageCatches = {
  "ccaf-g1-refusal-needs-newest-request": "test/af-prefs-server.test.ts",
  "ccaf-g2-install-request-before-send": "test/af-prefs-server.test.ts",
  "ccaf-g3-recovery-wording-uses-card-predicate": "test/af-page-truth.test.ts",
};
