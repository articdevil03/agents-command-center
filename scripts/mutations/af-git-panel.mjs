// Mutation rows for the Git panel audit fixes (findings 13 and 14). Each `from` text occurs exactly once in its target.
export const afGitPanelMutations = [
  ["ccaf-e1-failed-status-is-not-repo", "server/changes.ts",
    "if (status.code !== 0) return null;",
    "if (status.code !== 0) return { ...NOT_A_REPO };"],
  ["ccaf-e2-non-repo-needs-git-evidence", "server/changes.ts",
    "if (status.code === 128 && /not a git repository/i.test(status.stderr)) return { ...NOT_A_REPO };",
    "if (status.code === 128) return { ...NOT_A_REPO };"],
  ["ccaf-e3-malformed-count-is-ignored", "server/changes.ts",
    "else return null;",
    "else continue;"],
  ["ccaf-e4-gone-upstream-is-present", "server/changes.ts",
    'const upstream: Upstream = tracking < 0 ? "none" : gone ? "gone" : "present";',
    'const upstream: Upstream = tracking < 0 ? "none" : "present";'],
  ["ccaf-e5-initial-unknown-becomes-empty-repo", "server/main/broadcast.ts",
    "changes: changesByTab.get(tab.id) ?? null,",
    'changes: changesByTab.get(tab.id) ?? { repo: false, branch: null, ahead: 0, behind: 0, upstream: "none", lastCommit: null, uncommittedFiles: [] },'],
  ["ccaf-e6-missing-upstream-says-up-to-date", "public/app/08a-sidebar-details.js",
    'if (changes.upstream !== "present") return { text: "Remote status unavailable", ok: false };',
    ""],
];
export const afGitPanelCatches = {
  "ccaf-e1-failed-status-is-not-repo": "test/af-git-panel.test.ts",
  "ccaf-e2-non-repo-needs-git-evidence": "test/af-git-panel.test.ts",
  "ccaf-e3-malformed-count-is-ignored": "test/af-git-panel.test.ts",
  "ccaf-e4-gone-upstream-is-present": "test/af-git-panel.test.ts",
  "ccaf-e5-initial-unknown-becomes-empty-repo": "test/af-git-panel.test.ts",
  "ccaf-e6-missing-upstream-says-up-to-date": "test/af-git-panel.test.ts",
};
