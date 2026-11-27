import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scratchDir } from "./temp-root.ts";
import { isolationProblems } from "./live-data-imports.ts";

test("every test and helper isolates transitive data-root imports", () => {
  const result = isolationProblems(fileURLToPath(new URL("..", import.meta.url)));
  console.log(`Live-data isolation scanned=${result.scanned} checked=${result.checked}`);
  assert.ok(result.scanned > 0 && result.checked > 0, "scan must find test files and sensitive imports");
  assert.deepEqual(result.problems, [], `Unisolated imports: ${result.problems.join(", ")}`);
});

test("scan control finds a transitive violation and rejects an empty scan", () => {
  const root = scratchDir("b9-scan-");
  mkdirSync(join(root, "test")); mkdirSync(join(root, "server"));
  assert.throws(() => isolationProblems(root), /zero test files/);
  writeFileSync(join(root, "server/config.ts"), "export const root = 'live';");
  writeFileSync(join(root, "server/bridge.ts"), 'export { root } from "./config.ts";');
  writeFileSync(join(root, "test/bad.test.ts"), `const fixture = 'await import("../server/bridge.ts")';\nconst pattern = /import("..\\/server\\/bridge.ts")/;`);
  assert.equal(isolationProblems(root).checked, 0, "quoted programs and regex text are not evaluated imports");
  writeFileSync(join(root, "test/bad.test.ts"), '`fixture ${await import("../server/bridge.ts")}`;');
  assert.deepEqual(isolationProblems(root).problems, ["test/bad.test.ts"], "template expressions are evaluated imports");
  writeFileSync(join(root, "test/bad.test.ts"), 'import { root } from "../server/bridge.ts";');
  assert.deepEqual(isolationProblems(root).problems, ["test/bad.test.ts"], "violating file must be refused");
  writeFileSync(join(root, "test/bad.test.ts"), 'import "./pack-b-isolation.ts";\nimport { root } from "../server/bridge.ts";');
  assert.deepEqual(isolationProblems(root).problems, []);
  writeFileSync(join(root, "test/bad.test.ts"), 'import { root } from "../server/bridge.ts";\nimport "./pack-b-isolation.ts";');
  assert.deepEqual(isolationProblems(root).problems, ["test/bad.test.ts"], "late isolation cannot protect a static import");
  writeFileSync(join(root, "test/bad.test.ts"), 'process.env.CC_DATA_DIR = "scratch";\nimport { root } from "../server/bridge.ts";');
  assert.deepEqual(isolationProblems(root).problems, ["test/bad.test.ts"], "assignments cannot precede hoisted imports");
  writeFileSync(join(root, "test/bad.test.ts"), 'process.env.CC_DATA_DIR = "scratch";\nprocess.env.CC_TEST_FORCE_PACKAGED = "1";\nawait import("../server/bridge.ts");');
  assert.deepEqual(isolationProblems(root).problems, []);
});

test("isolation checks every import and requires real force and root assignments before dynamic imports", () => {
  const root = scratchDir("b9-force-scan-");
  mkdirSync(join(root, "test")); mkdirSync(join(root, "server"));
  writeFileSync(join(root, "server/config.ts"), "export const root = 'live';");
  const load = 'await import("../server/config.ts");';
  const setting = 'process.env.CC_DATA_DIR = "scratch";';
  const force = 'process.env.CC_TEST_FORCE_PACKAGED = "1";';
  const cases: [string, string, boolean][] = [
    ["missing force", `${setting}${load}`, false],
    ["comment force", `${setting}/* ${force} */${load}`, false],
    ["quoted force", `${setting}const fake = '${force}';${load}`, false],
    ["late force", `${setting}${load}${force}`, false],
    ["empty force", `${setting}process.env.CC_TEST_FORCE_PACKAGED = "";${load}`, false],
    ["comment root", `/* ${setting} */${force}${load}`, false],
    ["second static import", `${setting}${force}${load}import "../server/config.ts";`, false],
    ["outside helper", `await importWithTempDataRoot(async()=>{${load}});${load}`, false],
    ["both before", `${setting}${force}${load}${load}`, true],
    ["nonempty force", `${setting}process.env.CC_TEST_FORCE_PACKAGED = "0";${load}`, true],
    ["shared helper", `import "./pack-b-isolation.ts";${load}import "../server/config.ts";`, true],
    ["wrapped imports", `await importWithTempDataRoot(async()=>{${load}${load}});`, true],
  ];
  for (const [label, source, good] of cases) {
    writeFileSync(join(root, "test/control.test.ts"), source);
    assert.deepEqual(isolationProblems(root).problems, good ? [] : ["test/control.test.ts"], label);
  }
});
