import "./pack-b-isolation.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";
import { createGateStore } from "../server/workflow-gates/store.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { fixedServer as startFixedServer, plan } from "./fixed-crew-execution-helpers.ts";

// This fixture exercises Codex workflow behavior, which now requires an explicit Crew-only OFF choice.
function fixedServer(options: Parameters<typeof startFixedServer>[0] = {}) {
  return startFixedServer({ ...options, extra(paths) {
    createGateStore(paths.data).setGlobalDefault("crew-only", false, { confirmed: true,
      consequence: GATE_CATALOG.find(({ id }) => id === "crew-only")!.offConsequence });
    options.extra?.(paths);
  } });
}

async function finished(f: Awaited<ReturnType<typeof fixedServer>>) {
  f.worker({ plan: plan() });
  const run = await f.tool("begin_planning", { expected: null, brief: "Plan" });
  assert.equal(run.ok, true, run.text); await f.ended(run.value.runId);
  assert.equal(f.journal().executions.find((entry: any) => entry.id === run.value.runId).status, "done", "completion setter publishes the terminal card state");
  return f.c.wait(() => f.c.tab("fixed").leaderContinuations.find((entry: any) => entry.runId === run.value.runId), "finished run card");
}
const fields = (item: any) => ({ runId: item.runId, taskId: item.taskId, planVersion: item.planVersion, leaderInstanceId: item.leaderInstanceId });

test("A4 completion sets the waiting card; Continue delivers once with no automatic evidence or worker", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true });
  try {
    const item = await finished(f), starts = f.c.tab("fixed").runs.length;
    assert.equal(item.message, "Run finished, waiting for the Leader");
    assert.equal(item.taskId, null); assert.equal(item.planVersion, 0); assert.equal(item.delivery, "waiting");
    assert.equal(f.task(), null, "finishing alone never accepts a report");
    const before = f.c.messages.length;
    for (const requestId of ["continue-one", "continue-two"]) f.c.send({ type: "continue_leader", requestId, tabId: "fixed", ...fields(item) });
    const first = await f.c.wait(() => f.c.messages.slice(before).find((entry) => entry.requestId === "continue-one"), "first continuation");
    const second = await f.c.wait(() => f.c.messages.slice(before).find((entry) => entry.requestId === "continue-two"), "duplicate continuation");
    assert.equal(first.type, "leaderContinuation", JSON.stringify(first)); assert.equal(first.ignored, false);
    assert.equal(second.type, "leaderContinuation", JSON.stringify(second)); assert.equal(second.ignored, true);
    assert.equal(f.task(), null); assert.equal(f.c.tab("fixed").runs.length, starts);
    assert.equal(f.journal().executions[0].consumed, false);
    const chats = f.c.messages.slice(before).filter((entry) => entry.type === "chatDone");
    assert.equal(chats.length, 1, "one actual Leader turn, no duplicate delivery");
    const accepted = await f.tool("accept_planner_report", { expected: null, runId: item.runId });
    assert.equal(accepted.ok, true, accepted.text);
    const staleStart = f.c.messages.length;
    f.c.send({ type: "continue_leader", requestId: "continue-stale", tabId: "fixed", ...fields(item) });
    const stale = await f.c.wait(() => f.c.messages.slice(staleStart).find((entry) => entry.requestId === "continue-stale"), "consumed run refused");
    assert.equal(stale.type, "error"); assert.match(stale.message, /Stale continuation/);
    assert.deepEqual(f.c.tab("fixed").leaderContinuations, [], "consumption removes the waiting card");
    await f.approve(); f.worker({ write: "implemented" });
    const build = await f.action("build"); assert.equal(build.ok, true, build.text); await f.ended(build.value.runId);
    const worker = await f.c.wait(() => f.c.tab("fixed").leaderContinuations.find((entry: any) => entry.runId === build.value.runId), "same-task worker waiting card");
    assert.equal(worker.taskId, f.task().id);
    assert.equal((await f.verify(build.value.runId)).ok, true);
    assert.equal(f.journal().executions.find((entry: any) => entry.id === worker.runId).consumed, true);
    assert.equal(f.c.tab("fixed").leaderContinuations.some((entry: any) => entry.runId === worker.runId), false, "consumed worker disappears while the same task remains open");
    const workerStart = f.c.messages.length;
    f.c.send({ type: "continue_leader", requestId: "consumed-worker", tabId: "fixed", ...fields(worker) });
    const workerReply = await f.c.wait(() => f.c.messages.slice(workerStart).find((entry) => entry.requestId === "consumed-worker"), "same-task consumed worker refused");
    console.log("A6 consumed worker matched:", JSON.stringify(workerReply));
    assert.equal(workerReply.type, "error"); assert.match(workerReply.message, /Stale continuation/);
  } finally { await f.close(); }
});

test("A4 Continue refuses other tabs and replaced Leaders; restart never replays delivery", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true, secondTab: true });
  try {
    const item = await finished(f);
    const attempt = async (requestId: string, args: any) => {
      const before = f.c.messages.length;
      f.c.send({ type: "continue_leader", requestId, tabId: "fixed", ...fields(item), ...args });
      return f.c.wait(() => f.c.messages.slice(before).find((entry) => entry.requestId === requestId), requestId);
    };
    assert.equal((await attempt("wrong-run", { runId: "replaced" })).type, "error");
    assert.equal((await attempt("wrong-task", { taskId: "other", planVersion: 1 })).type, "error");
    assert.equal((await attempt("wrong-tab", { tabId: "fixed-second" })).type, "error");
    await f.control("defaults");
    assert.equal((await f.tool("get_fixed_task")).ok, true, "a normal owner turn replaces the stale Leader");
    const changed = f.c.tab("fixed").leaderContinuations.find((entry: any) => entry.runId === item.runId);
    assert.notEqual(changed.leaderInstanceId, item.leaderInstanceId);
    assert.equal((await attempt("wrong-leader", {})).type, "error");
    const old = await f.tool("accept_planner_report", { expected: null, runId: item.runId });
    assert.equal(old.ok, false); assert.match(old.text, /another Leader instance/);
    const restarted = await f.restart(); assert.notEqual(restarted.oldPid, restarted.newPid);
    assert.equal(f.c.messages.some((entry) => entry.type === "chatDone"), false, "no replay on restart");
    assert.equal(f.task(), null); assert.equal(f.c.tab("fixed").runs.length, 0);
    assert.equal((await attempt("before-leader-start", {})).type, "error");
  } finally { await f.close(); }
});
