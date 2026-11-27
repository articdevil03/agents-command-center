// Temp-leak guards (the shared test-root cleanup and the private-temp run guard). Each row is [name, file, from, to]: `from` is found exactly once and the
// catching test (catch-map.json) must fail on a real assertion.
const OWNED = "test/owned-root.ts", ISO = "test/pack-b-isolation.ts", GUARD = "scripts/test-temp-guard.mjs";
export const tempLeakMutations = [
  ["cctl-exit-fallback", OWNED, 'process.on("exit", () => { removeOwnedRoot(root, owned, prefix, parent, attempts); });', 'process.on("exit", () => { /* skipped */ });'],
  ["cctl-borrowed-root", OWNED, "if (!owned) return true;", "/* borrowed check removed */"],
  ["cctl-not-ours-prefix", OWNED, "!basename(root).startsWith(prefix) ||", "false ||"],
  ["cctl-not-ours-parent", OWNED, "resolve(dirname(root)).toLowerCase() !== resolve(parent).toLowerCase()", "false"],
  ["cctl-link-refusal", OWNED, "if (link) return", "if (false) return"],
  ["cctl-link-recursion", OWNED, "if (info.isDirectory()) { const inner = firstLink(file); if (inner) return inner; }", "/* no recursion */"],
  ["cctl-retry", OWNED, "return removeWithRetry(root, attempts);", "return removeWithRetry(root, 1);"],
  ["cctl-report-exit-code", OWNED, "if (Number(process.exitCode ?? 0) === 0) process.exitCode = 1;", "/* silent */"],
  ["cctl-isolation-exit-registration", ISO, "removeOwnedRootAtExit(root, owned, ROOT_PREFIX, parent);", "/* no exit fallback */"],
  ["cctl-isolation-after-pass", ISO, 'if (!removeOwnedRoot(root, owned, ROOT_PREFIX, parent)) throw new Error("Test data root was not removed");', "void 0;"],
  ["cctl-isolation-owned", ISO, "const owned = borrowed === null;", "const owned = true;"],
  ["cctl-guard-env-all", GUARD, "const env = { ...process.env, TEMP: privateRoot, TMP: privateRoot, TMPDIR: privateRoot };", "const env = { ...process.env };"],
  ["cctl-guard-env-tmpdir", GUARD, ", TMPDIR: privateRoot };", " };"],
  ["cctl-guard-env-temp", GUARD, "TEMP: privateRoot, TMP: privateRoot", "TMP: privateRoot"],
  ["cctl-guard-enumerate", GUARD, "return readdirSync(privateRoot).filter((name) => !isForeignToolEntry(name)).map((name) => join(privateRoot, name));", "return [];"],
  ["cctl-guard-prefix-scan", GUARD, ".filter((name) => !isForeignToolEntry(name))", '.filter((name) => name.startsWith("cc-") && !isForeignToolEntry(name))'],
  ["cctl-guard-status-setter", GUARD, "      leakCode = 1;\n      console.error(`TEST_TEMP_LEAK", "      console.error(`TEST_TEMP_LEAK"],
  ["cctl-guard-mask-child", GUARD, "process.exitCode = code || leakCode;", "process.exitCode = leakCode;"],
  ["cctl-guard-foreign-widened", GUARD, "/^chrome_chrome_Unpacker_BeginUnzipping\\d+_\\d+$/", "/^chrome_/"],
  ["cctl-guard-foreign-cache", GUARD, "/^node-compile-cache$/,", "/^no-such-entry/,"],
  ["cctl-guard-no-remove", GUARD, "if (!removeWithRetry(privateRoot)) {", "if (false) {"],
  ["cctl-guard-hook-status", "scripts/live-data-guard.mjs", "return guardCode || code || leakCode;", "return guardCode || code;"],
  ["cctl-guard-quiescence-skipped", GUARD, "const { late } = await waitForQuiescence(privateRoot, quiescence);", "const late = [];"],
  ["cctl-guard-quiet-window", GUARD, "export const QUIESCENCE = { quietMs: 2000,", "export const QUIESCENCE = { quietMs: 200,"],
  ["cctl-guard-late-report", GUARD, 'if (late.length) console.error(`TEST_TEMP_LATE', 'if (false) console.error(`TEST_TEMP_LATE'],
  ["cctl-guard-exact-cache", GUARD, "/^node-compile-cache$/", "/^node-compile-cache/"],
  ["cctl-guard-exact-unpacker", GUARD, "BeginUnzipping\\d+_\\d+$/", "BeginUnzipping\\d+_\\d+/"],
  ["cctl-guard-exact-fetcher", GUARD, "url_fetcher_\\d+_\\d+$/", "url_fetcher_\\d+_\\d+/"],
  ["cctl-scratch-cleanup-on-failure", "test/temp-root.ts", "catch (error) { removeWithRetry(folder); throw error; }", "catch (error) { throw error; }"],
  ["cctl-scratch-call-site", "test/round2-tabs-projects.test.ts", "allocateScratch();", 'realpathSync(mkdtempSync(path.join(tmpdir(), "cc-scratch-")));'],
  ["cctl-isolation-marker-ignored", ISO, "const marked = !inherited && previousOwner ?", "const marked = false && previousOwner ?"],
  ["cctl-isolation-marker-set", ISO, "process.env[OWNER_ROOT] = root;", "void 0;"],
  ["cctl-isolation-env-kept", ISO, "after(() => {", "after(() => {\n  delete process.env.CC_DATA_DIR; delete process.env.CC_TEST_FORCE_PACKAGED;"],
  ["cctl-owned-inside-temp", OWNED, 'if (!within || within === ".." || within.startsWith("..\\\\") || within.startsWith("../") || isAbsolute(within)) return null;', "void within;"],
  ["cctl-owned-canonical", OWNED, "try { real = realpathSync.native(resolve(path)); base = realpathSync.native(resolve(temp)); }", "try { real = resolve(path); base = resolve(temp); }"],
];
const REGISTRY_ROWS = new Set(["cctl-isolation-env-kept"]);
const catchingTest = (file, name) => REGISTRY_ROWS.has(name) ? "test/temp-leak-registry.test.ts" : file.startsWith("scripts/test-temp-guard") || file === "scripts/live-data-guard.mjs" ? "test/temp-leak-guard.test.ts"
  : file === "test/temp-root.ts" || file === "test/round2-tabs-projects.test.ts" ? "test/temp-leak-scratch.test.ts" : "test/temp-leak-lifecycle.test.ts";
export const tempLeakCatchMap = Object.fromEntries(tempLeakMutations.map(([name, file]) => [name, catchingTest(file, name)]));
