// Mutation rows for review round 2 (items 6 and 9): installer and exporter output privacy, and the legacy-payload commit line.
// Each `from` text occurs exactly once in its target. Not registered here: the leader registers this file and af-repoints3.mjs.
const SCAN = "scripts/export-public/scan.mjs", EXPORT = "scripts/export-public.mjs", DIST = "scripts/dist-installer.mjs", PANEL = "public/app/08a-sidebar-details.js";
export const afRound2bMutations = [
  ["af3-panel-missing-commit-is-unavailable", PANEL, 'changes.lastCommit === null ? "No commit recorded"', 'changes.lastCommit == null ? "No commit recorded"'],
  ["af3-loader-read-error-code-only", SCAN, 'the pattern file cannot be read (${error?.code ?? "unknown"})', "the pattern file cannot be read (${error.message})"],
  ["af3-loader-missing-file-label", SCAN, 'refuse("refusing to export: the pattern file is missing; nothing is exported unscanned")', "refuse(`refusing to export: the pattern file is missing (${patternFile}); nothing is exported unscanned`)"],
  ["af3-export-target-label-full-rule", EXPORT, 'safeName(target, 0, patterns, "target folder");', 'safeName(target, 0, patterns, "target folder", false);'],
  ["af3-installer-config-uses-patterns", DIST, "assertConfigClean(app, patterns);", "assertConfigClean(app);"],
  ["af3-installer-default-patterns-loaded", DIST, "export function assertPackageClean(app, patterns = installerPatterns())", "export function assertPackageClean(app, patterns = [])"],
  ["af3-installer-top-level-label", DIST, 'names.map((name, position) => safeName(name, position, patterns, "entry"))', "names"],
  ["af3-installer-cleanup-entry-label", DIST, 'labelOf(entry, "cleanup entry")', "entry"],
];
export const afRound2bCatches = {
  "af3-panel-missing-commit-is-unavailable": "test/af-git-panel.test.ts",
  "af3-loader-read-error-code-only": "test/export-public.test.ts",
  "af3-loader-missing-file-label": "test/export-public.test.ts",
  "af3-export-target-label-full-rule": "test/export-public.test.ts",
  "af3-installer-config-uses-patterns": "test/audit-p9-packaging.test.ts",
  "af3-installer-default-patterns-loaded": "test/audit-p9-packaging.test.ts",
  "af3-installer-top-level-label": "test/audit-p9-packaging.test.ts",
  "af3-installer-cleanup-entry-label": "test/audit-p9-packaging.test.ts",
};
