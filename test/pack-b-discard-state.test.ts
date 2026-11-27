import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { recoveryPath } from "../server/leader-common/process-receipts.ts";
import { DECISION_WINDOW_MS, windowMs } from "../server/fixed-crew/task-presentation.ts";

// Round 11 X1: the discard state rides in the compact summary, so recovering or abandoning a dead Planner run changes what the card shows without a reload.
const summary = (f: any) => f.c.state().projects.flatMap((p: any) => p.tabs).find((t: any) => t.id === "fixed")?.fixedTask;
const card = async (f: any, id: string) => {
  f.c.send({ type: "getFixedTask", tabId: "fixed", requestId: id });
  return (await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === id), "card " + id)).task;
};

test("DST1 a dead Planner run holds the slot, then abandoning it flips the summary's discardState (the page refetches on it) and the card shows Discard", { timeout: 170000 }, async () => {
  const f = await fixedServer({ nativeProcess: true });
  try {
    await f.planning();
    f.worker({ plan: { ...plan(), scope: "Plan revision 2" }, delay: 400 });
    const revision = await f.tool("begin_planning", { expected: f.expected(), brief: "Revise" }); assert.equal(revision.ok, true, revision.text);
    const crash = f.journal(); assert.equal(crash.executions.find((r: any) => r.id === revision.value.runId).processEnded, false);
    await f.ended(revision.value.runId);
    // The restart finds the run interrupted with no end receipt: it keeps the active slot and blocks the discard.
    const receiptPath = recoveryPath(join(f.server.data, "logs"), { runId: revision.value.runId, tabId: "fixed", taskId: f.task().id }), receipt = readFileSync(receiptPath);
    await f.restart(() => { writeFileSync(join(f.server.data, "executions", "fixed.json"), JSON.stringify(crash)); if (existsSync(receiptPath)) unlinkSync(receiptPath); });
    await f.c.wait(() => summary(f) !== undefined, "state after restart");
    const before = summary(f);
    assert.match(before.discardState, /cannot be discarded yet/, "the summary carries the blocked reason: " + before.discardState);
    const blocked = await card(f, "dst1-before");
    assert.equal(blocked.discardable, false); assert.equal(blocked.discardBlocked, before.discardState, "the summary and the detail cannot disagree");
    // Abandon the run (the owner's recovery action). Only the journal changes; the task record is untouched.
    f.c.send({ type: "selectTab", tabId: "fixed" }); await f.c.wait(() => f.c.state().selectedTabId === "fixed", "tab selected");
    const run = f.journal().executions.find((r: any) => r.id === revision.value.runId), ids = f.expected();
    const marker = f.c.messages.length;
    writeFileSync(receiptPath, receipt); // the durable tree-end receipt the owner's recovery requires
    f.c.send({ type: "abandonTaskExecution", requestId: "dst1-abandon", tabId: "fixed", runId: run.id, taskId: run.taskId, planVersion: run.planVersion, expected: ids, reason: "Owner inspected this run" });
    const reply = await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "dst1-abandon"), "abandon reply");
    assert.equal(reply.type, "taskRecoveryResult", JSON.stringify(reply));
    await f.c.wait(() => summary(f)?.discardState === "ok" || undefined, "the summary says Discard is now allowed");
    assert.ok(f.c.messages.length > marker, "a state broadcast carried it");
    assert.equal(summary(f).detailRevision, before.detailRevision, "same record revision: only the discard state told the page");
    assert.equal(summary(f).planVersion, before.planVersion);
    const after = await card(f, "dst1-after");
    assert.equal(after.discardable, true); assert.equal(after.discardBlocked, null);
  } finally { await f.close(); }
});

test("DST2 a task that can never be discarded says so in the summary: 'no' for an approved task", { timeout: 170000 }, async () => {
  const f = await fixedServer({});
  try {
    await f.planning();
    assert.equal(summary(f).discardState, "ok", "a fresh unapproved plan");
    f.c.send({ type: "selectTab", tabId: "fixed" }); await f.c.wait(() => f.c.state().selectedTabId === "fixed", "tab selected");
    f.c.send({ type: "approveFixedPlan", tabId: "fixed", requestId: "dst2-approve", ...f.expected() });
    const reply = await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "dst2-approve"), "approval reply");
    assert.equal(reply.type, "fixedTaskResult", JSON.stringify(reply));
    await f.c.wait(() => summary(f)?.discardState === "no" || undefined, "approved: no discard");
  } finally { await f.close(); }
});

// Round 11 X2: the shortened decision window is a test-only override, gated like the repo's other test overrides.
test("DST3 the CC_PLANNING_DECISION_WINDOW_MS override works only when CC_TEST_FAKE_CLI is 1; otherwise the window stays 10 minutes", () => {
  const keep = { flag: process.env.CC_TEST_FAKE_CLI, win: process.env.CC_PLANNING_DECISION_WINDOW_MS };
  try {
    process.env.CC_PLANNING_DECISION_WINDOW_MS = "2500";
    delete process.env.CC_TEST_FAKE_CLI; assert.equal(windowMs(), DECISION_WINDOW_MS, "no test flag: the override is ignored");
    process.env.CC_TEST_FAKE_CLI = "0"; assert.equal(windowMs(), DECISION_WINDOW_MS, "flag not 1: ignored");
    process.env.CC_TEST_FAKE_CLI = "1"; assert.equal(windowMs(), 2500, "test flag set: the override applies");
    process.env.CC_PLANNING_DECISION_WINDOW_MS = "10"; assert.equal(windowMs(), DECISION_WINDOW_MS, "below 50 ms is still refused");
    assert.equal(DECISION_WINDOW_MS, 10 * 60 * 1000);
  } finally {
    if (keep.flag === undefined) delete process.env.CC_TEST_FAKE_CLI; else process.env.CC_TEST_FAKE_CLI = keep.flag;
    if (keep.win === undefined) delete process.env.CC_PLANNING_DECISION_WINDOW_MS; else process.env.CC_PLANNING_DECISION_WINDOW_MS = keep.win;
  }
});

// Round 11 X3: the Leader reconciling (abandoning) a finished Planner run clears that run's window timer: no stray broadcast at the end of a window nobody waits on.
test("DST4 reconciling a finished Planner run clears its decision-window timer (no state broadcast when the window would have ended)", { timeout: 170000 }, async () => {
  const f = await fixedServer({ env: { CC_PLANNING_DECISION_WINDOW_MS: "2500" } });
  try {
    await f.planning();
    f.worker({ plan: { ...plan(), scope: "Plan revision 2" } });
    const revision = await f.tool("begin_planning", { expected: f.expected(), brief: "Revise" }); assert.equal(revision.ok, true, revision.text);
    await f.ended(revision.value.runId);
    await f.c.wait(() => summary(f)?.planningPending === true || undefined, "held while the Leader has not decided");
    const out = await f.tool("reconcile_task_execution", { expected: f.expected(), runId: revision.value.runId, reason: "Abandon this report" }); assert.equal(out.ok, true, out.text);
    await f.c.wait(() => summary(f)?.planningPending === false || undefined, "released at once by the abandon");
    await new Promise((resolve) => setTimeout(resolve, 600));
    const marker = f.c.messages.length;
    await new Promise((resolve) => setTimeout(resolve, 3500)); // past the 2500 ms window that began when the run ended
    assert.equal(f.c.messages.length, marker, "no broadcast from a window timer that should have been cleared: " + JSON.stringify(f.c.messages.slice(marker).map((m: any) => m.type)));
  } finally { await f.close(); }
});
