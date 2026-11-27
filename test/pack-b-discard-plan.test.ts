import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";

// F-157: the owner can discard a plan that was never approved. Real server process, real Planner scratch, real archive.
const send = async (f: any, type: string, id: string, extra: any = {}) => {
  f.c.send({ type: "selectTab", tabId: "fixed" }); await f.c.wait(() => f.c.state().selectedTabId === "fixed", "tab selected");
  const t = f.task();
  f.c.send({ type, tabId: "fixed", requestId: id, taskId: t.id, planVersion: t.planVersion, recordRevision: t.recordRevision, ...extra });
  return f.c.wait(() => f.c.messages.find((m: any) => m.requestId === id), "reply " + id);
};
const summary = (f: any) => f.c.state().projects.flatMap((p: any) => p.tabs).find((t: any) => t.id === "fixed")?.fixedTask;
const scratchOf = (f: any) => join(f.server.work, ".command-center-scratch");

test("PD1 owner discards an unapproved plan: archived with the reason, scratch gone, no commit or push, a new task can start", { timeout: 170000 }, async () => {
  const f = await fixedServer({});
  try {
    await f.planning();
    const task = f.task(); assert.equal(task.ownerScopeApproval, null);
    assert.ok(existsSync(scratchOf(f)), "the Planner run left its scratch folder in the project");
    // The card's flag comes from the server's own rule.
    f.c.send({ type: "getFixedTask", tabId: "fixed", requestId: "pd-read" });
    assert.equal((await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "pd-read"), "read")).task.discardable, true);
    // The Leader cannot discard or finish an unapproved plan, and is told who can.
    const finish = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "cancel" });
    assert.equal(finish.ok, false); assert.match(finish.text, /Only the owner can end a plan that was never approved: press Discard this plan on the plan card/);
    for (const name of ["discard_fixed_plan", "discard_plan", "cancel_fixed_task", "archive_fixed_task"]) {
      assert.equal((await f.tool(name, { expected: f.expected(), reason: "cancel" })).ok, false, "the Leader has no tool named " + name);
    }
    assert.equal(f.task().id, task.id, "the Leader changed nothing");
    // Stale version is refused.
    const stale = await send(f, "discardFixedPlan", "pd-stale", { recordRevision: task.recordRevision + 5 });
    assert.equal(stale.type, "error"); assert.match(stale.message, /Stale task identity/); assert.ok(f.task().id === task.id, "task untouched");
    // Owner discards.
    const done = await send(f, "discardFixedPlan", "pd-ok");
    assert.equal(done.type, "fixedTaskResult", JSON.stringify(done));
    assert.equal(f.task(), null, "the tab is empty again");
    await f.c.wait(() => summary(f) === null || summary(f) === undefined, "summary cleared");
    f.c.send({ type: "listFixedTaskArchives", tabId: "fixed", requestId: "pd-list", cursor: null, limit: 50 });
    const listed = await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "pd-list"), "archive list");
    assert.equal(listed.items.length, 1, JSON.stringify(listed).slice(0, 300));
    f.c.send({ type: "getFixedTaskArchive", tabId: "fixed", requestId: "pd-arch", taskId: listed.items[0].id });
    const archive = await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "pd-arch"), "archive");
    assert.equal(archive.manifest.reason, "Plan discarded by the owner");
    assert.equal(archive.task.planDiscarded, true); assert.equal(archive.task.ownerScopeApproval, null);
    assert.equal(f.journal().executions.some((r: any) => r.kind === "commit" || r.kind === "push"), false, "no commit or push");
    // Scratch is cleaned by the same archive step as Finish (retry runs on the next tool call).
    await f.tool("get_fixed_task");
    await f.c.wait(() => !existsSync(scratchOf(f)) || undefined, "the task's scratch folder is gone from the project");
    // A new task can start.
    f.worker({ plan: { ...plan(), scope: "Second task" } });
    const again = await f.tool("begin_planning", { expected: null, brief: "Plan the next thing" });
    assert.equal(again.ok, true, again.text); await f.ended(again.value.runId);
    assert.equal((await f.tool("accept_planner_report", { expected: null, runId: again.value.runId })).ok, true);
    assert.equal(f.task().plan.scope, "Second task");
  } finally { await f.close(); }
});

test("PD2 refused while planning runs, after approval, and in the done-unaccepted window it discards the unaccepted report", { timeout: 170000 }, async () => {
  const f = await fixedServer({});
  try {
    await f.planning();
    f.worker({ plan: { ...plan(), scope: "Plan revision 2" }, hold: true });
    const release = join(f.server.temp, "release-worker");
    const run = await f.tool("begin_planning", { expected: f.expected(), brief: "Revise" });
    const running = await send(f, "discardFixedPlan", "pd-running");
    assert.equal(running.type, "error"); assert.match(running.message, /plan is being written/);
    assert.ok(f.task(), "still there");
    writeFileSync(release, "release"); await f.ended(run.value.runId); unlinkSync(release);
    const window = await send(f, "discardFixedPlan", "pd-window");
    assert.equal(window.type, "fixedTaskResult", JSON.stringify(window));
    assert.equal(f.task(), null, "the unaccepted report went with the plan");
    // Approved plans are never discarded this way.
    f.worker({ plan: { ...plan(), scope: "Third" } });
    await f.planning(); await f.approve();
    f.c.send({ type: "getFixedTask", tabId: "fixed", requestId: "pd-read-late" });
    assert.equal((await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "pd-read-late"), "read after approval")).task.discardable, false, "the card gets no Discard control after approval");
    const late = await send(f, "discardFixedPlan", "pd-late");
    assert.equal(late.type, "error"); assert.match(late.message, /never approved can be discarded/);
    assert.equal(f.task().ownerScopeApproval !== null, true);
  } finally { await f.close(); }
});
