import "./pack-b-isolation.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync, rmdirSync, lstatSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTreeTracker, type ProcInfo } from "../server/leader-common/process-tree.ts";
import { sweepOrphanedChildren } from "../server/leader-common/orphans.ts";
import { inspectTree, readEndReceipt, processRecords, recoveryPath, type ProcessRecord } from "../server/leader-common/process-receipts.ts";
import { createTaskProcessRecovery, reconcileStartupReceipts } from "../server/fixed-crew/task-process-recovery.ts";
import { saveJournal, readJournalSnapshot, type FixedExecution } from "../server/fixed-crew/task-execution.ts";

// A fake machine: the list is what the "PC" shows now; a kill removes only that pid (like one taskkill without /T), and `onKill` can change the PC mid-kill.
function world(t: any, record: Partial<ProcessRecord> = {}, initial: ProcInfo[] = [{ pid: 100, ppid: 1, created: 10000 }]) {
  const root = mkdtempSync(join(tmpdir(), "cc-af-recovery-")), dir = join(root, "logs");
  mkdirSync(dir); mkdirSync(join(root, "executions"));
  const run: FixedExecution = { id: "run", tabId: "tab", taskId: null, planVersion: 0, role: "planner", selectedSlot: "planner", selectionReason: "Assigned",
    assignment: { cli: "codex", model: "gpt-6.1-sol", effort: "medium" }, kind: "planning", status: "running", processEnded: false, consumed: false, logPath: null };
  const identity = { runId: run.id, tabId: run.tabId, taskId: null };
  const tree: ProcessRecord = { pid: 100, rootCreated: 10000, known: [], run: identity, ...record };
  const registry = join(dir, ".children-987654321.json");
  const write = (body: unknown = { owner: { pid: 987654321, created: 5 }, roots: [tree] }) => writeFileSync(registry, typeof body === "string" ? body : JSON.stringify(body));
  write(); saveJournal(root, "tab", { version: 1, activeExecutionId: "run", executions: [run] });
  const m = { list: initial as ProcInfo[] | null, killed: [] as number[], listCalls: 0, failListAt: new Set<number>(), onKill: undefined as undefined | ((pid: number) => boolean | "keep" | void) };
  const deps = {
    list: async () => { m.listCalls++; return m.failListAt.has(m.listCalls) || !m.list ? null : structuredClone(m.list); },
    kill: async (pid: number) => { m.killed.push(pid); const said = m.onKill?.(pid); if (said === false) return false; if (said !== "keep") m.list = m.list?.filter((p) => p.pid !== pid) ?? null; return true; },
    registryDir: () => dir,
  };
  const extra: string[] = [];
  const files = [registry, join(dir, `.children-${process.pid}.json`), join(dir, `.children-${process.pid}.json.tmp`), join(root, "executions/tab.json"), recoveryPath(dir, identity), recoveryPath(dir, identity, "release")];
  t.after(() => {
    for (const path of new Set([...files, ...extra])) { try { unlinkSync(path); } catch (e) { if ((e as any).code !== "ENOENT") throw e; } }
    for (const path of [dir, join(root, "executions"), root]) { assert.equal(lstatSync(path).isSymbolicLink(), false); rmdirSync(path); }
  });
  return { root, dir, run, tree, identity, registry, write, m, deps, extra, recovery: createTaskProcessRecovery(root, deps),
    receipt: () => readEndReceipt(dir, identity), journal: () => readJournalSnapshot(root, "tab") };
}
const proc = (pid: number, ppid: number, created: number): ProcInfo => ({ pid, ppid, created });

test("a child the tracker never recorded is found and stopped, and lands in the receipt", async (t) => {
  const f = world(t, { known: [] }, [proc(100, 1, 10000), proc(101, 100, 10010)]);
  assert.equal((await f.recovery.recheck(f.run)).state, "running", "an unrecorded live child is not an ended tree");
  assert.equal(f.receipt(), null);
  const result = await f.recovery.stop(f.run);
  assert.equal(result.state, "confirmed-ended");
  assert.deepEqual(f.m.killed, [101, 100], "the discovered child first, the root last");
  assert.deepEqual(f.receipt()!.tree.known, [[101, 10010]]);
  assert.equal(reconcileStartupReceipts(f.root).length, 1, "the public startup reconciliation accepts that receipt");
  assert.equal(f.journal().executions[0].processEnded, true);
});

test("a grandchild below a recorded child is found and stopped in order", async (t) => {
  const f = world(t, { known: [[101, 10010]] }, [proc(100, 1, 10000), proc(101, 100, 10010), proc(102, 101, 10020), proc(103, 102, 10030)]);
  assert.equal((await f.recovery.stop(f.run)).state, "confirmed-ended");
  assert.deepEqual(f.m.killed, [101, 102, 103, 100]);
  assert.deepEqual(f.receipt()!.tree.known, [[101, 10010], [102, 10020], [103, 10030]]);
});

test("a root that already ended: its unrecorded child is stopped only when created during its life", async (t) => {
  const f = world(t, { startedAt: 9990, rootExitedAt: 10500, known: [] }, [proc(150, 100, 10200), proc(151, 100, 20000), proc(152, 100, 9000)]);
  assert.equal((await f.recovery.recheck(f.run)).state, "running");
  assert.equal((await f.recovery.stop(f.run)).state, "confirmed-ended");
  assert.deepEqual(f.m.killed, [150], "a child created after the root ended, or before it started, belongs to somebody else");
});

test("PID reuse: a process that took the root pid and its children are never touched, a child from before the reuse still is", async (t) => {
  const f = world(t, { known: [[101, 10010]] }, [proc(100, 1, 50000), proc(101, 100, 50010), proc(160, 100, 10200), proc(170, 100, 50100)]);
  assert.equal((await f.recovery.stop(f.run)).state, "confirmed-ended");
  assert.deepEqual(f.m.killed, [160], "only the child created while the recorded root could still be its parent");
  assert.equal(f.receipt()!.tree.rootCreated, 10000);
});

test("missing identity bounds keep the record unknown: legacy record, unbounded root end, unreadable creation time", async (t) => {
  const legacy = world(t, { rootCreated: null, rootExitedAt: 10500, known: [] }, [proc(150, 100, 10200)]);
  assert.equal((await legacy.recovery.recheck(legacy.run)).state, "unknown");
  assert.equal((await legacy.recovery.stop(legacy.run)).state, "unknown");
  assert.deepEqual(legacy.m.killed, []); assert.equal(legacy.receipt(), null); assert.equal(existsSync(legacy.registry), true);
  const unbounded = world(t, { known: [] }, [proc(150, 100, 10200)]);
  assert.equal((await unbounded.recovery.stop(unbounded.run)).state, "unknown", "root gone, no exit time, no reuse: the child cannot be proved ours or not");
  assert.deepEqual(unbounded.m.killed, []); assert.equal(unbounded.receipt(), null);
  const unreadable = world(t, { known: [[101, 10010]] }, [proc(100, 1, 10000), proc(101, 100, 10010), proc(102, 101, 0)]);
  assert.equal((await unreadable.recovery.stop(unreadable.run)).state, "unknown");
  assert.deepEqual(unreadable.m.killed, []);
  for (const bad of [0, 1.5, -3, "7"]) {
    const invalid = world(t, { startedAt: bad as any }, [proc(100, 1, 10000)]);
    assert.equal((await invalid.recovery.recheck(invalid.run)).state, "unknown", `startedAt ${bad}`);
    assert.deepEqual(invalid.m.killed, []);
  }
});

test("a root never seen in a list is bounded by its persisted spawn time", async (t) => {
  // A process at the root pid inside the spawn window is NOT adopted as the root: it may be a stranger that took the pid.
  const seen = world(t, { rootCreated: null, startedAt: 10000, known: [] }, [proc(100, 1, 10100), proc(101, 100, 10110)]);
  assert.equal((await seen.recovery.stop(seen.run)).state, "unknown");
  assert.deepEqual(seen.m.killed, [], "never adopted by the spawn window alone"); assert.equal(seen.receipt(), null); assert.equal(existsSync(seen.registry), true);
  const far = world(t, { rootCreated: null, startedAt: 10000, known: [] }, [proc(100, 1, 40000), proc(101, 100, 40010)]);
  assert.equal((await far.recovery.stop(far.run)).state, "unknown", "a process far outside the window is not adopted, and no exit time bounds the root");
  assert.deepEqual(far.m.killed, []);
  const gone = world(t, { rootCreated: null, startedAt: 10000, rootExitedAt: 10600, known: [] }, [proc(201, 100, 10300), proc(202, 100, 10900)]);
  assert.equal((await gone.recovery.stop(gone.run)).state, "confirmed-ended");
  assert.deepEqual(gone.m.killed, [201]); assert.equal(gone.receipt()!.tree.rootCreated, null);
});

test("a kill that is only a request, or a child born during the kills, is not an end", async (t) => {
  const stays = world(t, { known: [[101, 10010]] }, [proc(100, 1, 10000), proc(101, 100, 10010)]);
  stays.m.onKill = (pid) => (pid === 101 ? "keep" : undefined); // the kill is accepted, the process stays
  assert.equal((await stays.recovery.stop(stays.run)).state, "unknown", "a fresh list still shows the child");
  assert.equal(stays.receipt(), null); assert.equal(stays.journal().executions[0].processEnded, false);
  const born = world(t, { known: [[101, 10010]] }, [proc(100, 1, 10000), proc(101, 100, 10010)]);
  born.m.onKill = (pid) => { if (pid === 100) born.m.list!.push(proc(300, 100, 10500)); };
  assert.equal((await born.recovery.stop(born.run)).state, "unknown", "a process the root started while it was being stopped");
  assert.equal(born.receipt(), null);
  const refused = world(t, { known: [[101, 10010]] }, [proc(100, 1, 10000), proc(101, 100, 10010)]);
  refused.m.onKill = () => false;
  assert.equal((await refused.recovery.stop(refused.run)).state, "unknown"); assert.deepEqual(refused.m.killed, [101], "stops at the first refused kill");
});

test("the creation identity is checked again right before each kill", async (t) => {
  const f = world(t, { known: [[101, 10010]] }, [proc(100, 1, 10000), proc(101, 100, 10010)]);
  // While 101 is being stopped the root dies and a stranger takes pid 100: the root pid is not killed.
  f.m.onKill = (pid) => { if (pid === 101) f.m.list = [proc(100, 1, 77777)]; };
  const result = await f.recovery.stop(f.run);
  assert.deepEqual(f.m.killed, [101], "pid 100 is a different process now");
  assert.equal(result.state, "confirmed-ended");
});

test("an unreadable list before, between or after the kills confirms nothing", async (t) => {
  for (const [name, at, killed] of [["before", 1, []], ["between", 2, []], ["after", 4, [101, 100]]] as const) {
    const f = world(t, { known: [[101, 10010]] }, [proc(100, 1, 10000), proc(101, 100, 10010)]);
    f.m.failListAt.add(at);
    assert.equal((await f.recovery.stop(f.run)).state, "unknown", name);
    assert.deepEqual(f.m.killed, killed, name); assert.equal(f.receipt(), null, name); assert.equal(existsSync(f.registry), true, name);
  }
  const f = world(t); f.m.list = null;
  assert.equal((await f.recovery.recheck(f.run)).state, "unknown");
});

test("a registry that cannot be read or has the wrong shape leaves the run unknown and the file alone", async (t) => {
  for (const body of ['{"owner":{"pid":1},"roots":[null]}', '{"owner":{"pid":1},"roots":"x"}', "null", "{ not json"]) {
    const f = world(t); f.write(body);
    assert.equal((await f.recovery.recheck(f.run)).state, "unknown", body);
    assert.equal((await f.recovery.stop(f.run)).state, "unknown", body);
    assert.equal(readFileSync(f.registry, "utf8"), body); assert.deepEqual(f.m.killed, []);
  }
  const g = world(t); unlinkSync(g.registry); g.extra.push(g.registry);
  assert.deepEqual(processRecords(g.dir, g.identity), []);
  assert.equal((await g.recovery.recheck(g.run)).state, "unknown");
});

test("startup sweep: damaged JSON is removed, wrong shapes and unreadable files are kept and reported", async (t) => {
  const f = world(t);
  const swept = async () => sweepOrphanedChildren({ ...f.deps, list: async () => [] });
  f.write("{ not json");
  let result = await swept();
  assert.deepEqual({ unchecked: result.unchecked, there: existsSync(f.registry) }, { unchecked: false, there: false }, "deliberate removal of damaged JSON");
  for (const body of ["[]", "null", "42", '{"owner":{"pid":"x"},"roots":[]}', '{"owner":{"pid":5},"roots":"no"}', '{"owner":{"pid":5},"roots":[null]}', '{"roots":[]}']) {
    f.write(body); result = await swept();
    assert.deepEqual({ unchecked: result.unchecked, there: existsSync(f.registry) }, { unchecked: true, there: true }, body);
  }
  unlinkSync(f.registry); mkdirSync(f.registry); // a directory where the file should be: reading fails with a real filesystem error
  try { result = await swept(); assert.equal(result.unchecked, true); assert.equal(lstatSync(f.registry).isDirectory(), true); }
  finally { rmdirSync(f.registry); f.write(); }
  const gone = await sweepOrphanedChildren({ ...f.deps, registryDir: () => join(f.root, "nothing-here") });
  assert.deepEqual({ unchecked: gone.unchecked, finished: gone.finished }, { unchecked: false, finished: true }, "a missing logs folder is harmless");
});

test("startup sweep reports a folder it cannot list and a file it cannot remove, but not one that is already gone", async (t) => {
  const f = world(t);
  const readdir = fs.readdirSync, unlink = fs.unlinkSync;
  let dirFailure: string | null = null, unlinkFailure: string | null = null;
  const dirMock = t.mock.method(fs, "readdirSync", (...args: any[]) => { if (dirFailure && String(args[0]) === f.dir) throw Object.assign(new Error("injected"), { code: dirFailure }); return (readdir as any)(...args); });
  const unlinkMock = t.mock.method(fs, "unlinkSync", (path: fs.PathLike) => { if (unlinkFailure && String(path) === f.registry) throw Object.assign(new Error("injected"), { code: unlinkFailure }); return unlink(path); });
  syncBuiltinESMExports();
  try {
    f.write("{ not json");
    const sweep = () => sweepOrphanedChildren({ ...f.deps, list: async () => [] });
    dirFailure = "EACCES"; assert.equal((await sweep()).unchecked, true, "listing failed"); dirFailure = null;
    dirFailure = "ENOENT"; assert.equal((await sweep()).unchecked, false, "no folder is harmless"); dirFailure = null;
    unlinkFailure = "EBUSY"; assert.equal((await sweep()).unchecked, true, "removal failed");
    assert.equal(existsSync(f.registry), true);
    unlinkFailure = "ENOENT"; assert.equal((await sweep()).unchecked, false, "already gone is harmless"); unlinkFailure = null;
  } finally { dirMock.mock.restore(); unlinkMock.mock.restore(); syncBuiltinESMExports(); }
});

test("startup sweep: a crashed server's unrecorded descendants are stopped and receipted, and a legacy run root is left unknown", async (t) => {
  const f = world(t, { known: [[101, 10010]] });
  f.m.list = [proc(100, 1, 10000), proc(101, 100, 10010), proc(102, 101, 10020), proc(103, 100, 10030)];
  const result = await sweepOrphanedChildren(f.deps);
  assert.deepEqual({ finished: result.finished, unchecked: result.unchecked, killed: result.killed }, { finished: true, unchecked: false, killed: 4 });
  assert.deepEqual(f.m.killed, [101, 103, 102, 100]); assert.deepEqual(f.receipt()!.tree.known, [[101, 10010], [103, 10030], [102, 10020]]);
  assert.equal(existsSync(f.registry), false);
  const legacy = world(t, { rootCreated: null, known: [] }, [proc(100, 1, 10100)]);
  const kept = await sweepOrphanedChildren(legacy.deps);
  assert.equal(kept.unchecked, true); assert.deepEqual(legacy.m.killed, []); assert.equal(existsSync(legacy.registry), true); assert.equal(legacy.receipt(), null);
});

test("startup sweep: a leader root's unrecorded grandchild is stopped, and a refused kill is reported with the file kept", async (t) => {
  const f = world(t, { run: undefined, known: [[101, 10010]] });
  f.m.list = [proc(100, 1, 10000), proc(101, 100, 10010), proc(102, 101, 10020)];
  const result = await sweepOrphanedChildren(f.deps);
  assert.deepEqual(f.m.killed, [102, 101, 100], "the real kill order: deepest first"); assert.equal(result.unchecked, false); assert.equal(existsSync(f.registry), false);
  const refused = world(t, { run: undefined, known: [] }, [proc(100, 1, 10000)]);
  refused.m.onKill = () => false;
  const kept = await sweepOrphanedChildren(refused.deps);
  assert.equal(kept.unchecked, true); assert.equal(existsSync(refused.registry), true);
});

test("the tracker persists the root's spawn time, and a crash after an unseen root with a live process at its pid is kept unknown", async (t) => {
  const f = world(t, {}, []);
  const tracker = createTreeTracker({ ...f.deps, pollMs: 100000 });
  const watch = tracker.watch(100, 10000, false, f.identity);
  await new Promise((done) => setImmediate(done));
  const mine = join(f.dir, `.children-${process.pid}.json`);
  const written = JSON.parse(readFileSync(mine, "utf8"));
  assert.equal(written.roots[0].startedAt, 10000); assert.equal(written.roots[0].rootCreated, null);
  // The server dies without having seen the root. The registry moves to a dead owner; the root and a child it started are alive.
  unlinkSync(f.registry); f.extra.push(mine);
  writeFileSync(f.registry, JSON.stringify({ ...written, owner: { pid: 987654321, created: 5 } }));
  f.m.list = [proc(100, 1, 10100), proc(101, 100, 10110)];
  const result = await sweepOrphanedChildren(f.deps);
  assert.equal(result.unchecked, true, "a live process at an unidentified root pid is not adopted, so nothing is proved");
  assert.deepEqual(f.m.killed, []); assert.equal(f.receipt(), null); assert.equal(existsSync(f.registry), true);
  // The live receipt carries it too.
  const second = world(t, {}, [proc(100, 1, 10000)]);
  const live = createTreeTracker({ ...second.deps, pollMs: 100000 }).watch(100, 10000, false, second.identity);
  await new Promise((done) => setImmediate(done));
  assert.equal(await live.sweep(20000, true), 1);
  assert.equal(second.receipt()!.tree.startedAt, 10000); second.extra.push(join(second.dir, `.children-${process.pid}.json`));
});

test("inspectTree never changes its input and only trusts exact identities", () => {
  const record: ProcessRecord = { pid: 100, rootCreated: 10000, known: [[101, 10010]] };
  const before = structuredClone(record);
  const seen = inspectTree(record, [proc(100, 1, 10000), proc(101, 1, 10011), proc(102, 100, 10020)]);
  assert.deepEqual(record, before);
  assert.deepEqual(seen.live, [[102, 10020], [100, 10000]], "101 now has another creation time and is not the recorded process");
  assert.equal(seen.state, "running");
});

const leaderWorld = (t: any, record: Partial<ProcessRecord>, list: ProcInfo[]) => world(t, { run: undefined, ...record }, list);

test("startup sweep, leader roots: an unidentified root with a live process is kept and reported, and one with nothing alive is removed", async (t) => {
  const live = leaderWorld(t, { rootCreated: null, known: [] }, [proc(100, 1, 10100)]);
  const kept = await sweepOrphanedChildren(live.deps);
  assert.deepEqual({ unchecked: kept.unchecked, killed: kept.killed, there: existsSync(live.registry) }, { unchecked: true, killed: 0, there: true });
  assert.deepEqual(live.m.killed, []);
  const window = leaderWorld(t, { rootCreated: null, startedAt: 10000, known: [] }, [proc(100, 1, 10100), proc(101, 100, 10110)]);
  const reused = await sweepOrphanedChildren(window.deps);
  assert.equal(reused.unchecked, true, "a pid reused inside the spawn window is not the root"); assert.deepEqual(window.m.killed, []); assert.equal(existsSync(window.registry), true);
  const unbounded = leaderWorld(t, { known: [[101, 10010]] }, [proc(101, 100, 10010), proc(150, 100, 10200)]); // root gone, no exit time: 150 cannot be proved ours or not
  const held = await sweepOrphanedChildren(unbounded.deps);
  assert.deepEqual({ unchecked: held.unchecked, there: existsSync(unbounded.registry) }, { unchecked: true, there: true });
  assert.deepEqual(unbounded.m.killed, [], "an unknown tree is decided before any kill, so even the provable child is left");
  const nothing = leaderWorld(t, { rootCreated: null, known: [] }, [proc(500, 1, 20000)]);
  const done = await sweepOrphanedChildren(nothing.deps);
  assert.deepEqual({ unchecked: done.unchecked, killed: done.killed, there: existsSync(nothing.registry) }, { unchecked: false, killed: 0, there: false }, "nothing can belong to it: no dead end");
  assert.deepEqual(nothing.m.killed, []);
});

test("startup sweep, leader roots: the pid is checked again before each kill, and the end is confirmed by a list after the kills", async (t) => {
  const tree = [proc(100, 1, 10000), proc(101, 100, 10010), proc(102, 101, 10020)];
  const swapped = leaderWorld(t, { known: [[101, 10010]] }, tree);
  swapped.m.onKill = (pid) => { if (pid === 101) swapped.m.list = [proc(100, 1, 77777)]; }; // the root dies and a stranger takes its pid between two kills
  const result = await sweepOrphanedChildren(swapped.deps);
  assert.deepEqual(swapped.m.killed, [102, 101], "deepest first, and the replacement at pid 100 is never killed");
  assert.deepEqual({ unchecked: result.unchecked, killed: result.killed, there: existsSync(swapped.registry) }, { unchecked: false, killed: 2, there: false });
  const survives = leaderWorld(t, { known: [[101, 10010]] }, tree.slice(0, 2));
  survives.m.onKill = (pid) => (pid === 101 ? "keep" : undefined); // accepted, but the process stays
  const kept = await sweepOrphanedChildren(survives.deps);
  assert.deepEqual(survives.m.killed, [101, 100]);
  assert.deepEqual({ unchecked: kept.unchecked, there: existsSync(survives.registry) }, { unchecked: true, there: true }, "a kill request alone never removes the file");
});

test("the live tracker kills deepest first and never the replacement of a pid that changed hands between two kills", async (t) => {
  const f = world(t, {}, [proc(100, 1, 10000), proc(101, 100, 10010), proc(102, 101, 10020)]);
  const tracker = createTreeTracker({ ...f.deps, pollMs: 100000 });
  const watch = tracker.watch(100, 10000);
  await new Promise((done) => setImmediate(done));
  f.extra.push(join(f.dir, `.children-${process.pid}.json`));
  f.m.onKill = (pid) => { if (pid === 102) f.m.list = [proc(100, 1, 77777), proc(101, 100, 10010)]; }; // the root dies, a stranger takes pid 100, 101 is still ours
  await watch.sweep(20000);
  assert.deepEqual(f.m.killed, [102, 101], "the stranger at pid 100 is not killed");
  const ordered = world(t, {}, [proc(100, 1, 10000), proc(101, 100, 10010), proc(102, 101, 10020)]);
  const second = createTreeTracker({ ...ordered.deps, pollMs: 100000 }).watch(100, 10000);
  await new Promise((done) => setImmediate(done));
  ordered.extra.push(join(ordered.dir, `.children-${process.pid}.json`));
  await second.sweep(20000);
  assert.deepEqual(ordered.m.killed, [102, 101, 100], "the real kill order of the live tracker");
});
