import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { join, relative } from "node:path";
import { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const fixtureModule = await import("./pack-a-fix8-fixture.ts");
const api = {
  ...await import("../server/fixed-crew/task-scratch.ts"),
  ...await import("../server/fixed-crew/task-scratch-cleanup.ts"),
  ...await import("../server/fixed-crew/task-archive-files.ts"),
  ...await import("../server/fixed-crew/task-execution.ts"),
  ...await import("../server/fixed-crew/task-store.ts"),
};
const { policyFixture } = await import("./pack-a-policy-fixture.ts");
async function complete(t: any) {
  const f = policyFixture(t), task = f.get();
  const executions: any[] = task.executions.map((run) => ({ id: run.id, tabId: task.tabId, taskId: task.id,
    planVersion: run.planVersion, role: run.role, selectedSlot: run.role, selectionReason: "Owned fixture worker",
    assignment: task.seats[run.role], kind: run.kind, status: "done", processEnded: true, consumed: run.verified, logPath: null }));
  executions.push({ id: task.coordinatorSessions[0], tabId: task.tabId, taskId: null, planVersion: 0, role: "planner", selectedSlot: "planner",
    selectionReason: "Accepted initial planner", assignment: task.seats.planner, kind: "planning", status: "done", processEnded: true, consumed: true, logPath: null });
  const journal: any = { version: 1, activeExecutionId: null, executions };
  api.saveJournal(f.root, "tab1", journal);
  const row = await api.allocateTaskScratch(f.root, f.project, "tab1", executions[0].id, task.id);
  const file = join(row.evidence, "rough.png"); fs.writeFileSync(file, "pixels");
  // Fake worker output needs no per-file registration inside its private run.
  const ledger = () => api.readTaskScratch(f.root, "tab1", row.runId, false);
  const finish = () => f.store.finish({ tabId: "tab1", taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision }, "Finished", f.actors.leader, journal);
  return { ...f, task, journal, row, file, ledger, finish };
}
test("Finish archives durably before deleting exact owned files, keeps history and exposes receipt", async (t) => {
  const f = await complete(t);
  assert.ok(fs.existsSync(f.file), "ledger-owned screenshots stay available throughout the active task");
  f.finish();
  assert.equal(f.store.get("tab1"), null);
  assert.equal(fs.existsSync(f.file), false, "Finish must invoke owned scratch cleanup after the archive is durable");
  assert.equal(fs.existsSync(join(f.project, ".command-center-scratch")), false);
  const intent = f.ledger().cleanup!;
  assert.equal(intent.pending, false); assert.equal(intent.receipt.removedFiles, 1); assert.equal(intent.receipt.removedDirectories, 6);
  assert.equal(api.readTaskArchive(f.root, "tab1", f.task.id).task.stage, "complete");
  assert.equal(api.scratchCleanupOutput(f.root, "tab1", f.task.id).screenshotPixels, "temporary");
});
test("worker files are removed inside the run while an outside file survives Finish", async (t) => {
  const f = await complete(t), foreign = join(f.project, "user.txt"); fs.writeFileSync(foreign, "mine");
  f.finish();
  assert.equal(fs.existsSync(f.file), false); assert.equal(fs.readFileSync(foreign, "utf8"), "mine");
  assert.equal(f.store.get("tab1"), null, "cleanup errors never block Finish");
  const intent = f.ledger().cleanup!;
  assert.equal(intent.pending, false);
  assert.equal(intent.receipt.removedFiles, 1);
});
test("replaced run, linked directory and replaced project are retained by identity", async (t) => {
  for (const mode of ["run", "run-link", "link", "project"]) {
    const f = await complete(t);
    if (mode === "run") { fs.renameSync(f.row.root, f.row.root + "-original"); fs.mkdirSync(f.row.root); fs.writeFileSync(join(f.row.root, "replacement.txt"), "replacement"); }
    if (mode === "run-link") { fs.renameSync(f.row.root, f.row.root + "-original"); fs.symlinkSync(f.row.root + "-original", f.row.root, "junction"); }
    if (mode === "link") {
      const original = join(f.project, "original-evidence"); fs.renameSync(f.row.evidence, original); fs.symlinkSync(original, f.row.evidence, "junction");

    }
    if (mode === "project") {
      const original = f.project + "-original"; fs.renameSync(f.project, original); fs.mkdirSync(f.project);

    }
    api.queueRunScratchCleanup(f.root, "tab1", f.row.runId, true, "abandoned run");
    assert.equal(f.ledger().cleanup!.pending, true, mode + " replacement must stay held");
    if (mode === "run") { assert.equal(fs.readFileSync(join(f.row.root, "replacement.txt"), "utf8"), "replacement", "a replaced run must be retained"); }
    if (mode === "run-link") {
      assert.equal(fs.lstatSync(f.row.root).isSymbolicLink(), true);
      assert.equal(fs.readFileSync(f.file, "utf8"), "pixels", "a linked run must retain all contents");
      assert.match(f.ledger().cleanup!.receipt.errors.join(" "), /left: link/);
      fs.unlinkSync(f.row.root); fs.renameSync(f.row.root + "-original", f.row.root);
    }
    if (mode === "link") { assert.equal(fs.lstatSync(f.row.evidence).isSymbolicLink(), true); assert.match(f.ledger().cleanup!.receipt.errors.join(" "), /left: link/); fs.unlinkSync(f.row.evidence); fs.renameSync(join(f.project, "original-evidence"), f.row.evidence); }
    if (mode === "project") { fs.rmdirSync(f.project); fs.renameSync(f.project + "-original", f.project); }
  }
});
for (const kind of ["junction", "file"] as const) test(`real ${kind} in private run is retained with its target untouched`, async (t) => {
  const f = await complete(t), target = join(f.project, `target-${kind}`), link = join(f.row.temp, `link-${kind}`);
  if (kind === "junction") fs.mkdirSync(target);
  const targetFile = kind === "junction" ? join(target, "protected.txt") : target;
  fs.writeFileSync(targetFile, "private");
  try { fs.symlinkSync(target, link, kind === "junction" ? "junction" : "file"); }
  catch (error) { if (kind === "file" && (error as NodeJS.ErrnoException).code === "EPERM") { t.skip("OS denies file symlinks"); return; } throw error; }
  try {
    f.finish();
    assert.equal(fs.readFileSync(targetFile, "utf8"), "private", "link target must remain untouched");
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true, "link must remain in place");
    assert.equal(f.ledger().cleanup!.pending, true);
    assert.match(f.ledger().cleanup!.receipt.errors.join(" "), /left: link/);
  } finally { fs.unlinkSync(link); }
});

test("UNKNOWN tree end retains scratch and a durable pending intent is retried after restart", async (t) => {
  const f = await complete(t);
  const run = f.journal.executions[0]; run.processEnded = false; run.status = "interrupted";
  api.saveJournal(f.root, "tab1", f.journal);
  api.queueRunScratchCleanup(f.root, "tab1", f.row.runId, false, "removed tab");
  assert.equal(fs.existsSync(f.file), true, "unknown process end must never authorize deletion");
  assert.equal(f.ledger().cleanup!.pending, true);
  run.processEnded = true; run.status = "failed"; api.saveJournal(f.root, "tab1", f.journal);
  const module = new URL("../server/fixed-crew/task-scratch-cleanup.ts", import.meta.url).href;
  execFileSync(process.execPath, ["--input-type=module", "-e", `const {retryScratchCleanup}=await import(${JSON.stringify(module)});retryScratchCleanup(${JSON.stringify(f.root)});`],
    { windowsHide: true, env: { ...process.env, CC_DATA_DIR: f.root, CC_TEST_FORCE_PACKAGED: "1" } });
  assert.equal(fs.existsSync(f.file), false, "a fresh process must retry the saved pending intent");
  assert.equal(f.ledger().cleanup!.pending, false);
});
test("failed archive publication never deletes any scratch", async (t) => {
  const f = await complete(t);
  const path = api.archivePath(f.root, "tab1", f.task.id, "manifest.json"); fs.mkdirSync(join(path, ".."), { recursive: true }); fs.writeFileSync(path, "conflict");
  assert.throws(f.finish, /conflict/);
  assert.ok(fs.existsSync(f.file)); assert.equal(f.ledger().cleanup!.pending, true);
  api.retryScratchCleanup(f.root); assert.ok(fs.existsSync(f.file), "a pending intent cannot bypass the durable archive requirement");
});
test("nested fake worker screenshots and browser files are removed after archive", async (t) => {
  const f = await complete(t);
  const nested = join(f.row.browser, "profile"); fs.mkdirSync(nested);
  fs.writeFileSync(join(nested, "cache"), "browser"); fs.writeFileSync(join(f.row.temp, "copy.txt"), "scratch");
  f.finish();
  assert.equal(fs.existsSync(f.row.root), false);
  assert.equal(f.ledger().cleanup!.receipt.removedFiles, 3);
  assert.equal(f.ledger().cleanup!.pending, false);
});

test("last run removes empty shared parents using the creating run's ledger", async (t) => {
  const f = await complete(t);
  const second = await api.allocateTaskScratch(f.root, f.project, "tab1", "second-run", null);
  fs.writeFileSync(join(second.temp, "worker.tmp"), "temporary");
  f.finish();
  assert.equal(fs.existsSync(f.row.root), false);
  assert.equal(fs.existsSync(second.root), true, "another run remains until its own confirmed end");
  api.queueRunScratchCleanup(f.root, "tab1", second.runId, true, "failed launch");
  assert.equal(fs.existsSync(join(f.project, ".command-center-scratch")), false,
    "shared parents must not remain after the last owned run is removed");
  assert.equal(api.readTaskScratch(f.root, "tab1", second.runId, false).cleanup!.pending, false);
});
test("locked worker file stays visible and retries without blocking Finish", async (t) => {
  const f = await complete(t), original = fs.unlinkSync;
  const mock = t.mock.method(fs, "unlinkSync", ((path: fs.PathLike) => {
    if (String(path) === f.file) throw Object.assign(new Error("injected locked file"), { code: "EBUSY" });
    return original(path);
  }) as typeof fs.unlinkSync); syncBuiltinESMExports();
  try { f.finish(); } finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(f.store.get("tab1"), null);
  assert.equal(fs.existsSync(f.file), true);
  assert.equal(f.ledger().cleanup!.pending, true, "leftovers must never be reported as clean success");
  assert.ok(f.ledger().cleanup!.receipt.remaining.includes(f.file));
  assert.match(f.ledger().cleanup!.receipt.errors.join(" "), /locked file/);
  api.retryScratchCleanup(f.root);
  assert.equal(fs.existsSync(f.file), false); assert.equal(f.ledger().cleanup!.pending, false);
});
test("rmdir error is visible and retryable while Finish still completes", async (t) => {
  const f = await complete(t), original = fs.rmdirSync;
  const mock = t.mock.method(fs, "rmdirSync", ((path: fs.PathLike) => {
    if (String(path) === f.row.temp) throw Object.assign(new Error("injected locked directory"), { code: "EBUSY" });
    return original(path);
  }) as typeof fs.rmdirSync); syncBuiltinESMExports();
  try { f.finish(); } finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(f.store.get("tab1"), null); assert.equal(f.ledger().cleanup!.pending, true);
  assert.match(f.ledger().cleanup!.receipt.errors.join(" "), /locked directory/);
  api.retryScratchCleanup(f.root); assert.equal(f.ledger().cleanup!.pending, false);
});
for (const failedLaunch of [false, true]) test(`confirmed ${failedLaunch ? "failed launch" : "reconcile"} releases its own allocation`, async (t) => {
  const { setup } = fixtureModule;
  const { reconcileTaskExecution } = await import("../server/main/task-execution-recovery.ts");
  const { rejectFixedLaunch } = await import("../server/main/fixed-task-launch.ts");
  {
    const f = await setup(t); f.approve(); const runId = f.action("build");
    if (!failedLaunch) f.apply({ type: "start", executionId: runId });
    const run = f.journalRun(runId); run.status = "failed"; api.saveJournal(f.root, "tab1", { version: 1, activeExecutionId: null, executions: [run] });
    const row = await api.allocateTaskScratch(f.root, f.project, "tab1", runId, f.get().id);
    if (failedLaunch) rejectFixedLaunch("tab1", runId);
    else {
      run.status = "interrupted"; api.saveJournal(f.root, "tab1", { version: 1, activeExecutionId: null, executions: [run] });
      reconcileTaskExecution(f.actor, f.expected(), runId, "Abandon worker");
    }
    assert.equal(fs.existsSync(row.root), false, failedLaunch ? "failed launch cleans allocation" : "abandonment must invoke cleanup");
  }
});
test("tab removal queues scratch, retaining UNKNOWN process state", async (t) => {
  const { setup, state } = fixtureModule;
  const { syncWorkspace } = await import("../server/main/workspace.ts");
  const f = await setup(t), row = await api.allocateTaskScratch(f.root, f.project, "tab1", "unknown-worker", f.get().id);
  syncWorkspace({ ...state.workspaces, projects: [] });
  assert.equal(api.readTaskScratch(f.root, "tab1", row.runId, false).cleanup?.pending, true);
  assert.equal(fs.existsSync(row.root), true, "removed tab does not prove process end");
});
test("verify_task_evidence validates real bound reports without adopting report files as created ownership", async (t) => {
  const { setup, state } = fixtureModule;
  const f = await setup(t); f.approve(); const runId = f.action("build"); f.apply({ type: "start", executionId: runId });
  const record = f.journalRun(runId), row = await api.allocateTaskScratch(f.root, f.project, "tab1", runId, f.get().id);
  const log = join(f.root, "worker.log"), file = join(row.evidence, "rough.png"); fs.writeFileSync(file, "pixels");
  record.logPath = log; api.saveJournal(f.root, "tab1", { version: 1, activeExecutionId: null, executions: [record] });
  state.runRecords.set(runId, { tabId: "tab1", seatKey: `tab1.${record.role}`, status: "done", logPath: log } as any);
  const report = (evidence: string[]) => fs.writeFileSync(log, `CC_REPORT_BEGIN\n${JSON.stringify({ version: 1, runId, taskId: f.get().id,
    planVersion: 1, evidence, plan: null, findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [] })}\nCC_REPORT_END\n`);
  const verify = () => f.tool("verify_task_evidence", { expected: f.expected(), runId, checkName: null });
  report([row.evidencePrefix.replace(runId, "other-run") + "rough.png"]);
  await assert.rejects(verify, /belongs to another run/);
  assert.equal(f.get().executions.at(-1)!.verified, false);
  report([row.evidencePrefix + "rough.png"]);
  assert.equal((await verify()).executions.at(-1).verified, true);
  const ledger = api.readTaskScratch(f.root, "tab1", runId);
  assert.equal(ledger.createdPaths.some((entry) => entry.path === file), false, "existence and a report are not creation ownership proof");
  api.queueRunScratchCleanup(f.root, "tab1", runId, true, "test cleanup");
  assert.equal(fs.existsSync(file), false, "private worker output is removed after confirmed end");
  assert.equal(api.readTaskScratch(f.root, "tab1", runId, false).cleanup!.pending, false);
});

test("user file in shared tab directory retains the parent", async (t) => {
  const f = await complete(t), parent = join(f.row.root, ".."), user = join(parent, "user.txt");
  fs.writeFileSync(user, "mine"); f.finish();
  assert.equal(fs.readFileSync(user, "utf8"), "mine");
  assert.equal(fs.existsSync(parent), true, "nonempty shared parent must remain");
  assert.deepEqual(f.ledger().cleanup!.receipt.errors, [], "no removal of a nonempty shared parent may be attempted");
});

test("deleted project settles cleanup without retrying forever", async (t) => {
  const f = await complete(t);
  fs.unlinkSync(f.file); fs.unlinkSync(join(f.project, "a.txt"));
  for (const entry of [...f.row.createdPaths].reverse()) { assert.equal(fs.lstatSync(entry.path).isSymbolicLink(), false); assert.deepEqual(fs.readdirSync(entry.path), []); fs.rmdirSync(entry.path); }
  fs.rmdirSync(f.project);
  api.queueRunScratchCleanup(f.root, "tab1", f.row.runId, true, "removed project");
  assert.equal(f.ledger().cleanup!.pending, false);
  assert.match(f.ledger().cleanup!.receipt.errors.join(" "), /project folder no longer exists; nothing to remove/);
  api.retryScratchCleanup(f.root);
  assert.equal(f.ledger().cleanup!.pending, false);
});

for (const location of ["tab", "base"]) for (const dangling of [false, true]) test(`real ${dangling ? "dangling " : ""}${location} parent junction is retained`, async (t) => {
  const f = await complete(t), parent = join(f.row.root, "..", ...(location === "base" ? [".."] : [])), moved = parent + "-original";
  fs.renameSync(parent, moved); fs.symlinkSync(dangling ? moved + "-missing" : moved, parent, "junction");
  try {
    api.queueRunScratchCleanup(f.root, "tab1", f.row.runId, true, "ended run");
    assert.equal(fs.readFileSync(join(moved, relative(parent, f.file)), "utf8"), "pixels");
    assert.equal(fs.lstatSync(parent).isSymbolicLink(), true);
    assert.match(f.ledger().cleanup!.receipt.errors.join(" "), /left: link/);
  } finally { fs.unlinkSync(parent); fs.renameSync(moved, parent); }
});

test("corrupt scratch ledger never blocks Finish archival", async (t) => {
  const f = await complete(t);
  fs.writeFileSync(api.ledgerPath(f.root, "tab1", f.row.runId), "{invalid JSON");
  t.mock.method(console, "error", () => {});
  assert.doesNotThrow(f.finish);
  assert.equal(f.store.get("tab1"), null);
  assert.equal(api.readTaskArchive(f.root, "tab1", f.task.id).task.stage, "complete");
  assert.equal(fs.readFileSync(f.file, "utf8"), "pixels", "unreadable ownership must retain files");
});


for (const alias of [false, true]) test(`missing run root settles and removes owned empty parents, native alias=${alias}`, async (t) => {
  const f = await complete(t);
  fs.unlinkSync(f.file);
  for (const folder of [f.row.evidence, f.row.browser, f.row.temp, f.row.root]) fs.rmdirSync(folder);
  assert.equal(fs.existsSync(join(f.row.root, "..")), true);
  const native = fs.realpathSync.native;
  if (alias) t.mock.method(fs.realpathSync, "native", ((file: fs.PathLike) =>
    String(native(file)).replace(f.project, f.project + "-native-alias")) as typeof native);
  api.queueRunScratchCleanup(f.root, "tab1", f.row.runId, true, "failed launch");
  assert.equal(fs.existsSync(join(f.project, ".command-center-scratch")), false, "missing run root must not keep its app-created empty parents");
  assert.equal(f.ledger().cleanup!.pending, false, "missing run must settle");
});

for (const mode of ["done", "done-unarchived", "failed", "reconciled", "running", "reserved", "unknown", "unreconciled", "active", "missing", "wrong-task"]) {
  test(`retry without cleanup intent handles only ended terminal journal runs: ${mode}`, async (t) => {
    const f = await complete(t), run = f.journal.executions[0];
    run.status = mode === "running" || mode === "reserved" ? mode : ["reconciled", "unreconciled"].includes(mode) ? "interrupted" : mode.startsWith("done") ? "done" : "failed";
    run.processEnded = mode !== "unknown";
    run.consumed = mode === "reconciled" || mode === "done";
    if (mode === "active") f.journal.activeExecutionId = run.id;
    if (mode === "missing") f.journal.executions = [];
    if (mode === "wrong-task") run.taskId = "other-task";
    api.saveJournal(f.root, "tab1", f.journal);
    if (mode === "done") {
      const unlink = fs.unlinkSync;
      const mock = t.mock.method(fs, "unlinkSync", ((path: fs.PathLike) => {
        if (String(path) === f.file) throw Object.assign(new Error("held evidence"), { code: "EBUSY" });
        return unlink(path);
      }) as typeof fs.unlinkSync); syncBuiltinESMExports();
      try { f.finish(); } finally { mock.mock.restore(); syncBuiltinESMExports(); }
      const row = f.ledger(); delete row.cleanup; api.saveTaskScratch(f.root, row);
      api.saveJournal(f.root, "tab1", { version: 1, activeExecutionId: null, executions: [run] });
    }
    api.retryScratchCleanup(f.root, "tab1");
    const eligible = ["done", "failed", "reconciled"].includes(mode);
    assert.equal(fs.existsSync(f.row.root), !eligible, `${mode}: only an ended terminal matching run may be removed`);
    assert.equal(f.ledger().cleanup?.pending, eligible ? false : undefined);
  });
}

for (const userFile of [false, true]) test(`failed allocation before run creation settles owned parents, user file=${userFile}`, async (t) => {
  const f = await fixtureModule.setup(t); f.approve(); const runId = f.action("build");
  f.journalRun(runId);
  const base = join(f.project, ".command-center-scratch"), tab = join(base, "tab1");
  const mkdir = fs.mkdirSync;
  const mock = t.mock.method(fs, "mkdirSync", ((file: fs.PathLike, options: any) => {
    if (String(file) === tab) {
      if (userFile) fs.writeFileSync(join(base, "user.txt"), "mine");
      throw Object.assign(new Error("tab allocation denied"), { code: "EACCES" });
    }
    return mkdir(file, options);
  }) as typeof mkdir); syncBuiltinESMExports();
  try { await assert.rejects(api.allocateTaskScratch(f.root, f.project, "tab1", runId, f.get().id), /tab allocation denied/); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  const { rejectFixedLaunch } = await import("../server/main/fixed-task-launch.ts");
  rejectFixedLaunch("tab1", runId);
  const row = api.readTaskScratch(f.root, "tab1", runId, false);
  assert.equal(fs.existsSync(base), userFile, "only empty app-created shared parents are removed");
  if (userFile) assert.equal(fs.readFileSync(join(base, "user.txt"), "utf8"), "mine");
  assert.equal(row.cleanup!.pending, false, "allocation without a run directory must settle");
  assert.match(row.cleanup!.receipt.errors.join(" "), /no run directory was created/);
});
