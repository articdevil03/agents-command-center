// Mutation rows for review round 1, block M2 (git name guard, preference settling, export labels, status wording, last-commit lookup).
// Each `from` text occurs exactly once in its target. The two diff-tree flags (--no-relative, --no-renames) are defensive: Git's plumbing ignores
// diff.relative and detects no renames, so no test can fail on them and they have no row.
const GIT = "server/main/fixed-task-actions.ts", PREFS = "public/app/01-markdown-state.js", SCAN = "scripts/export-public/scan.mjs", EXPORT = "scripts/export-public.mjs";
export const afRound2MiscMutations = [
  ["af2-git-staged-names-repository-relative", GIT, '"--cached", "--no-relative"', '"--cached"'],
  ["af2-git-staged-names-both-sides-of-rename", GIT, '"--no-relative", "--no-renames", "--name-only"', '"--no-relative", "--name-only"'],
  ["af2-prefs-older-request-settled", PREFS, "for (; hit; hit = hit.previous) hit.settled = true;", "for (; hit; hit = hit.previous) hit.settled = false;"],
  ["af2-prefs-rollback-skips-settled", PREFS, "while (back?.failed || back?.settled)", "while (back?.failed)"],
  ["af2-scan-config-name-label", SCAN, "forbidden entry ${shown} (config seed allow-list)", "forbidden entry ${path} (config seed allow-list)"],
  ["af2-scan-forbidden-entry-label", SCAN, "refusing packaged scan: forbidden entry ${shown}", "refusing packaged scan: forbidden entry ${rel}"],
  ["af2-scan-link-label", SCAN, "refusing packaged scan: ${shown} is a link", "refusing packaged scan: ${rel} is a link"],
  ["af2-scan-filesystem-error-label", SCAN, "throw error?.exitCode ? error : fsRefusal(error, label);", "throw error;"],
  ["af2-export-unexpected-error-withheld", EXPORT, "fail(error?.exitCode ?? 2, error?.exitCode ? error.message : unexpected(error))", "fail(error?.exitCode ?? 2, error.message)"],
  ["af2-export-target-label", EXPORT, "${shownTarget} is not empty", "${target} is not empty"],
  ["af2-export-link-entry-label", EXPORT, "refusing to export: ${safeName(path, files.length, patterns)} is not a plain file", "refusing to export: ${path} is not a plain file"],
  ["af2-needs-you-retry-predicate", "public/app/09-needs-you-stopping.js", "function uncertainCanRetry(row) { return Boolean(row.runId); }", "function uncertainCanRetry(row) { return true; }"],
  ["af2-status-line-uses-card-predicate", "public/app/06a-tab-status.js", "recovery === 0 ? `Needs you has ${uncertainActionsLine(cards)}`", 'recovery === 0 ? "Needs you has Try again and Release"'],
  ["af2-changes-failed-log-is-unavailable", "server/changes.ts", 'let lastCommit: LastCommit | "unavailable" = "unavailable";', "let lastCommit: LastCommit | null = null;"],
  ["af2-changes-unborn-from-status-header", "server/changes.ts", "if (/^## (?:No commits yet on|Initial commit on) /.test(status.stdout)) return { ...parsed, lastCommit: null };", "if (false) return { ...parsed, lastCommit: null };"],
  ["af2-panel-says-unavailable", "public/app/08a-sidebar-details.js", 'changes.lastCommit === "unavailable" ? "Last commit unavailable right now" : ', ""],
];
export const afRound2MiscCatches = {
  "af2-git-staged-names-repository-relative": "test/af-shipping.test.ts",
  "af2-git-staged-names-both-sides-of-rename": "test/af-shipping.test.ts",
  "af2-prefs-older-request-settled": "test/af-prefs-server.test.ts",
  "af2-prefs-rollback-skips-settled": "test/af-prefs-server.test.ts",
  "af2-scan-config-name-label": "test/pack29-leak-scan.test.ts",
  "af2-scan-forbidden-entry-label": "test/pack29-leak-scan.test.ts",
  "af2-scan-link-label": "test/pack29-leak-scan.test.ts",
  "af2-scan-filesystem-error-label": "test/pack29-leak-scan.test.ts",
  "af2-export-unexpected-error-withheld": "test/export-public.test.ts",
  "af2-export-target-label": "test/export-public.test.ts",
  "af2-export-link-entry-label": "test/export-public.test.ts",
  "af2-needs-you-retry-predicate": "test/af-page-truth.test.ts",
  "af2-status-line-uses-card-predicate": "test/af-page-truth.test.ts",
  "af2-changes-failed-log-is-unavailable": "test/changes.test.ts",
  "af2-changes-unborn-from-status-header": "test/changes.test.ts",
  "af2-panel-says-unavailable": "test/af-git-panel.test.ts",
};
