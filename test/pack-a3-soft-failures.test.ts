import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { execFileSync } from "node:child_process";
import { setup, state, fixedTaskMessages } from "./pack-a-fix8-fixture.ts";
import { setEnv } from "./temp-root.ts";
import { setGitProcessBoundaryForTests } from "../server/fixed-crew/git-process.ts";
import { allocateTaskScratch, ledgerPath, scratchInstructions } from "../server/fixed-crew/task-scratch.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { rejectFixedLaunch } from "../server/main/fixed-task-launch.ts";
import { reconcileTaskExecution, ownerRecoverExecution } from "../server/main/task-execution-recovery.ts";
import { fixedGitOperations } from "../server/main/fixed-task-actions.ts";
import { publishEndReceipt } from "../server/leader-common/process-receipts.ts";

function failingGit(t: any, code: number, message: string) {
  const restore = setEnv({ CC_TEST_FAKE_CLI: "1" });
  setGitProcessBoundaryForTests({ spawn: (() => {
    const child: any = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
    process.nextTick(() => { child.stderr.write(message); child.exitCode = code; child.emit("exit", code, null); child.emit("close", code, null); });
    return child;
  }) as any, watch: () => ({ sweep: async () => 0, failed: 0 }) as any });
  t.after(() => { setGitProcessBoundaryForTests(); restore(); });
}
const git = (folder: string, ...args: string[]) => execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
function metadata(folder: string): [string, string][] {
  return fs.readdirSync(folder).flatMap((name) => {
    const file = join(folder, name), info = fs.lstatSync(file);
    return info.isDirectory() ? metadata(file) : [[file, fs.readFileSync(file).toString("base64")]] as [string, string][];
  });
}

test("dubious ownership Git failure allows allocation without any metadata write", async (t) => {
  const f = await setup(t); git(f.project, "init"); const before = metadata(join(f.project, ".git"));
  failingGit(t, 128, "fatal: detected dubious ownership in repository");
  let row: Awaited<ReturnType<typeof allocateTaskScratch>>;
  await assert.doesNotReject(async () => { row = await allocateTaskScratch(f.root, f.project, "tab1", "dubious", f.get().id); });
  assert.equal(row.ignore, "not ignored"); assert.equal(row.state, "ready");
  assert.match(row.ignoreDetail!, /repository discovery failed/); assert.match(scratchInstructions(row), /Git ignore detail: Scratch repository discovery failed/);
  assert.match(scratchInstructions(row), /NOT ignored.*stage or commit/);
  assert.deepEqual(metadata(join(f.project, ".git")), before);
});

test("separate Git metadata gitfile allows allocation and writes no excludes", async (t) => {
  const f = await setup(t), separate = join(f.root, "metadata");
  git(f.project, "init", "--separate-git-dir", separate);
  assert.equal(fs.lstatSync(join(f.project, ".git")).isFile(), true);
  const before = metadata(separate);
  let row: Awaited<ReturnType<typeof allocateTaskScratch>>;
  await assert.doesNotReject(async () => { row = await allocateTaskScratch(f.root, f.project, "tab1", "separate", f.get().id); });
  assert.equal(row.ignore, "not ignored"); assert.deepEqual(metadata(separate), before);
});

test("unsafe hardlinked exclude allows allocation without modifying metadata or its alias", async (t) => {
  const f = await setup(t); git(f.project, "init");
  const alias = join(f.project, "exclude-alias"), exclude = join(f.project, ".git", "info", "exclude");
  fs.linkSync(exclude, alias); const before = metadata(join(f.project, ".git")), bytes = fs.readFileSync(alias);
  let row: Awaited<ReturnType<typeof allocateTaskScratch>>;
  await assert.doesNotReject(async () => { row = await allocateTaskScratch(f.root, f.project, "tab1", "unsafe-exclude", f.get().id); });
  assert.equal(row.ignore, "not ignored"); assert.deepEqual(metadata(join(f.project, ".git")), before); assert.deepEqual(fs.readFileSync(alias), bytes);
});

for (const mode of ["reject", "reconcile", "abandon"]) test(`corrupt scratch ledger does not block ${mode} or replace its result`, async (t) => {
  const f = await setup(t); f.approve(); const runId = f.action("build");
  if (mode !== "reject") f.apply({ type: "start", executionId: runId });
  const run = f.journalRun(runId); run.status = mode === "reject" ? "failed" : "interrupted";
  saveJournal(f.root, "tab1", { version: 1, activeExecutionId: runId, executions: [run] });
  await allocateTaskScratch(f.root, f.project, "tab1", runId, f.get().id);
  fs.writeFileSync(ledgerPath(f.root, "tab1", runId), "{invalid JSON");
  const errors: string[] = []; t.mock.method(console, "error", (...args: any[]) => errors.push(args.join(" ")));
  if (mode === "reject") {
    const original = new Error("original launch failure");
    const launch = async () => { try { throw original; } catch (error) { rejectFixedLaunch("tab1", runId); throw error; } };
    await assert.rejects(launch, (error) => error === original, "launch rejection must preserve the original error");
    assert.equal(executionJournal(f.root, "tab1").activeExecutionId, null);
    assert.equal(executionJournal(f.root, "tab1").executions.at(-1)!.processEnded, true);
  } else if (mode === "reconcile") {
    assert.doesNotThrow(() => reconcileTaskExecution(f.actor, f.expected(), runId, "Abandon rejected output"));
    assert.equal(executionJournal(f.root, "tab1").executions.at(-1)!.consumed, true);
  } else {
    publishEndReceipt(join(f.root, "logs"), { pid: 12345, rootCreated: 1, known: [], run: { runId, tabId: "tab1", taskId: f.get().id } });
    await assert.doesNotReject(() => ownerRecoverExecution({ tabId: "tab1", runId, taskId: f.get().id, planVersion: 1, expected: f.expected() }, "abandon", "Abandon rejected output"));
    assert.equal(executionJournal(f.root, "tab1").executions.at(-1)!.consumed, true);
  }
  assert.equal(executionJournal(f.root, "tab1").activeExecutionId, null);
  assert.ok(f.replies.some((entry) => entry.type === "error" && /Scratch cleanup queue failed:/.test(entry.message)), "queue failure must be owner-visible");
  assert.ok(errors.some((line) => line.includes("Scratch cleanup queue failed")), "queue failure must be logged");
});

test("shipping discovery failure still returns task and permits Keep local approval", async (t) => {
  const f = await setup(t, { shipping: [] }); failingGit(t, 129, "injected Git failure");
  const handlers = new Map(fixedTaskMessages());
  await assert.doesNotReject(async () => handlers.get("getFixedTask")!(f.ws, { type: "getFixedTask", requestId: "failed-offer", tabId: "tab1" }));
  const reply = f.replies.findLast((entry) => entry.requestId === "failed-offer");
  assert.equal(reply.task.id, f.get().id); assert.deepEqual(reply.task.openFixIds, []);
  assert.equal(reply.shippingOffer.push, false); assert.equal(reply.shippingOffer.commit, false);
  assert.deepEqual(reply.shippingOffer.defaults, []);
  assert.match(reply.shippingOffer.unavailable, /Shipping choices unavailable: .*Keep local is still possible/);
  await assert.doesNotReject(async () => handlers.get("approveFixedPlan")!(f.ws, { type: "approveFixedPlan", ...f.expected(), shipping: [], offerDigest: reply.shippingOffer.digest }));
  assert.ok(f.get().ownerScopeApproval); assert.deepEqual(f.get().plan.shipping, []);
  assert.equal(state.pendingApprovals.size, 0);
});


test("Keep local approval tolerates different shipping discovery errors", async (t) => {
  const f = await setup(t, { shipping: [] });
  let calls = 0;
  t.mock.method(fixedGitOperations, "register", () => { throw new Error(++calls === 1 ? "first discovery timeout" : "second discovery unavailable"); });
  const handlers = new Map(fixedTaskMessages());
  await handlers.get("getFixedTask")!(f.ws, { type: "getFixedTask", requestId: "changing-offer", tabId: "tab1" });
  const reply = f.replies.findLast((entry) => entry.requestId === "changing-offer");
  assert.match(reply.shippingOffer.unavailable, /first discovery timeout/);
  await assert.doesNotReject(async () => handlers.get("approveFixedPlan")!(f.ws, {
    type: "approveFixedPlan", ...f.expected(), shipping: [], offerDigest: reply.shippingOffer.digest,
  }), "different failure details must not change the Keep local offer digest");
  assert.equal(calls, 2); assert.ok(f.get().ownerScopeApproval); assert.deepEqual(f.get().plan.shipping, []);
});


test("post-start state failure preserves the live launch and scratch", async (t) => {
  const { syncBuiltinESMExports } = await import("node:module");
  const cp = (await import("node:child_process")).default;
  const { launchFixedAction } = await import("../server/main/fixed-task-tools.ts");
  const { readTaskScratch } = await import("../server/fixed-crew/task-scratch.ts");
  const { isRunning } = await import("../server/runner.ts");
  const f = await setup(t); f.approve();
  state.setLaunchSafety({ blocked: [], uncertain: [], released: [], notices: [], live: [], timestamps: [], nextNoticeId: 1 } as any);
  for (const [slot, assignment] of Object.entries(f.seats)) f.tab.fixedCrew!.preferences[slot].assignment = assignment;
  const bin = join(f.root, "bin"); fs.mkdirSync(bin); for (const cli of ["codex", "claude", "opencode"]) fs.writeFileSync(join(bin, cli + ".cmd"), "fake");
  t.after(setEnv({ PATH: bin + ";" + process.env.PATH, CC_TEST_FAKE_CLI: "1" }));
  const child: any = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
  const mock = t.mock.method(cp, "spawn", (() => child) as any); syncBuiltinESMExports();
  let armed = false, threw = false;
  const send = f.ws.send;
  f.ws.send = (raw: string) => { if (JSON.parse(raw).type === "leaderLaunch") armed = true; send(raw); };
  const snapshot = state.settingsService.snapshot.bind(state.settingsService);
  t.mock.method(state.settingsService, "snapshot", () => {
    if (armed && !threw) { threw = true; throw new Error("post-start state failure"); }
    return snapshot();
  });
  t.mock.method(console, "error", () => {});
  let runId: string | undefined;
  try {
    let result: Awaited<ReturnType<typeof launchFixedAction>>;
    await assert.doesNotReject(async () => { result = await launchFixedAction(f.actor, f.expected(), { kind: "build", route: "normal", change: "none" }, "Build approved work"); }, "post-start broadcast failure must return the successful launch");
    runId = result.runId;
    assert.equal(threw, true, "state failure injection must run after launchWorker succeeds");
    assert.equal(isRunning(runId), true, "worker is still live");
    rejectFixedLaunch("tab1", runId); // A nested post-spawn journal failure must also never confirm a live tree.
    const run = executionJournal(f.root, "tab1").executions.find(run => run.id === runId)!;
    assert.equal(run.processEnded, false, "live worker must not acquire confirmed tree end");
    assert.notEqual(run.status, "failed", "state failure must not reject a started launch");
    assert.equal(readTaskScratch(f.root, "tab1", runId, false).cleanup, undefined, "live scratch must have no cleanup intent");
  } finally {
    runId ??= executionJournal(f.root, "tab1").executions.at(-1)?.id;
    mock.mock.restore(); syncBuiltinESMExports();
    child.exitCode = 0; child.emit("exit", 0, null); child.stdout.end(); child.stderr.end(); child.emit("close", 0, null);
    const until = Date.now() + 5000;
    while (runId && isRunning(runId) && Date.now() < until) await new Promise(ok => setTimeout(ok, 10));
    if (runId) assert.equal(isRunning(runId), false, "fake worker released");
  }
});
