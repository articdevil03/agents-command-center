// Mutation rows for review round 3 (installer failure messages and the named pattern list). Not registered here: the leader registers this file.
// Each `from` text occurs exactly once in its target.
const DIST = "scripts/dist-installer.mjs";
export const afRound2cMutations = [
  ["af4-installer-stale-lock-refusal", DIST, 'if (error?.code === "EEXIST") throw', 'if (false) throw'],
  ["af4-installer-publish-step-wrapped", DIST, "if (error?.syscall && !error.exitCode) throw Object.assign(", "if (false) throw Object.assign("],
  ["af4-installer-named-list-must-load", DIST, "if (process.env.CC_EXPORT_PATTERNS !== undefined) return loadPatterns(", "if (false) return loadPatterns("],
  ["af4-installer-failure-keeps-step", DIST, "installer build stopped in step", "installer build stopped"],
  ["af4-installer-failure-keeps-syscall", DIST, "${error.syscall ? ` during ${error.syscall}` : \"\"}", ""],
  ["af4-installer-step-tagged", DIST, "} catch (error) { throw tag(error, step); }", "} catch (error) { throw error; }"],
];
export const afRound2cCatches = {
  "af4-installer-stale-lock-refusal": "test/audit-p9-packaging.test.ts",
  "af4-installer-publish-step-wrapped": "test/audit-p9-packaging.test.ts",
  "af4-installer-named-list-must-load": "test/audit-p9-packaging.test.ts",
  "af4-installer-failure-keeps-step": "test/audit-p9-packaging.test.ts",
  "af4-installer-failure-keeps-syscall": "test/audit-p9-packaging.test.ts",
  "af4-installer-step-tagged": "test/audit-p9-packaging.test.ts",
};
