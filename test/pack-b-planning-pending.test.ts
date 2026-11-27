import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { DECISION_WINDOW_MS, planningPending, plannerReportAwaitsDecision, settlePlannerReport, settlePlannerReportsForTab } from "../server/fixed-crew/task-presentation.ts";

// F-155: the old plan card stays held from the moment the replacement Planner run ends until the Leader's accept or refuse is recorded.
const summary = (f: any) => f.c.state().projects.flatMap((p: any) => p.tabs).find((t: any) => t.id === "fixed")?.fixedTask;
const pending = (f: any, want: boolean, why: string) => f.c.wait(() => summary(f)?.planningPending === want || undefined, why);
async function approveRefused(f: any, id: string) {
  f.c.send({ type: "selectTab", tabId: "fixed" });
  await f.c.wait(() => f.c.state().selectedTabId === "fixed", "tab selected");
  f.c.send({ type: "approveFixedPlan", tabId: "fixed", requestId: id, ...f.expected() });
  const reply = await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === id), "approval reply " + id);
  return reply;
}

test("PP1 real path: held while the Planner runs and after it ends, until accepted; a refused report and a restart never lock the owner", { timeout: 170000 }, async () => {
  const f = await fixedServer({});
  try {
    await f.planning(); // v1 card
    assert.equal(f.task().planVersion, 1);
    // Revision asked: the replacement Planner run is running (held open by the fake worker).
    f.worker({ plan: { ...plan(), scope: "Plan revision 2: grey footer." }, hold: true });
    const release = join(f.server.temp, "release-worker");
    const revision = await f.tool("begin_planning", { expected: f.expected(), brief: "Revise the plan" });
    assert.equal(revision.ok, true, revision.text);
    await pending(f, true, "blocked while the run is reserved or running");
    const during = await approveRefused(f, "pp1-during");
    assert.equal(during.type, "error"); assert.match(during.message, /newer plan is being written/);
    // The run ends and nothing has accepted its report yet: still blocked (the F-155 window).
    writeFileSync(release, "release"); await f.ended(revision.value.runId); unlinkSync(release);
    assert.equal(f.journal().executions.find((r: any) => r.id === revision.value.runId).status, "done");
    await pending(f, true, "still blocked after the run ended and before the Leader's decision");
    const window = await approveRefused(f, "pp1-window");
    assert.equal(window.type, "error"); assert.match(window.message, /newer plan is being written/, "an ended but unaccepted run still blocks the old card");
    assert.equal(f.task().planVersion, 1, "nothing was approved");
    // Accepted: the new plan is saved, the block ends and the new card can be approved.
    const accepted = await f.tool("accept_planner_report", { expected: f.expected(), runId: revision.value.runId });
    assert.equal(accepted.ok, true, accepted.text);
    assert.equal(f.task().planVersion, 2);
    await pending(f, false, "accepted: no longer pending");
    // A refused report (not a plan) is a recorded decision: the owner is not blocked afterwards.
    f.worker({ plan: null });
    const refusedRun = await f.tool("begin_planning", { expected: f.expected(), brief: "Revise again" });
    assert.equal(refusedRun.ok, true, refusedRun.text);
    await f.ended(refusedRun.value.runId);
    await pending(f, true, "blocked until the Leader decides on the next report");
    const refusal = await f.tool("accept_planner_report", { expected: f.expected(), runId: refusedRun.value.runId });
    assert.equal(refusal.ok, false, "the report is refused");
    await pending(f, false, "a refused report stops counting");
    // A Leader that never answers: a done, unaccepted run saved by a previous process (nothing in memory) does not lock the owner after a restart.
    f.worker({ plan: { ...plan(), scope: "Plan revision 3." } });
    const stale = await f.tool("begin_planning", { expected: f.expected(), brief: "Revise a third time" });
    await f.ended(stale.value.runId);
    await pending(f, true, "blocked again before the restart");
    const journal = f.journal(), task = f.task();
    await f.restart(() => {
      writeFileSync(join(f.server.data, "executions", "fixed.json"), JSON.stringify(journal));
      writeFileSync(join(f.server.data, "tasks", "fixed.json"), JSON.stringify(task));
    });
    await f.c.wait(() => summary(f) !== undefined, "state after restart");
    assert.equal(summary(f).planningPending, false, "after a restart a done, unaccepted run does not lock the owner");
    const after = await approveRefused(f, "pp1-restart");
    assert.equal(after.type, "fixedTaskResult", JSON.stringify(after));
  } finally { await f.close(); }
});

test("PP2 decision window rule: bounded, settled by accept or refuse, and by a replaced Leader", () => {
  const task: any = { id: "t1", planVersion: 2 };
  const run = (status: string, over: any = {}) => ({ id: "r1", taskId: "t1", planVersion: 2, kind: "planning", status, processEnded: status !== "running", consumed: false, ...over });
  const journal = (r: any): any => ({ version: 1, activeExecutionId: null, executions: [r] });
  const now = 1_000_000;
  assert.equal(planningPending(task, journal(run("running")), now), true);
  assert.equal(planningPending(task, journal(run("done")), now), false, "a done run nobody marked (a restart) is not pending");
  plannerReportAwaitsDecision("tab", "r1", now);
  assert.equal(planningPending(task, journal(run("done")), now + 1000), true, "ended and awaiting the Leader");
  assert.equal(planningPending(task, journal(run("done")), now + DECISION_WINDOW_MS - 1), true);
  assert.equal(planningPending(task, journal(run("done")), now + DECISION_WINDOW_MS), false, "a Leader that never answers is bounded");
  assert.equal(planningPending(task, journal(run("done", { consumed: true })), now + 1000), false, "accepted");
  assert.equal(planningPending(task, journal(run("failed")), now + 1000), false, "failed");
  settlePlannerReport("r1");
  assert.equal(planningPending(task, journal(run("done")), now + 1000), false, "settled by accept or refuse");
  plannerReportAwaitsDecision("tab", "r1", now); settlePlannerReportsForTab("other");
  assert.equal(planningPending(task, journal(run("done")), now + 1000), true, "another tab's Leader does not settle it");
  settlePlannerReportsForTab("tab");
  assert.equal(planningPending(task, journal(run("done")), now + 1000), false, "a replaced Leader settles its tab");
});
