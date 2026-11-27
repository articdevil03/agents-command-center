import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { scratchDir } from "./temp-root.ts";
import { fixture as memoryFs, hookFixture, source } from "./tooling-temp-fixtures.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));

// These existing cleanup implementations were measured through their callers:
// every selected file exited successfully with no new cc-* entry. They use a
// different cleanup primitive, so the syntax check below cannot certify them.
const measuredClean: Record<string, string> = {
  "audit-p9-drain.ts": "after uses removeOwnedTree; exercised by audit-p9-installer",
  "browser-approval.test.ts": "finally uses rmSync after stopping its server",
  "browser-guards.test.ts": "finally uses rmSync after stopping owned children",
  "browser-real.test.ts": "finally uses rmSync after stopping its server",
  "electron-startup.test.ts": "finally uses rmSync on owned fixtures",
  "pack1-skip.test.ts": "finally uses rmSync on its owned fixture",
  "pack29-packaging.test.ts": "finally uses removeOwnedTree; normal file measured with zero leftovers",
  "settings-cli-actions.test.ts": "finally closes its owned fixture",
};

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    assert.equal(entry.isSymbolicLink(), false, `scan refuses link ${join(folder, entry.name)}`);
    const path = join(folder, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.(?:ts|js|mjs|cjs)$/.test(entry.name) ? [path] : [];
  }).sort();
}

function visit(node: ts.Node, accept: (node: ts.Node) => void, skipFunctions = false): void {
  accept(node);
  ts.forEachChild(node, (child) => {
    if (!skipFunctions || !ts.isFunctionLike(child)) visit(child, accept, skipFunctions);
  });
}

function inspect(file: string, text: string) {
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const aliases = new Map<string, string>(), values = new Map<string, ts.Expression>();
  const functions = new Map<string, ts.Node[]>();
  visit(ast, (node) => {
    if (ts.isImportSpecifier(node)) aliases.set(node.name.text, node.propertyName?.text ?? node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) values.set(node.name.text, node.initializer);
    let name: string | undefined, body: ts.Node | undefined;
    if (ts.isFunctionDeclaration(node)) { name = node.name?.text; body = node.body; }
    if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) { name = node.name.text; body = node.body; }
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && ts.isFunctionLike(node.initializer)) { name = node.name.text; body = node.initializer; }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isFunctionLike(node.initializer)) { name = node.name.text; body = node.initializer; }
    if (name && body) functions.set(name, [...(functions.get(name) ?? []), body]);
  });
  const nameOf = (call: ts.CallExpression): string => {
    const expression = call.expression;
    const name = ts.isIdentifier(expression) ? expression.text : ts.isPropertyAccessExpression(expression) ? expression.name.text : "";
    return aliases.get(name) ?? name;
  };
  const fromTemp = (node: ts.Node, seen = new Set<string>()): boolean => {
    let found = false;
    visit(node, (part) => {
      if (ts.isCallExpression(part) && nameOf(part) === "tmpdir") found = true;
      if (ts.isIdentifier(part) && values.has(part.text) && !seen.has(part.text)) {
        const next = new Set(seen); next.add(part.text);
        found ||= fromTemp(values.get(part.text)!, next);
      }
    });
    return found;
  };
  const creations = new Set<ts.Node>();
  visit(ast, (node) => {
    if (!ts.isCallExpression(node)) return;
    const name = nameOf(node);
    if (name === "mkdtemp" || name === "mkdtempSync" || (name === "mkdirSync" && node.arguments[0] && fromTemp(node.arguments[0]))) creations.add(node);
  });
  const cleans = (node: ts.Node, seen = new Set<string>()): boolean => {
    let found = false;
    visit(node, (part) => {
      if (!ts.isCallExpression(part)) return;
      const name = nameOf(part);
      if (name === "removeWithRetry" || name === "removeOwnedRoot" || name === "rmdirSync") found = true;
      if (!seen.has(name)) {
        const next = new Set(seen); next.add(name);
        found ||= (functions.get(name) ?? []).some((body) => cleans(body, next));
      }
    }, true);
    return found;
  };
  const cleanupHook = (node: ts.Node): boolean => ts.isCallExpression(node) && ["after", "finally"].includes(nameOf(node)) && node.arguments.some((arg) => cleans(arg));
  let hasCleanup = false;
  visit(ast, (node) => {
    if (cleanupHook(node) || (ts.isTryStatement(node) && node.finallyBlock && cleans(node.finallyBlock))) hasCleanup = true;
  });
  let allocated = false, registered = false, delayed = false;
  for (const statement of ast.statements) {
    if (!ts.isVariableStatement(statement) && !ts.isExpressionStatement(statement)) continue;
    let creates = false, awaits = false, registers = false;
    visit(statement, (node) => {
      creates ||= creations.has(node);
      awaits ||= ts.isAwaitExpression(node);
      registers ||= ts.isCallExpression(node) && nameOf(node) === "after";
    }, true);
    if (allocated && awaits && !registered) delayed = true;
    allocated ||= creates; registered ||= registers;
  }
  const matched = [...creations].map((node) => `${file}:${ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1}: ${node.getText(ast).replace(/\s+/g, " ").slice(0, 150)}`);
  const problems = matched.length ? [
    ...(!hasCleanup && !measuredClean[file] ? [`${file}: temp creation has no recursive-free after/finally cleanup`] : []),
    ...(delayed ? [`${file}: cleanup registered after awaited setup`] : []),
  ] : [];
  return { file, matched, problems };
}

const helperFailures = [
  ["pack18-harness.ts", "boot({tabs(){fail();}})"],
  ["pack18-editor-harness.ts", "withPage(async()=>{}, {tasks(){fail();}})"],
  ["pack9-server-helpers.ts", "boot({tabs(){fail();}})"],
  ["pack11-server-helpers.ts", "boot({get env(){fail();}})"],
  ["pack12-server-helpers.ts", "boot(new Proxy({}, {ownKeys(){fail();}}))"],
  ["pack14-server-helpers.ts", "boot(new Proxy({}, {ownKeys(){fail();}}))"],
  ["any-cli-helpers.ts", "boot({get leader(){fail();}})"],
  ["settings-helpers.ts", "harness({[Symbol.iterator](){fail();}})"],
  ["pack29-opencode-install.setup.ts", "installFixture({mock}, {get bytes(){fail();}})"],
  ["pack34-copilot.setup.ts", "fixture({mock}, {get bytes(){fail();}})"],
  ["temp-root.ts", "scratchDir()"],
  ["temp-root.ts", "fakeCliOnPath()"],
  ["pack2-server-helpers.ts", "makeData()"],
  ["fixed-crew-task-plan.test.ts", "fixture({after})"],
  ["pack2-server-helpers.ts", "boot(process.env.CC_DATA_DIR)"],
  ["pack29-cli-install.setup.ts", "fixture()"],
  ["pack29-cli-install.setup.ts", "serviceFixture({get installed(){fail();}})"],
  ["pack29-cli-login.setup.ts", "loginFixture({get cleanup(){fail();}})"],
  ["pack29-catalog-flow.setup.ts", "flowFixture('qwen')"],
];
const importFailures = [
  ["audit-p3-leader.test.ts", "../server/leader.ts"],
  ["audit-p3-steers.test.ts", "../server/config-files.ts"],
  ["audit-p5-checks.test.ts", "./round2-helpers.ts"],
  ["audit-p5-plans.test.ts", "../server/main/state.ts"],
  ["audit-p6-settings.test.ts", "../server/settings/service.ts"],
  ["pack-a-fix5-leader.test.ts", "../server/config-files.ts"],
  ["pack-a-fix6-server.test.ts", "../server/config-files.ts"],
  ["pack-a-fix8-fixture.ts", "../server/config-files.ts"],
];

const virtualFailures = [
  ["pack1-server.test.ts", "boot", "mkdir"], ["pack13-server.test.ts", "boot", "mkdir"],
  ["pack17-acp-server.test.ts", "boot", "mkdir"], ["audit-p2-electron-keys.test.ts", "fixture", "realpath"],
  ["audit-p4-managed.test.ts", "fixture", "mkdir"], ["pack32-key-electron.test.ts", "fixture", "random"],
  ["requests.test.ts", "harness", "store"], ["pack29-leak-scan.test.ts", "fixture", "mkdir"],
  ["pack29-packaging.test.ts", "simulatedBuild", "mkdir"], ["audit-p4-identity.test.ts", "fixture", "mkdir"],
  ["audit-p4-roots.test.ts", "fixture", "mkdir"], ["audit-p4-roots.test.ts", "fixture", "linked-mkdir"],
];

test("every test temp creator has cleanup, including setup failure before its handle returns", async () => {
  const files = sourceFiles(join(repo, "test"));
  assert.ok(files.length >= 350, `real test source inventory FOUND=${files.length}`);
  const rows = files.map((path) => inspect(path.slice(join(repo, "test").length + 1).replaceAll("\\", "/"), readFileSync(path, "utf8")));
  const validateInventory = (items: typeof rows) => assert.ok(items.filter((item) => item.matched.length).length >= 65,
    `temp creation scan FOUND=${items.filter((item) => item.matched.length).length}; expected at least 65 files`);
  assert.throws(() => validateInventory([]), /temp creation scan FOUND=0/, "empty scan control goes RED");
  validateInventory(rows);
  const missing = inspect("unprotected.test.ts", 'const root = mkdtempSync(join(tmpdir(), "cc-control-")); after(() => {});');
  assert.equal(missing.problems.length, 1, missing.matched.join("\n"));
  const mkdir = inspect("mkdir.test.ts", 'const base = os.tmpdir(); mkdirSync(join(base, "cc-control"));');
  assert.equal(mkdir.matched.length, 1, "mkdir under a tmpdir alias must be FOUND");
  assert.equal(mkdir.problems.length, 1, mkdir.matched.join("\n"));
  console.log(rows.flatMap((row) => row.matched).join("\n"));
  assert.deepEqual(rows.flatMap((row) => row.problems), [], "matched creators need cleanup");
  // Execute the real tempRoot allocator against the existing in-memory fs.
  // A realpath failure must also remove the newly allocated repository copy.
  const virtual = hookFixture("test/temp-root.ts");
  virtual.context.realpathSync = () => { throw new Error("S4_REALPATH_FAILURE"); };
  assert.throws(() => virtual.api.tempRoot(), /S4_REALPATH_FAILURE/);
  assert.deepEqual([...virtual.entries.keys()], [], "tempRoot realpath failure leaked its owned copy");
  // Private test functions run with the existing fake fs, so their first setup
  // failure is tested without starting their server or browser fixtures.
  for (const [file, name, fault] of virtualFailures) {
    const ast = ts.createSourceFile(file, source(`test/${file}`), ts.ScriptTarget.Latest, true);
    const targets = ast.statements.filter((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.equal(targets.length, 1, `${file}: ${name} must be FOUND exactly once`);
    const f = memoryFs(), made: string[] = [], make = f.context.mkdtempSync;
    f.context.fs = f.fs; f.context.pkg = { version: "0" }; f.context.MIN_PACKAGED_FILES = 0;
    const tracked = (prefix: string) => { const dir = make(prefix); made.push(dir); return dir; };
    f.context.mkdtempSync = tracked; f.fs.mkdtempSync = tracked;
    f.evaluate(source("test/temp-root.ts"));
    const fail = () => { throw new Error("S4_SETUP_FAILURE"); };
    if (fault === "mkdir") { f.context.mkdirSync = fail; f.fs.mkdirSync = fail; }
    if (fault === "realpath") { f.context.realpathSync = fail; f.fs.realpathSync = fail; }
    if (fault === "linked-mkdir") {
      f.fs.symlinkSync = (target: string, name: string) => f.put(name, "link", undefined, target);
      const mkdir = f.fs.mkdirSync; let calls = 0;
      f.fs.mkdirSync = (...args: any[]) => { if (++calls === 3) fail(); return mkdir(...args); };
    }
    if (fault === "random") f.context.randomBytes = fail;
    if (fault === "store") f.context.RequestsStore = class { constructor() { fail(); } };
    await assert.rejects(async () => f.evaluate(targets[0].getText(ast), `;${name}`)(), /S4_SETUP_FAILURE/);
    assert.ok(made.length > 0, `${file}: allocated target must be FOUND`);
    for (const hook of f.hooks) await hook();
    console.log(`virtual setup failure ${file}:${name}: made=${JSON.stringify(made)} remaining=${JSON.stringify([...f.entries.keys()])}`);
    assert.deepEqual([...f.entries.keys()], [], `${file}: real allocator leaked through setup failure`);
    assert.equal(f.proc.exitCode ?? 0, 0, `${file}: cleanup reported failure`);
  }
  for (const [file, reason] of Object.entries(measuredClean)) {
    assert.ok(rows.some((row) => row.file === file && row.matched.length), `measured exception creator must be FOUND: ${file}: ${reason}`);
  }
  const probe = (file: string, code: string) => {
    assert.ok(rows.some((row) => row.file === file), `setup failure target must be FOUND: ${file}`);
    // Each child gets a private os.tmpdir and data root. Every injected failure
    // happens before any vendor/server/Chrome spawn or network operation.
    const temp = scratchDir();
    const result = spawnSync(process.execPath, ["--import", "./test/pack-b-isolation.ts", "--input-type=module", "-e", code], {
      cwd: repo, encoding: "utf8", windowsHide: true, timeout: 20_000,
      env: { ...process.env, TEMP: temp, TMP: temp, CC_DATA_DIR: "", CC_TEST_FORCE_PACKAGED: "1" },
    });
    console.log(`setup failure probe ${file}: pid=${result.pid} exit=${result.status} remaining=${JSON.stringify(readdirSync(temp))}`);
    assert.equal(result.status, 0, `${file}: ${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
    assert.doesNotMatch(result.stdout + result.stderr, /AssertionError \[ERR_ASSERTION\]|failing tests:/, `${file}: cleanup hook failed`);
    assert.match(result.stdout, /S4_SETUP_FAILURE/, `${file}: injected failure must be FOUND`);
    assert.deepEqual(readdirSync(temp), [], `${file}: setup failure leaked owned temp entries`);
  };
  for (const [file, expression] of helperFailures) probe(file, `import {mock,after} from 'node:test'; import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; import * as h from './test/${file}';
const fail=()=>{throw new Error('S4_SETUP_FAILURE');};
${file === "temp-root.ts" ? "fs.realpathSync=fail;syncBuiltinESMExports();" : ""}
${["pack2-server-helpers.ts", "fixed-crew-task-plan.test.ts"].includes(file) ? "fs.mkdirSync=fail;syncBuiltinESMExports();" : ""}
${file === "pack29-cli-install.setup.ts" && expression === "fixture()" ? "const mkdir=fs.mkdirSync;let calls=0;fs.mkdirSync=(...args)=>{if(++calls===2)fail();return mkdir(...args);};syncBuiltinESMExports();" : ""}
${file === "pack29-catalog-flow.setup.ts" ? "const write=fs.writeFileSync;fs.writeFileSync=(...args)=>{fs.writeFileSync=write;syncBuiltinESMExports();fail();};syncBuiltinESMExports();" : ""}
try { await h.${expression}; } catch(e) { console.log(e.message); }`);
  for (const [file, specifier] of importFailures) probe(file, `import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
if(specifier===${JSON.stringify(specifier)} && context.parentURL.endsWith('/${file}')) throw new Error('S4_SETUP_FAILURE');
return next(specifier,context); }}); try { await import('./test/${file}'); } catch(e) { console.log(e.message); }`);
  for (const [file, prefix] of [["audit-p3-folders.test.ts", "cc-p3-folders-"], ["audit-p5-plans.test.ts", "cc-p5-plans-"], ["audit-p6-settings.test.ts", "cc-p6-settings-"]]) probe(file,
    `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const mkdir=fs.mkdirSync;
fs.mkdirSync=(...args)=>{if(String(args[0]).includes('${prefix}')){fs.mkdirSync=mkdir;syncBuiltinESMExports();throw Error('S4_SETUP_FAILURE');}return mkdir(...args);};syncBuiltinESMExports();
try{await import('./test/${file}');}catch(e){console.log(e.message);}`);
  console.log(`temp hygiene: ${files.length} source files scanned, ${rows.filter((row) => row.matched.length).length} creator files FOUND, 43 setup failures cleaned`);
});
