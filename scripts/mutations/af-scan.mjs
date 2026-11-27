// Mutation rows for finding 11 (the export scan must never print what it caught). Each row restores one leak class.
// Each `from` text occurs exactly once in scripts/export-public/scan.mjs.
const SCAN = "scripts/export-public/scan.mjs";
export const afScanMutations = [
  ["ccaf-i1-leak-pattern-text", SCAN,
    "kind: `pattern #${line}` });",
    "kind: `pattern #${line} matched \"${match[0]}\"` });"],
  ["ccaf-i2-leak-email-text", SCAN,
    "kind: \"built-in email address\" });",
    "kind: `built-in email address \"${match[0]}\"` });"],
  ["ccaf-i3-leak-profile-text", SCAN,
    "kind: \"built-in Windows user-profile path\" });",
    "kind: `built-in Windows user-profile path \"${match[0]}\"` });"],
  ["ccaf-i4-leak-file-name", SCAN,
    "findings(path, path, patterns, heuristics).length ?",
    "false ?"],
];
export const afScanCatches = {
  "ccaf-i1-leak-pattern-text": "test/export-public.test.ts",
  "ccaf-i2-leak-email-text": "test/export-public.test.ts",
  "ccaf-i3-leak-profile-text": "test/export-public.test.ts",
  "ccaf-i4-leak-file-name": "test/export-public.test.ts",
};
