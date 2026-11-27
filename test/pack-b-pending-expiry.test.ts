import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { DECISION_WINDOW_MS, clearPlannerReportTimers, plannerReportAwaitsDecision, settlePlannerReport, settlePlannerReportsForTab } from "../server/fixed-crew/task-presentation.ts";

// Round 10 W2: when the Leader never decides on a finished replacement plan, the page must hear that the window ended (a broadcast), not wait for some other message.
const summary = (f: any) => f.c.state().projects.flatMap((p: any) => p.tabs).find((t: any) => t.id === "fixed")?.fixedTask;

test("PX0 the window timer is unref'd (real timers): it never keeps the process or the test runner alive", () => {
  const real = globalThis.setTimeout, made: any[] = [];
  globalThis.setTimeout = ((...args: any[]) => { const timer = (real as any)(...args); made.push(timer); return timer; }) as any;
  try {
    plannerReportAwaitsDecision("tab", "r0", Date.now(), () => {});
    assert.equal(made.length, 1, "exactly one timer for the window");
    assert.equal(made[0].hasRef(), false, "unref'd");
  } finally { globalThis.setTimeout = real; settlePlannerReport("r0"); }
});

test("PX1 timer unit: one timer per window fires onExpire once at the end, and accept, refuse, a replaced Leader and shutdown clear it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let fired = 0; const onExpire = () => { fired++; };
    plannerReportAwaitsDecision("tab", "r1", Date.now(), onExpire);
    t.mock.timers.tick(DECISION_WINDOW_MS - 1); assert.equal(fired, 0, "not before the window ends");
    t.mock.timers.tick(1); assert.equal(fired, 1, "the page is told when the window ends");
    t.mock.timers.tick(DECISION_WINDOW_MS); assert.equal(fired, 1, "only once");
    for (const settle of [() => settlePlannerReport("r2"), () => settlePlannerReportsForTab("tab"), () => clearPlannerReportTimers()]) {
      plannerReportAwaitsDecision("tab", "r2", Date.now(), onExpire); settle();
      t.mock.timers.tick(DECISION_WINDOW_MS * 2); assert.equal(fired, 1, "a settled window never broadcasts");
    }
    plannerReportAwaitsDecision("tab", "r3", Date.now(), onExpire); plannerReportAwaitsDecision("tab", "r3", Date.now(), onExpire);
    t.mock.timers.tick(DECISION_WINDOW_MS); assert.equal(fired, 2, "a second mark of the same run replaces the first timer");
  } finally { clearPlannerReportTimers(); t.mock.timers.reset(); }
});

test("PX2 real server: a Leader that never answers - the held card is approvable again after the window, with no other message to carry it", { timeout: 170000 }, async () => {
  const f = await fixedServer({ env: { CC_PLANNING_DECISION_WINDOW_MS: "2500" } });
  try {
    await f.planning();
    f.worker({ plan: { ...plan(), scope: "Plan revision 2: grey footer." } });
    const revision = await f.tool("begin_planning", { expected: f.expected(), brief: "Revise" }); assert.equal(revision.ok, true, revision.text);
    await f.ended(revision.value.runId);
    await f.c.wait(() => summary(f)?.planningPending === true || undefined, "held while the Leader has not decided");
    const marker = f.c.messages.length;
    // Nothing else is sent. The server alone must announce the end of the window.
    await f.c.wait(() => summary(f)?.planningPending === false || undefined, "the page heard that the window ended", 15000);
    assert.ok(f.c.messages.length > marker, "a state broadcast arrived");
    f.c.send({ type: "selectTab", tabId: "fixed" }); await f.c.wait(() => f.c.state().selectedTabId === "fixed", "tab selected");
    f.c.send({ type: "approveFixedPlan", tabId: "fixed", requestId: "px2-approve", ...f.expected() });
    const reply = await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "px2-approve"), "approval reply");
    assert.equal(reply.type, "fixedTaskResult", JSON.stringify(reply));
  } finally { await f.close(); }
});
