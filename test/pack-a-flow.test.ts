import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { FIXED_CREW } from "../server/fixed-crew/roster.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";
import { listProcesses, drainProcessTreeHelpers } from "../server/leader-common/process-tree.ts";
import { recoveryPath } from "../server/leader-common/process-receipts.ts";

type Fixture = Awaited<ReturnType<typeof fixedServer>>;
const oneModel = { cli: "opencode", model: "opencode/mimo-v2.6-flash-free", effort: "max" };
let sequence = 0;
async function message(f: Fixture, type: string, args: any = {}) {
  const requestId = `a6-${++sequence}`, from = f.c.messages.length;
  f.c.send({ type, requestId, tabId: "fixed", ...args });
  const reply = await f.c.wait(() => f.c.messages.slice(from).find(m => m.requestId === requestId), type);
  console.log("A6 protocol matched:", type, JSON.stringify(reply.type === "workflowGates" ? { revision: reply.revision, offGates: reply.offGates } : reply));
  return reply;
}
async function gate(f: Fixture, gateId: string, enabled: boolean | null, type = "setTabGateOverride") {
  const current = await message(f, "getWorkflowGates");
  return message(f, type, { gateId, enabled, revision: current.revision, ...(type === "setGlobalGateDefault" ? {} : { expected: f.expected() }),
    ...(enabled === false ? { confirmation: { confirmed: true, consequence: GATE_CATALOG.find(g => g.id === gateId)!.offConsequence } } : {}) });
}
async function execute(f: Fixture, kind: string, options: any = {}, extras: any = {}) {
  f.worker(options);
  const result = await f.action(kind, extras); assert.equal(result.ok, true, result.text);
  if (!["checkpoint", "commit"].includes(kind)) await f.ended(result.value.runId);
  if (kind === "build") {
    const item = await f.c.wait(() => f.c.tab("fixed").leaderContinuations.find((c: any) => c.runId === result.value.runId), "unconsumed worker Continue");
    const before = f.c.tab("fixed").runs.length;
    assert.equal((await message(f, "continue_leader", { runId: item.runId, taskId: item.taskId, planVersion: item.planVersion, leaderInstanceId: item.leaderInstanceId })).type, "leaderContinuation");
    assert.equal(f.c.tab("fixed").runs.length, before);
    assert.equal(f.task().executions.find((e: any) => e.id === item.runId).verified, false, "Continue did not accept worker evidence");
  }
  const verified = await f.verify(result.value.runId, kind === "check" ? "focused" : null);
  assert.equal(verified.ok, true, verified.text);
  return result.value.runId;
}
async function owned(f: Fixture) {
  const processes = await listProcesses(); assert.ok(processes, "native process listing FOUND");
  const server = processes.find(p => p.pid === f.server.child.pid); assert.ok(server, "owned server FOUND with creation time");
  return [server];
}
async function closeWithProof(f: Fixture, started: any[]) {
  let children: ReturnType<Fixture["children"]> = [];
  try {
  for (const name of readdirSync(join(f.server.data, "logs")).filter(n => n.startsWith(".run-end-"))) {
    const { tree } = JSON.parse(readFileSync(join(f.server.data, "logs", name), "utf8"));
    started.push({ pid: tree.pid, created: tree.rootCreated, exitedAt: tree.rootExitedAt });
    for (const [pid, created] of tree.known) started.push({ pid, created });
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { f.server.child.off("message", receive); reject(new Error("Owned children did not settle")); }, 5000);
    const receive = (m: any) => { if (m?.fcxOwnedEnded) { clearTimeout(timer); f.server.child.off("message", receive); resolve(); } };
    f.server.child.on("message", receive); f.server.child.send("fcx-stop-owned");
  });
  children = f.children();
  } finally {
    try { await f.close(); }
    finally { await drainProcessTreeHelpers(); }
  }
  const after = await listProcesses(); assert.ok(after);
  const remaining = after.filter(p => started.some(s => sameProcess(s, p)));
  console.log("A6 native owned PID/creation identities:", JSON.stringify(started), "remaining:", JSON.stringify(remaining));
  assert.deepEqual(remaining, []);
  assert.ok(children.length > 0, "owned child starts FOUND");
  const workers = children.filter(c => c.worker && c.event === "start");
  assert.ok(workers.every(c => children.some(e => e.pid === c.pid && e.event === "close")), `owned worker closes: ${JSON.stringify(children.filter(c => c.worker))}`);
}

// A root can exit before its creation time is captured. Its exit bounds its identity.
function sameProcess(started: { pid: number; created: number | null; exitedAt?: number }, current: { pid: number; created: number | null }) {
  return started.pid === current.pid && (started.created === null
    ? current.created === null || started.exitedAt === undefined || current.created <= started.exitedAt
    : started.created === current.created);
}

test("A6 cleanup distinguishes a live owned process from a recycled PID after its recorded exit", () => {
  const root = { pid: 40372, created: null, exitedAt: 1795107976678 };
  assert.equal(sameProcess(root, { pid: 40372, created: 1795108019668 }), false, "newer process belongs to another run");
  assert.equal(sameProcess(root, { pid: 40372, created: 1795107976000 }), true, "an owned process still fails cleanup");
  assert.equal(sameProcess({ pid: 1, created: 100 }, { pid: 1, created: 101 }), false);
  assert.equal(sameProcess({ pid: 1, created: 100 }, { pid: 1, created: 100 }), true);
});

for (const mode of ["on", "review-off", "leader-supplied"] as const) test(`A6 joined high-risk workflow, one model in every seat, ${mode}`, { timeout: 240000 }, async () => {
  const f = await fixedServer({ nativeProcess: true, crewOnly: true, high: true, git: true,
    assignments: Object.fromEntries(FIXED_CREW.map(s => [s.slot, oneModel])) });
  const pids: any[] = [];
  try {
    pids.push(...await owned(f));
    assert.deepEqual((await message(f, "getWorkflowGates")).offGates, [], "all gates initially ON");
    const noPlan = await f.action("build"); assert.equal(noPlan.ok, false); assert.match(noPlan.text, /plan.*required/i);
    const invalid = plan(true) as any; delete invalid.risk;
    f.worker({ plan: invalid });
    const bad = await f.tool("begin_planning", { expected: null, brief: "Require risk record" }); assert.equal(bad.ok, true, bad.text);
    await f.ended(bad.value.runId);
    const refusal = await f.tool("accept_planner_report", { expected: null, runId: bad.value.runId });
    assert.equal(refusal.ok, false); assert.match(refusal.text, /plan.risk/);
    const badRun = f.journal().executions.find((e: any) => e.id === bad.value.runId);
    assert.equal((await message(f, "abandonTaskExecution", { runId: badRun.id, taskId: null, planVersion: 0, expected: null, reason: "Malformed report rejected" })).type, "taskRecoveryResult");
    if (mode !== "on") assert.equal((await gate(f, "ordinary-review", false)).type, "workflowGates");
    if (mode === "leader-supplied") {
      assert.equal((await gate(f, "plan-required", false)).type, "workflowGates");
      const current = await message(f, "getWorkflowGates");
      const created = await f.tool("create_task_from_owner_scope", { expected: null, plan: plan(true), policyRevision: current.revision });
      assert.equal(created.ok, true, created.text); assert.equal(f.task().source, "leader-supplied");
      assert.deepEqual(f.task().coordinatorSessions, [], "no accepting Planner session was invented");
    } else {
      f.worker({ plan: plan(true) });
      const start = await f.tool("begin_planning", { expected: null, brief: "Joined plan" }); assert.equal(start.ok, true, start.text);
      await f.ended(start.value.runId);
      const item = await f.c.wait(() => f.c.tab("fixed").leaderContinuations.find((c: any) => c.runId === start.value.runId), "first Planner Continue");
      assert.equal(f.task(), null);
      const count = f.c.tab("fixed").runs.length;
      for (const ignored of [false, true]) {
        const result = await message(f, "continue_leader", { runId: item.runId, taskId: null, planVersion: 0, leaderInstanceId: item.leaderInstanceId });
        assert.equal(result.type, "leaderContinuation"); assert.equal(result.ignored, ignored);
      }
      assert.equal(f.task(), null); assert.equal(f.c.tab("fixed").runs.length, count);
      const accepted = await f.tool("accept_planner_report", { expected: null, runId: start.value.runId });
      assert.equal(accepted.ok, true, accepted.text); assert.equal(f.task().source, "planner");
    }
    assert.match((await f.action("build")).text, /Approve this plan/);
    await f.approve();
    const reservation = await message(f, "requestFixedTaskAction", { ...f.expected(), action: "build" });
    assert.equal(reservation.type, "fixedTaskResult");
    await f.c.wait(() => !f.c.tab("fixed").derived.leaderTurnActive, "reservation delivered to Leader");
    for (const type of ["setTabGateOverride", "setGlobalGateDefault"]) {
      const refused = await gate(f, "checkpoint", true, type); assert.equal(refused.type, "error"); assert.match(refused.message, /running work/);
    }
    await execute(f, "build", { write: "implemented" }, { reservedExecutionId: reservation.executionId });
    assert.match((await f.action("review")).text, /checks.*missing/i);
    await execute(f, "check");
    if (mode === "on") {
      assert.match((await f.action("final")).text, /ordinary review/);
      await f.control("reuse-session", { sessionId: f.task().coordinatorSessions[0] });
      assert.match((await f.action("review")).text, /fresh independent session/);
      const reviewId = await execute(f, "review", { finding: true });
      assert.match((await f.action("checkpoint")).text, /triage/);
      f.worker({ report: { decisions: [{ findingId: "finding", outcome: "FIX", reason: "Wrong visible wording" }] } });
      const triage = await f.tool("begin_planning", { expected: f.expected(), brief: "Triage the real fixture finding", triage: true });
      assert.equal(triage.ok, true, triage.text); await f.ended(triage.value.runId);
      const accepted = await f.tool("accept_planner_report", { expected: f.expected(), runId: triage.value.runId }); assert.equal(accepted.ok, true, accepted.text);
      // Expire only the fixture's unrelated rate-limit timestamps, retaining every execution fact.
      await f.restart(() => {
        const file = join(f.server.data, "config", "launch-safety.json"), safety = JSON.parse(readFileSync(file, "utf8"));
        safety.timestamps = safety.timestamps.map((stamp: any) => ({ ...stamp, at: Date.now() - 301000 }));
        writeFileSync(file, JSON.stringify(safety));
        const taskFile = join(f.server.data, "tasks", "fixed.json"), legacy = JSON.parse(readFileSync(taskFile, "utf8"));
        delete legacy.gateSkips; delete legacy.finishedWithGatesOff;
        writeFileSync(taskFile, JSON.stringify(legacy));
      }); pids.push(...await owned(f));
      assert.match((await f.action("fix", { change: "logic" })).text, /checkpoint/);
      await execute(f, "checkpoint");
      const fix = await execute(f, "fix", { write: "fixed wording" }, { change: "logic" });
      assert.deepEqual(f.task().executions.find((e: any) => e.id === fix).batch, ["finding"]);
      await execute(f, "check");
      await execute(f, "review", { report: { resolved: ["finding"] } });
      const task = f.task();
      assert.equal(task.executions.filter((e: any) => e.kind === "fix").length, 1);
      assert.notEqual(task.executions.findLast((e: any) => e.kind === "review").sessionId, task.executions.find((e: any) => e.id === reviewId).sessionId);
    }
    const beforeFinal = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "Must require final" });
    assert.equal(beforeFinal.ok, false); assert.match(beforeFinal.text, /final review/);
    await execute(f, "final"); await execute(f, "commit");
    const task = f.task();
    assert.equal(new Set(task.executions.map((e: any) => e.sessionId)).size, task.executions.length);
    if (mode !== "on") assert.equal(task.reviews.some((r: any) => !r.final), false, "no fabricated ordinary review");
    assert.ok(task.reviews.some((r: any) => r.final));
    const finished = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "Joined workflow complete" }); assert.equal(finished.ok, true, finished.text);
    const archive = await f.tool("get_task_archive", { kind: "task", id: task.id }); assert.equal(archive.ok, true, archive.text);
    const saved = archive.value.task;
    assert.equal(Boolean(saved.finishedWithGatesOff), mode !== "on");
    assert.equal((saved.gateSkips ?? []).some((s: any) => s.gateId === "ordinary-review"), mode !== "on");
    console.log("A6 archive matched:", task.id, saved.source, saved.finishedWithGatesOff ?? false, JSON.stringify(saved.gateSkips ?? []));
  } finally { await closeWithProof(f, pids); }
});

test("A6 joined interrupted recovery, next-decision policy and exact unknown release", { timeout: 180000 }, async () => {
  const f = await fixedServer({ nativeProcess: true }); const pids: any[] = [];
  try {
    pids.push(...await owned(f));
    f.worker({ plan: plan(), delay: 600 });
    const start = await f.tool("begin_planning", { expected: null, brief: "Capture interrupted planning" }); assert.equal(start.ok, true, start.text);
    const crash = f.journal(), run = crash.executions[0];
    for (const type of ["setTabGateOverride", "setGlobalGateDefault"]) {
      const refused = await gate(f, "ordinary-review", false, type); assert.equal(refused.type, "error"); assert.match(refused.message, /running work/);
    }
    await f.ended(start.value.runId);
    const file = recoveryPath(join(f.server.data, "logs"), { runId: run.id, tabId: "fixed", taskId: null });
    const receipt = readFileSync(file);
    await f.restart(() => { writeFileSync(join(f.server.data, "executions", "fixed.json"), JSON.stringify(crash)); unlinkSync(file); });
    pids.push(...await owned(f));
    const identity = { runId: run.id, taskId: null, planVersion: 0, expected: null, reason: "Inspect interrupted run" };
    for (const type of ["recheckTaskExecution", "stopTaskExecution"]) {
      const result = await message(f, type, identity); assert.equal(result.type, "taskRecoveryResult"); assert.equal(result.result.state, "unknown");
    }
    for (const type of ["reconcileTaskExecution", "abandonTaskExecution"]) {
      const result = await message(f, type, identity); assert.equal(result.type, "error"); assert.match(result.message, /matching durable/);
    }
    const phrase = "release may leave a process running and editing files";
    assert.equal((await message(f, "releaseUnknownTaskExecution", { ...identity, confirm: phrase })).type, "error");
    assert.equal((await gate(f, "interrupted-work-hold", false, "setGlobalGateDefault")).type, "workflowGates");
    assert.equal((await gate(f, "interrupted-work-hold", true)).type, "workflowGates");
    assert.equal((await gate(f, "interrupted-work-hold", null)).policy.gates["interrupted-work-hold"], false);
    assert.equal((await message(f, "releaseUnknownTaskExecution", { ...identity, confirm: phrase + " " })).type, "error");
    assert.equal((await message(f, "releaseUnknownTaskExecution", { ...identity, confirm: phrase })).type, "taskRecoveryResult");
    assert.equal(f.journal().executions[0].processEnded, false);
    writeFileSync(file, receipt);
    assert.equal((await message(f, "reconcileTaskExecution", identity)).type, "taskRecoveryResult");
    assert.equal(f.journal().executions[0].processEnded, true); assert.equal(f.task(), null);
  } finally { await closeWithProof(f, pids); }
});
