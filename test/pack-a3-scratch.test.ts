import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, lstatSync, unlinkSync, rmdirSync, writeFileSync, readFileSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importWithTempDataRoot } from "./temp-root.ts";
const { modules: { allocateTaskScratch, readTaskScratch, scratchInstructions } } = await importWithTempDataRoot(() => import("../server/fixed-crew/task-scratch.ts"));
const { path } = await import("../server/fixed-crew/task-values.ts");
// Native Git runs unchanged; only OS descendant observation is injected for
// these finite commands because the sandbox cannot query the process table.
const oldFake = process.env.CC_TEST_FAKE_CLI;
process.env.CC_TEST_FAKE_CLI = "1";
const { setGitProcessBoundaryForTests } = await import("../server/fixed-crew/git-process.ts");
setGitProcessBoundaryForTests({ spawn, watch: () => ({ sweep: async () => 0, failed: 0 }) as any });
after(() => { setGitProcessBoundaryForTests(); if (oldFake === undefined) delete process.env.CC_TEST_FAKE_CLI; else process.env.CC_TEST_FAKE_CLI = oldFake; });
const root = mkdtempSync(join(tmpdir(), "cc-a3-scratch-"));
after(() => {
  function remove(folder: string) {
    assert.equal(lstatSync(folder).isSymbolicLink(), false);
    for (const name of readdirSync(folder)) {
      const file = join(folder, name), stat = lstatSync(file);
      if (stat.isSymbolicLink()) unlinkSync(file);
      else if (stat.isDirectory()) remove(file); else unlinkSync(file);
    }
    assert.deepEqual(readdirSync(folder), []); rmdirSync(folder);
  }
  remove(root);
});
function fixture(name: string) {
  const project = join(root, name), data = join(root, name + "-data"); mkdirSync(project); mkdirSync(data);
  const git = (...args: string[]) => execFileSync("git", ["-C", project, ...args], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
  return { project, data, git, allocate: (run = "run1") => allocateTaskScratch(data, project, "tab1", run, null) };
}
test("scratch Git allocation preserves excludes and gitignore, is ignored, exclusive and durable", async () => {
  const f = fixture("git"); f.git("init", "-b", "main");
  const exclude = join(f.project, ".git", "info", "exclude"), original = Buffer.from("# keep bytes\r\nold-rule");
  writeFileSync(exclude, original); writeFileSync(join(f.project, ".gitignore"), "keep-me\n");
  const row = await f.allocate(); assert.equal(row.ignore, "ignored");
  assert.ok(readFileSync(exclude).subarray(0, original.length).equals(original));
  writeFileSync(join(row.evidence, "rough.png"), "pixels");
  assert.equal(f.git("status", "--porcelain").includes("scratch"), false);
  assert.equal(readFileSync(join(f.project, ".gitignore"), "utf8"), "keep-me\n");
  assert.equal(row.createdPaths.length, 6); assert.equal(row.state, "ready");
  assert.equal(row.taskId, null); assert.equal(row.project, f.project);
  path(row.evidencePrefix + "rough.png");
  assert.match(scratchInstructions(row), /Managed scratch for THIS run/);
  assert.ok(scratchInstructions(row).includes('--user-data-dir="' + row.browser + '"'), "browser example uses a quoted absolute profile");
  assert.match(scratchInstructions(row), /--headless=new/);
  assert.doesNotMatch(scratchInstructions(row), /RELATIVE paths without spaces/);
  assert.deepEqual(readTaskScratch(f.data, "tab1", "run1"), row, "ledger reload survives without an in-memory ownership cache");
  const reloaded = execFileSync(process.execPath, ["--input-type=module", "-e",
    `const { readTaskScratch } = await import(${JSON.stringify(new URL("../server/fixed-crew/task-scratch.ts", import.meta.url).href)}); console.log(JSON.stringify(readTaskScratch(${JSON.stringify(f.data)}, "tab1", "run1")));`],
    { encoding: "utf8", windowsHide: true, env: { ...process.env, CC_DATA_DIR: f.data, CC_TEST_FORCE_PACKAGED: "1" } });
  assert.deepEqual(JSON.parse(reloaded), row, "a fresh process reads the durable ownership ledger");
  const before = readFileSync(exclude); await f.allocate("run2");
  assert.deepEqual(readFileSync(exclude), before, "exclude edit is idempotent");
  await assert.rejects(f.allocate(), /already reserved/);
});
test("linked worktree uses the effective common exclude file", async () => {
  const f = fixture("worktree-main"); f.git("init", "-b", "main"); f.git("config", "user.name", "test"); f.git("config", "user.email", "test@example.com");
  f.git("commit", "--allow-empty", "-m", "fixture");
  const work = join(root, "linked"); f.git("worktree", "add", "--relative-paths", "-b", "linked", work);
  assert.equal(lstatSync(join(work, ".git")).isFile(), true);
  let row: Awaited<ReturnType<typeof allocateTaskScratch>>;
  await assert.doesNotReject(async () => { row = await allocateTaskScratch(f.data, work, "tab1", "linked-run", "task1"); }, "linked worktree allocation must succeed with a gitfile");
  assert.equal(row.ignore, "ignored", "linked worktree scratch must be ignored");
  assert.equal(row.taskId, "task1"); writeFileSync(join(row.evidence, "check.txt"), "evidence");
  assert.equal(execFileSync("git", ["-C", work, "status", "--porcelain"], { encoding: "utf8" }).trim(), "");
  assert.match(readFileSync(join(f.project, ".git", "info", "exclude"), "utf8"), /\.command-center-scratch\//);
});
test("non-Git layout never initializes Git and conflicting un-ignore is reported truthfully", async () => {
  const f = fixture("non-git"), row = await f.allocate();
  assert.equal(row.ignore, "not applicable"); assert.equal(existsSync(join(f.project, ".git")), false);
  for (const directory of [row.root, row.evidence, row.browser, row.temp]) assert.equal(lstatSync(directory).isDirectory(), true);
  const g = fixture("conflict"); g.git("init"); writeFileSync(join(g.project, ".gitignore"), "!.command-center-scratch/\n!.command-center-scratch/**\n");
  const conflict = await g.allocate(); assert.equal(conflict.ignore, "not ignored", "effective check-ignore must see the higher-priority un-ignore");
  assert.match(scratchInstructions(conflict), /Scratch is NOT ignored/);
  const h = fixture("png-conflict"); h.git("init");
  writeFileSync(join(h.project, ".gitignore"), "!.command-center-scratch/\n.command-center-scratch/**\n!.command-center-scratch/**/\n!.command-center-scratch/**/rough.png\n");
  assert.equal((await h.allocate()).ignore, "not ignored", "an ignored probe file cannot conceal a reopened screenshot subtree");
});
test("unowned parents, existing run directories and linked project paths are refused", async () => {
  const f = fixture("collision"); mkdirSync(join(f.project, ".command-center-scratch"));
  await assert.rejects(f.allocate(), (error: Error) => {
    assert.match(error.message, /Unowned scratch directory/); assert.ok(error.message.includes(join(f.project, ".command-center-scratch")));
    assert.match(error.message, /not created by this app, or its record is missing/);
    assert.match(error.message, /will not delete it.*delete it by hand and retry/); return true;
  });
  const g = fixture("existing-run"); await g.allocate();
  mkdirSync(join(g.project, ".command-center-scratch", "tab1", "unowned"));
  await assert.rejects(g.allocate("unowned"), /EEXIST/);
  const linked = join(root, "project-link"); symlinkSync(g.project, linked, "junction");
  await assert.rejects(allocateTaskScratch(g.data, linked, "tab1", "linked", null), /[Ll]inked/);
  const h = fixture("linked-parent"); symlinkSync(g.project, join(h.project, ".command-center-scratch"), "junction");
  await assert.rejects(h.allocate(), /[Ll]inked/);
});
test("linked run descendants and Git metadata destinations cannot be adopted", async () => {
  const f = fixture("descendant-link"); await f.allocate();
  const outside = join(root, "outside"); mkdirSync(outside);
  symlinkSync(outside, join(f.project, ".command-center-scratch", "tab1", "linked-run"), "junction");
  await assert.rejects(f.allocate("linked-run"), /[Ll]inked/);
  const g = fixture("metadata-link"); g.git("init");
  const info = join(g.project, ".git", "info");
  unlinkSync(join(info, "exclude")); rmdirSync(info); symlinkSync(outside, info, "junction");
  assert.equal((await g.allocate()).ignore, "not ignored");
  assert.deepEqual(readdirSync(outside), [], "unsafe metadata must not write outside the repository");
});
test("nested project ignore rules escape repository-relative special characters", async () => {
  const f = fixture("nested-repo"); f.git("init");
  const nested = join(f.project, "project [x] #"); mkdirSync(nested);
  const row = await allocateTaskScratch(f.data, nested, "tab1", "nested", null);
  assert.equal(row.ignore, "ignored"); writeFileSync(join(row.temp, "scratch.txt"), "temp");
  assert.equal(f.git("status", "--porcelain"), "");
});
test("ledger refuses an injected source ownership path and Git errors never mean non-Git", async () => {
  const f = fixture("ledger-guard"), row = await f.allocate();
  const file = join(f.data, "scratch", "tab1", "run1.json");
  row.createdPaths[0].path = f.project; writeFileSync(file, JSON.stringify(row));
  assert.throws(() => readTaskScratch(f.data, "tab1", "run1"), /ownership path/);
  row.tabId = "foreign"; writeFileSync(file, JSON.stringify(row));
  assert.throws(() => readTaskScratch(f.data, "tab1", "run1"), (error: Error) => {
    assert.match(error.message, /Scratch ledger identity mismatch/); assert.ok(error.message.includes(row.root));
    assert.match(error.message, /will not delete.*delete it by hand and retry/); return true;
  });
  const g = fixture("bad-config"); g.git("init"); writeFileSync(join(g.project, ".git", "config"), "[invalid\n");
  assert.equal((await g.allocate()).ignore, "not ignored");
});
