import "./pack-b-isolation.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync, rmdirSync, lstatSync } from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTreeTracker, type ProcInfo } from "../server/leader-common/process-tree.ts";
import { sweepOrphanedChildren } from "../server/leader-common/orphans.ts";
import { publishEndReceipt, readEndReceipt, recoveryPath, processRecords, type ProcessRecord } from "../server/leader-common/process-receipts.ts";
import { createTaskProcessRecovery, reconcileStartupReceipts } from "../server/fixed-crew/task-process-recovery.ts";
import { saveJournal, readJournalSnapshot, executionJournal, invalidateJournal, type FixedExecution } from "../server/fixed-crew/task-execution.ts";

function fixture(t: any, taskId: string | null = null) {
  const root = mkdtempSync(join(tmpdir(), "cc-a3-recovery-")), dir = join(root, "logs");
  mkdirSync(dir); mkdirSync(join(root, "executions"));
  const run: FixedExecution = { id: "run", tabId: "tab", taskId, planVersion: taskId ? 1 : 0,
    role: "planner", selectedSlot: "planner", selectionReason: "Assigned", assignment: { cli: "codex", model: "gpt-6.1-sol", effort: "medium" },
    kind: "planning", status: "running", processEnded: false, consumed: false, logPath: null };
  const identity = { runId: run.id, tabId: run.tabId, taskId };
  const tree: ProcessRecord = { pid: 100, rootCreated: 10000, known: [[101, 10010]], run: identity };
  const registry = join(dir, ".children-987654321.json");
  const registryBody = () => ({ owner: { pid: 987654321, created: 5 }, roots: [tree] });
  const install = () => writeFileSync(registry, JSON.stringify(registryBody()));
  install(); saveJournal(root, "tab", { version: 1, activeExecutionId: "run", executions: [run] });
  let list: ProcInfo[] | null = [{ pid: 100, ppid: 1, created: 10000 }, { pid: 101, ppid: 100, created: 10010 }];
  const killed: number[] = [];
  const deps = { list: async () => list && structuredClone(list), kill: async (pid: number) => { killed.push(pid); list = list?.filter((p) => p.pid !== pid) ?? null; return true; }, registryDir: () => dir };
  const files = [registry, join(dir, `.children-${process.pid}.json`), join(dir, `.children-${process.pid}.json.tmp`), join(root, "executions/tab.json")];
  for (const task of [taskId, "replacement", "wrong"]) for (const kind of ["end", "release"]) files.push(recoveryPath(dir, { ...identity, taskId: task }, kind));
  t.after(() => {
    for (const path of new Set(files)) { try { unlinkSync(path); } catch (e) { if ((e as any).code !== "ENOENT") throw e; } }
    for (const path of [dir, join(root, "executions"), root]) { assert.equal(lstatSync(path).isSymbolicLink(), false); rmdirSync(path); }
  });
  return { root, dir, run, tree, identity, registry, deps, killed, install, files,
    setList: (value: ProcInfo[] | null) => { list = value; }, recovery: createTaskProcessRecovery(root, deps),
    journal: () => readJournalSnapshot(root, "tab") };
}

test("run and descendant setters persist their exact identities before a worker can disappear", async (t) => {
  const f = fixture(t);
  const tracker = createTreeTracker({ ...f.deps, pollMs: 100000 });
  const watch = tracker.watch(100, 10000, false, f.identity);
  await new Promise((done) => setImmediate(done));
  const saved = JSON.parse(readFileSync(join(f.dir, `.children-${process.pid}.json`), "utf8")).roots;
  assert.equal(saved.length, 1); assert.deepEqual(saved[0].run, f.identity);
  assert.equal(saved[0].rootCreated, 10000); assert.deepEqual(saved[0].known, [[101, 10010]]);
  assert.equal(await watch.sweep(20000, true), 2);
  assert.ok(readEndReceipt(f.dir, f.identity));
});

test("startup cleanup publishes the matching receipt before deleting recovery evidence", async (t) => {
  const f = fixture(t);
  const unlink = fs.unlinkSync;
  const mock = t.mock.method(fs, "unlinkSync", (path: fs.PathLike) => {
    if (String(path) === f.registry) assert.ok(readEndReceipt(f.dir, f.identity), "receipt exists before last registry is removed");
    return unlink(path);
  }); syncBuiltinESMExports();
  try {
    const swept = await sweepOrphanedChildren(f.deps); assert.equal(swept.finished, true);
    assert.deepEqual(f.killed, [101, 100]); assert.equal(existsSync(f.registry), false);
    assert.equal(reconcileStartupReceipts(f.root).length, 1);
    const saved = f.journal(); assert.equal(saved.executions[0].processEnded, true);
    assert.equal(saved.executions[0].status, "failed"); assert.equal(saved.executions[0].consumed, false); assert.equal(saved.activeExecutionId, null);
  } finally { mock.mock.restore(); syncBuiltinESMExports(); }
});

test("a reused server PID does not hide the crashed server's run registry", async (t) => {
  const f = fixture(t), path = join(f.dir, `.children-${process.pid}.json`);
  unlinkSync(f.registry);
  writeFileSync(path, JSON.stringify({ owner: { pid: process.pid, created: 5 }, roots: [f.tree] }));
  f.setList([{ pid: process.pid, ppid: 1, created: 50000 }, { pid: 100, ppid: 1, created: 10000 }, { pid: 101, ppid: 100, created: 10010 }]);
  assert.equal((await sweepOrphanedChildren(f.deps)).finished, true);
  assert.ok(readEndReceipt(f.dir, f.identity));
  assert.equal(existsSync(path), false);
  assert.deepEqual(f.killed, [101, 100], "the current server's reused PID is never killed");
});

test("PID reuse never grants ownership of the replacement process or its descendants", async (t) => {
  const f = fixture(t);
  f.setList([{ pid: 100, ppid: 1, created: 50000 }, { pid: 101, ppid: 100, created: 50010 }]);
  assert.equal((await f.recovery.stop(f.run)).state, "confirmed-ended");
  assert.deepEqual(f.killed, []); assert.equal(readEndReceipt(f.dir, f.identity)!.tree.rootCreated, 10000);
});

test("an unobserved root is not adopted after exit when its PID has been reused", async (t) => {
  const f = fixture(t);
  f.setList([]);
  const tracker = createTreeTracker({ ...f.deps, pollMs: 100000 });
  const watch = tracker.watch(100, 10000, false, f.identity);
  await new Promise((done) => setImmediate(done));
  f.setList([{ pid: 100, ppid: 1, created: 10500 }, { pid: 102, ppid: 100, created: 10501 }]);
  assert.equal(await watch.sweep(10600, true), 0);
  assert.deepEqual(f.killed, []);
  assert.equal(readEndReceipt(f.dir, f.identity)!.tree.rootCreated, null);
});

test("wrong-run receipts, aggregate counts and unfinished cleanup cannot reconcile a journal", async (t) => {
  const f = fixture(t);
  publishEndReceipt(f.dir, { ...f.tree, run: { ...f.identity, taskId: "wrong" } });
  assert.throws(() => f.recovery.reconcileConfirmedEnded(f.run), /matching durable/);
  writeFileSync(recoveryPath(f.dir, f.identity), readFileSync(recoveryPath(f.dir, { ...f.identity, taskId: "wrong" })));
  assert.throws(() => f.recovery.reconcileConfirmedEnded(f.run), /matching durable/, "wrong-run receipt under the expected filename is still refused");
  writeFileSync(recoveryPath(f.dir, f.identity), JSON.stringify({ killed: 8, finished: true, processEnded: true }));
  assert.throws(() => f.recovery.reconcileConfirmedEnded(f.run), /matching durable/);
  let resolve!: (list: ProcInfo[]) => void;
  let first = true;
  const delayed = sweepOrphanedChildren({ ...f.deps, capMs: 5, list: () => { if (!first) return Promise.resolve([]); first = false; return new Promise((done) => { resolve = done; }); } });
  // Keep this synthetic test alive until the sweep cap answers.
  const keep = setTimeout(() => {}, 1000);
  const capped = await delayed; clearTimeout(keep);
  assert.equal(capped.finished, false); assert.equal(f.journal().executions[0].processEnded, false);
  assert.throws(() => f.recovery.reconcileConfirmedEnded(f.run), /matching durable/);
  resolve([]); await capped.late;
  assert.equal(f.journal().executions[0].processEnded, false, "late receipt requires explicit matching reconciliation");
  assert.equal(reconcileStartupReceipts(f.root).length, 1);
});

test("a timed-out cleanup keeps the journal brake until its late receipt exists", async (t) => {
  const f = fixture(t);
  let resolve!: (list: ProcInfo[]) => void, first = true;
  const work = sweepOrphanedChildren({ ...f.deps, capMs: 5, list: () => {
    if (!first) return Promise.resolve([]);
    first = false; return new Promise((done) => { resolve = done; });
  } });
  const keep = setTimeout(() => {}, 1000), capped = await work; clearTimeout(keep);
  try {
    assert.equal(capped.finished, false);
    assert.throws(() => f.recovery.reconcileConfirmedEnded(f.run), /matching durable/);
    assert.equal(f.journal().executions[0].processEnded, false);
  } finally { resolve([]); await capped.late; }
  assert.equal(reconcileStartupReceipts(f.root).length, 1);
});

test("partial kill, unreadable list and missing creation time keep recovery unknown", async (t) => {
  const f = fixture(t);
  const bad = createTaskProcessRecovery(f.root, { ...f.deps, kill: async () => false });
  assert.equal((await bad.stop(f.run)).state, "unknown"); assert.equal(readEndReceipt(f.dir, f.identity), null);
  f.setList(null); assert.equal((await f.recovery.recheck(f.run)).state, "unknown");
  f.tree.rootCreated = null; f.install(); f.setList([]);
  assert.equal((await f.recovery.recheck(f.run)).state, "unknown");
  assert.equal(f.journal().executions[0].processEnded, false);
});

test("publication failure retains startup evidence and the live tracker brake", async (t) => {
  const f = fixture(t), rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === recoveryPath(f.dir, f.identity)) throw new Error("receipt publication failed");
    return rename(from, to);
  }); syncBuiltinESMExports();
  const tracker = createTreeTracker({ ...f.deps, pollMs: 100000 }), watch = tracker.watch(100, 10000, false, f.identity);
  await new Promise((done) => setImmediate(done));
  try {
    assert.equal(await watch.sweep(20000, true), null); assert.equal(watch.failed, 1);
    assert.equal(processRecords(f.dir, f.identity).length, 2, "both live and orphan records survive failed publication");
    const swept = await sweepOrphanedChildren(f.deps); assert.equal(swept.unchecked, true);
    assert.equal(existsSync(f.registry), true); assert.equal(f.journal().executions[0].processEnded, false);
    assert.throws(() => f.recovery.reconcileConfirmedEnded(f.run), /matching durable/);
  } finally { mock.mock.restore(); syncBuiltinESMExports(); await watch.sweep(20000, true); }
});

test("late receipt reconciles only its journal entry, never a replacement task or run", (t) => {
  const f = fixture(t, "old-task");
  publishEndReceipt(f.dir, f.tree);
  const replacement = { ...f.run, taskId: "replacement" };
  saveJournal(f.root, "tab", { version: 1, activeExecutionId: "run", executions: [replacement] });
  assert.throws(() => f.recovery.reconcileConfirmedEnded(f.run), /replaced/);
  assert.equal(reconcileStartupReceipts(f.root).length, 0); assert.equal(f.journal().executions[0].processEnded, false);
  // Different run ids can coexist after an explicit unknown release.
  const newer = { ...replacement, id: "new-run" };
  saveJournal(f.root, "tab", { version: 1, activeExecutionId: newer.id, executions: [f.run, newer] });
  const saved = f.recovery.reconcileConfirmedEnded(f.run);
  assert.equal(saved.status, "failed"); assert.equal(f.journal().activeExecutionId, newer.id);
  assert.equal(f.journal().executions[1].processEnded, false);
});

for (const taskId of [null, "archived-task"]) test(`unknown owner release stays separate and recoverable (${taskId ?? "first planner"})`, async (t) => {
  const f = fixture(t, taskId), before = readFileSync(join(f.root, "executions/tab.json"), "utf8");
  const release = f.recovery.releaseUnknown(f.run, { role: "owner", sessionId: "owner" }, "I take responsibility");
  assert.equal(release.processEnded, false); assert.equal(f.recovery.ownerRelease(f.run)!.ownerSessionId, "owner");
  assert.equal(readFileSync(join(f.root, "executions/tab.json"), "utf8"), before);
  assert.equal(f.journal().executions[0].processEnded, false); assert.equal((await f.recovery.recheck(f.run)).state, "running");
  assert.throws(() => f.recovery.releaseUnknown(f.run, { role: "leader" as any, sessionId: "leader" }, "reason"), /Only the owner/);
});

test("restart interrupts work and Git actions without replay or accepting their output", (t) => {
  const f = fixture(t);
  const git = { ...f.run, id: "git-run", kind: "push" as const };
  saveJournal(f.root, "tab", { version: 1, activeExecutionId: "run", executions: [f.run, git] });
  let starts = 0; const mock = t.mock.method(childProcess, "spawn", (() => { starts++; return null; }) as any); syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  invalidateJournal(f.root, "tab");
  const saved = executionJournal(f.root, "tab");
  assert.deepEqual(saved.executions.map((run) => [run.id, run.status, run.processEnded, run.consumed]),
    [["run", "interrupted", false, false], ["git-run", "interrupted", false, false]]);
  assert.equal(starts, 0, "restart never starts a worker or Git action");
  assert.deepEqual(f.killed, []); assert.equal(readEndReceipt(f.dir, f.identity), null);
});

test("startup receipt sweep continues past corrupt journals and failed run publications", (t) => {
  const f = fixture(t), corrupt = join(f.root, "executions", "aaa-corrupt.json");
  f.files.push(corrupt); writeFileSync(corrupt, "invalid");
  const second = { ...f.run, id: "second" };
  f.files.push(recoveryPath(f.dir, { ...f.identity, runId: "second" }));
  saveJournal(f.root, "tab", { version: 1, activeExecutionId: "run", executions: [f.run, second] });
  publishEndReceipt(f.dir, f.tree); publishEndReceipt(f.dir, { ...f.tree, run: { ...f.identity, runId: "second" } });
  const rename = fs.renameSync, warnings: unknown[][] = []; let fail = true;
  const log = t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
  const mock = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === join(f.root, "executions", "tab.json") && fail) { fail = false; throw Error("fixture publication failure"); }
    return rename(from, to);
  }); syncBuiltinESMExports();
  try {
    let recovered: FixedExecution[] = [];
    assert.doesNotThrow(() => { recovered = reconcileStartupReceipts(f.root); });
    assert.deepEqual(recovered.map((run) => run.id), ["second"], "later run is reconciled after failed publication");
    assert.ok(warnings.some((args) => args.includes("aaa-corrupt") && String(args[0]).includes("unchecked journal")), JSON.stringify(warnings));
    assert.ok(warnings.some((args) => args.includes("run") && String(args[0]).includes("unchecked run")), JSON.stringify(warnings));
  } finally { mock.mock.restore(); log.mock.restore(); syncBuiltinESMExports(); }
});
