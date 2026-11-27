import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, symlinkSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { importWithTempDataRoot, scratchDir, setEnv } from "./temp-root.ts";

const { modules: api } = await importWithTempDataRoot(async () => ({
  ...await import("../server/fixed-crew/task-scratch.ts"),
  ...await import("../server/fixed-crew/task-reports.ts"),
  ...await import("../server/fixed-crew/task-revision.ts"),
  ...await import("../server/runner/command.ts"),
}));
async function reported() {
  const root = scratchDir(), project = join(root, "project"), data = join(root, "data");
  mkdirSync(project); mkdirSync(data);
  const row = await api.allocateTaskScratch(data, project, "tab1", "run1", "task1");
  const log = join(root, "worker.log");
  const execution: any = { id: "run1", tabId: "tab1", taskId: "task1", planVersion: 1,
    kind: "check", status: "done", processEnded: true, logPath: log };
  const record = { status: "done", logPath: log };
  const evidence = row.evidencePrefix + "unit.png";
  const read = (paths = [evidence]) => {
    writeFileSync(log, `CC_REPORT_BEGIN\n${JSON.stringify({ version: 1, runId: execution.id, taskId: execution.taskId, planVersion: 1,
      evidence: paths, plan: null, findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [] })}\nCC_REPORT_END\n`);
    return api.readWorkerReport(execution, record, data);
  };
  return { root, project, data, row, evidence, read };
}
test("scratch report ingestion binds run/tab and requires an existing physically contained regular file", async () => {
  const f = await reported();
  writeFileSync(join(f.row.evidence, "unit.png"), "pixels");
  assert.deepEqual(f.read().evidence, [f.evidence]);
  assert.deepEqual(f.read(["old-evidence/absent.log"]).evidence, ["old-evidence/absent.log"], "non-scratch evidence keeps lexical-only validation");
  for (const name of [f.evidence.replace("run1", "other"), f.evidence.replace("tab1", "other")]) {
    assert.throws(() => f.read([name]), /belongs to another run/);
  }
  assert.throws(() => f.read([f.row.evidencePrefix + "missing.png"]), /is missing/);
  mkdirSync(join(f.row.evidence, "directory"));
  assert.throws(() => f.read([f.row.evidencePrefix + "directory"]), /not a regular file/);
  const outside = join(f.root, "outside"); mkdirSync(outside); writeFileSync(join(outside, "escape.png"), "private");
  symlinkSync(outside, join(f.row.evidence, "linked"), "junction");
  try { assert.throws(() => f.read([f.row.evidencePrefix + "linked/escape.png"]), /outside the run directory|link/); }
  finally { fs.unlinkSync(join(f.row.evidence, "linked")); }
  assert.throws(() => f.read([`.command-center-scratch/tab1/run1/temp/unit.png`]), /outside its evidence directory/);
  assert.equal(readFileSync(join(outside, "escape.png"), "utf8"), "private");
});
test("scratch never changes source revision or Git status", async (t) => {
  const restore = setEnv({ CC_TEST_FAKE_CLI: "1" });
  const { setGitProcessBoundaryForTests } = await import("../server/fixed-crew/git-process.ts");
  setGitProcessBoundaryForTests({ spawn, watch: () => ({ sweep: async () => 0, failed: 0 }) as any });
  t.after(() => { setGitProcessBoundaryForTests(); restore(); });
  const root = scratchDir(), project = join(root, "project"), data = join(root, "data"); mkdirSync(project); mkdirSync(data);
  const git = (...args: string[]) => execFileSync("git", ["-C", project, ...args], { encoding: "utf8", windowsHide: true }).trim();
  git("init", "-b", "main"); git("config", "user.name", "test"); git("config", "user.email", "test@example.com");
  writeFileSync(join(project, "a.txt"), "source"); git("add", "a.txt"); git("commit", "-m", "fixture");
  const plan: any = { paths: ["a.txt"], consumers: [], sharedInputs: [] };
  const before = api.fingerprint(project, plan).digest;
  const row = await api.allocateTaskScratch(data, project, "tab1", "run1", "task1");
  writeFileSync(join(row.evidence, "unit.png"), "pixels");
  assert.equal(api.fingerprint(project, plan).digest, before);
  assert.equal(git("status", "--porcelain"), "");
  assert.throws(() => api.fingerprint(project, { ...plan, paths: [".command-center-scratch"] }), /outside plan ownership/, "scratch cannot become plan ownership or fingerprint inputs");
});
test("scratchTemp never widens read-only Codex, Claude or ACP source permissions", () => {
  const run: any = { runId: "run1", seatKey: "tab1.planner", cli: "codex", model: "gpt-6.1-sol", effort: "low",
    name: "Planner", folder: "C:/project", canWrite: false, scratchTemp: "C:/project/.command-center-scratch/tab1/run1/temp" };
  assert.match(api.buildCommand(run, "brief"), /--sandbox read-only/, "managed scratch must preserve the real read-only Codex sandbox");
  const command = api.buildCommand({ ...run, cli: "claude", model: "claude-sonnet-5-5[1m]", effort: "medium" }, "brief");
  assert.match(command, /--permission-mode plan/); assert.match(command, /--disallowedTools Bash,PowerShell,Edit/);
  assert.match(api.scratchInstructions({} as any, false), /Do not create files, including scratch files/);
  assert.match(api.buildCommand({ ...run, executionCapability: "run-commands" }, "brief"), /--sandbox workspace-write/);
});
