import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixedServer } from "./fixed-crew-execution-helpers.ts";
import { run4Fixture } from "./pack26-review1-run4-helpers.ts";
import { bothLists } from "./pack26-review1-run5-archive-helpers.ts";
import { createWorkRulesStore } from "../server/work-rules/store.ts";
import { workRulesPrompt, savedSinceLine } from "../server/work-rules/prompt-context.ts";
import { ownerRequestOf, taskTitle } from "../server/fixed-crew/task-title.ts";
import { leaderTaskStatus, LEADER_DISCARD_GUIDANCE } from "../server/fixed-crew/task-discard.ts";

// QA run 12 (F-159..F-163). The scope is the real first-plan text the Planner saved for the shipped demo task, in the plural lead-in form.
const REAL = 'Owner requests, verbatim: "Change the owned file to say after." Then: "Yes, and keep the old line." Earlier wording: "Change the owned file". Change owned.txt only. Nothing running.';

test("R12-Y1/Y2 the Finished title and the archive's originalRequest come from the owner's quoted words, the same way", async (t) => {
  const f = await run4Fixture(t, { scope: REAL }); await f.ready(); const task = f.task();
  assert.equal(task.firstScope, REAL, "the real first scope is stored as the Planner wrote it");
  assert.equal((await f.finish()).isError, false);
  const list = await bothLists(f);
  assert.equal(list.items[0].scope, "Change the owned file to say after.", "list title has no lead-in and no open quote");
  assert.equal(list.items[0].discarded, false, "a finished task is not marked discarded");
  assert.equal("discardReason" in list.items[0], false);
  const archive = await f.tool("get_task_archive", { kind: "task", id: task.id });
  assert.equal(archive.originalRequest, "Change the owned file to say after.", "tool payload: what the owner typed");
  const requestId = "r12-owner-archive";
  f.ws.message({ type: "getFixedTaskArchive", requestId, tabId: f.tabId, taskId: task.id });
  const reply = f.ws.messages.find((m: any) => m.requestId === requestId);
  assert.equal(reply.type, "fixedTaskArchive"); assert.equal(reply.originalRequest, "Change the owned file to say after.", "the page's archive message carries it too");
});

test("R12-Y2 originalRequest is null when no quoted request can be extracted, and agrees with taskTitle", () => {
  for (const scope of ["Change the owned file", '"Quoted but no lead-in"', 'Owner request: no quotes here, only prose.', "", 'Owner request: "never closed']) {
    assert.equal(ownerRequestOf(scope), null, JSON.stringify(scope));
  }
  for (const scope of [REAL, 'Owner request: "Add a footer line with the current year to the demo page". Add the footer only.', "Owner's request, verbatim: 'Fix the panel' More."]) {
    const request = ownerRequestOf(scope)!;
    assert.ok(request.length > 0, scope);
    assert.equal(taskTitle(scope, 1000).replace(/[.]$/, ""), request.replace(/[.]$/, ""), "the title and the extracted request are the same words");
  }
  assert.equal(ownerRequestOf(REAL), "Change the owned file to say after.");
});

test("R12-Y3 a running task's Leader text names its snapshot and lists what was saved since; no task keeps the current-rules text", () => {
  const rule = (id: string, title: string, text = "T") => ({ id, title, text, enabled: true, positions: ["leader" as const] });
  const started = { revision: 3, rules: [rule("a", "Original")] };
  const prompt = (live?: any) => workRulesPrompt(started, "leader", true, live);
  const withNew = prompt({ revision: 4, rules: [rule("a", "Original"), rule("b", "Visual check PASS or FAIL")] });
  assert.ok(withNew.includes("Rules this task started with (revision 3)"), "snapshot is titled as what it is");
  assert.equal(withNew.includes("Work rules (editable"), false, "a running task's snapshot is never called the rules list");
  assert.ok(withNew.includes('Saved since this task started (they apply to new tasks, not to this task unless the owner asks): "Visual check PASS or FAIL"'), withNew);
  assert.equal(withNew.includes('"Original"'), false, "an unchanged rule is not listed as saved since");
  assert.ok(prompt({ revision: 4, rules: [rule("a", "Original", "Edited wording")] }).includes('unless the owner asks): "Original"'), "a changed rule is listed");
  assert.ok(prompt({ revision: 3, rules: [rule("a", "Original")] }).endsWith("unless the owner asks): none"), "nothing new: none");
  assert.ok(prompt({ revision: 5, rules: [] }).endsWith('unless the owner asks): "Original (deleted)"'), "a rule deleted after the task started is listed as deleted");
  assert.ok(prompt(undefined).includes("could not be read now"), "unreadable live rules are said, never reported as none");
  assert.ok(workRulesPrompt({ revision: 3, rules: [] }, "leader", true, started).includes("Rules this task started with (revision 3): none for the Leader."));
  const none = workRulesPrompt(started, "leader", false);
  assert.ok(none.includes("current saved work rules") && none.includes("Work rules (editable"), "no task: the current rules text");
  assert.equal(none.includes("Saved since"), false); assert.equal(none.includes("started with"), false);
  assert.equal(workRulesPrompt(started, "planner", true, started), "", "other seats are unchanged");
  assert.equal(savedSinceLine(started, started), "Saved since this task started (they apply to new tasks, not to this task unless the owner asks): none");
});

test("R12-Y3/Y5 real Leader turn and rules tool for a running task; the refusal names the button; no discard state reaches the Leader", { timeout: 170000 }, async () => {
  const f = await fixedServer({});
  try {
    await f.planning();
    const store = createWorkRulesStore(f.server.data), live = store.requireSnapshot("fixed");
    store.add(live.revision, { title: "Allowed mid task", text: "MID_TASK_RULE_TEXT", enabled: true, positions: ["leader"] });
    const log = () => readFileSync(join(f.server.temp, "fake-leader.log"), "utf8");
    const start = log().length;
    await f.c.chat("fixed", "Please discard it, I do not want this task any more.");
    const turn = log().slice(start);
    assert.ok(turn.includes("Rules this task started with (revision "), "the snapshot is titled");
    assert.ok(turn.includes('Saved since this task started (they apply to new tasks, not to this task unless the owner asks): \\"Allowed mid task\\"'), "the rule saved after the task started is listed");
    assert.equal(turn.includes("MID_TASK_RULE_TEXT"), false, "its text still never reaches this task's Leader");
    assert.ok(turn.includes(LEADER_DISCARD_GUIDANCE), "the Leader is told which button the owner presses");
    assert.equal(/discard ?state/i.test(turn), false, "the page's discardState code never reaches the Leader prompt");
    const read = await f.tool("propose_work_rule_change", { change: null });
    assert.equal(read.ok, true, read.text);
    assert.match(read.value.globalAndEffectiveAre, /^Rules this task started with \(revision \d+\)$/, "the tool names what global and effective are");
    assert.match(read.value.savedSinceThisTaskStarted, /unless the owner asks\): "Allowed mid task"$/);
    assert.equal(read.value.effective.some((r: any) => r.title === "Allowed mid task"), false, "effective stays the task's own snapshot");
    assert.ok(read.value.revision > Number(/revision (\d+)/.exec(read.value.globalAndEffectiveAre)![1]), "revision is the current editable one, newer than the snapshot");
    const finish = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "cancel" });
    assert.equal(finish.ok, false);
    assert.ok(finish.text.includes("Only the owner can end a plan that was never approved: press Discard this plan on the plan card."), finish.text);
    assert.equal(/discard state|discard control/i.test(finish.text), false);
  } finally { await f.close(); }
});

test("R12-Y5 leaderTaskStatus replaces the discardState code with a plain sentence", () => {
  const base = { taskId: "t", stage: "planned" };
  assert.deepEqual(leaderTaskStatus({ ...base, discardState: "ok" }), { ...base, ifOwnerAsksToDiscard: LEADER_DISCARD_GUIDANCE });
  assert.deepEqual(leaderTaskStatus({ ...base, discardState: "no" }), base);
  assert.deepEqual(leaderTaskStatus({ ...base, discardState: "This plan cannot be discarded yet: x." }), { ...base, discardBlocked: "This plan cannot be discarded yet: x." });
  assert.equal(leaderTaskStatus(null), null);
  assert.deepEqual(leaderTaskStatus({ blocked: true, notice: "n" }), { blocked: true, notice: "n" });
  assert.equal(JSON.stringify(leaderTaskStatus({ ...base, discardState: "ok" })).includes("discardState"), false);
});

test("R12-Y4 a discarded plan is listed as discarded with its saved reason; a finished task is not", { timeout: 170000 }, async () => {
  const f = await fixedServer({});
  try {
    await f.planning();
    const t = f.task();
    f.c.send({ type: "selectTab", tabId: "fixed" }); await f.c.wait(() => f.c.state().selectedTabId === "fixed", "tab selected");
    f.c.send({ type: "discardFixedPlan", tabId: "fixed", requestId: "r12-discard", taskId: t.id, planVersion: t.planVersion, recordRevision: t.recordRevision });
    const done = await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "r12-discard"), "discard reply");
    assert.equal(done.type, "fixedTaskResult", JSON.stringify(done));
    f.c.send({ type: "listFixedTaskArchives", tabId: "fixed", requestId: "r12-list", cursor: null, limit: 50 });
    const listed = await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "r12-list"), "list");
    assert.equal(listed.items[0].discarded, true);
    assert.equal(listed.items[0].discardReason, "Plan discarded by the owner");
    f.c.send({ type: "getFixedTaskArchive", tabId: "fixed", requestId: "r12-open", taskId: listed.items[0].id });
    const opened = await f.c.wait(() => f.c.messages.find((m: any) => m.requestId === "r12-open"), "open");
    assert.equal(opened.originalRequest, null, "a plain scope has no quoted request: the page must not label it Original request");
  } finally { await f.close(); }
});
