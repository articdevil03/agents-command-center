import { rulesDigestFields } from "../server/work-rules/schema.ts";
import nodeTest, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { policyFixture, off, unresolved, release, runFor } from "./pack-a-policy-fixture.ts";
import { createTaskStore } from "../server/fixed-crew/task-store.ts";
import { assertTaskComplete } from "../server/fixed-crew/task-completion.ts";
import { assertTaskGate } from "../server/fixed-crew/task-gates.ts";
import { readTaskArchive, archivePath, listTaskArchives } from "../server/fixed-crew/task-archive-files.ts";
import { saveJournal, readJournalSnapshot, type Journal } from "../server/fixed-crew/task-execution.ts";
import { defaultPolicy, gateOn } from "../server/workflow-gates/policy.ts";
import { digest } from "../server/fixed-crew/task-revision.ts";
import type { Task } from "../server/fixed-crew/task-types.ts";
import { publishOwnerRelease } from "../server/leader-common/process-receipts.ts";

const test = (name: string, check: (t: TestContext) => void) => nodeTest(name, (t) => assert.doesNotThrow(() => check(t), name));

function journalFor(task: Task): Journal {
  const executions = task.executions.map((run) => ({ id: run.id, tabId: task.tabId, taskId: task.id, planVersion: run.planVersion,
    role: run.role, selectedSlot: run.role, selectionReason: "Real task fixture", assignment: task.seats[run.role]!, kind: run.kind,
    status: run.status === "interrupted" ? "interrupted" as const : "done" as const, processEnded: run.processEnd === "confirmed", consumed: run.verified, logPath: null }));
  executions.push({ id: task.coordinatorSessions[0], tabId: task.tabId, taskId: null as any, planVersion: 0, role: "planner", selectedSlot: "planner",
    selectionReason: "Accepted initial planner", assignment: task.seats.planner!, kind: "planning" as any, status: "done", processEnded: true, consumed: true, logPath: null });
  return { version: 1, activeExecutionId: null, executions };
}
function install(f: ReturnType<typeof policyFixture>, task: Task) {
  task.planDigest = digest({ plan: task.plan, seats: task.seats, ...rulesDigestFields(task.rulesSnapshot) });
  if (task.ownerScopeApproval) task.ownerScopeApproval.digest = task.planDigest;
  writeFileSync(join(f.root, "tasks/tab1.json"), JSON.stringify(task));
  return createTaskStore(f.root, () => f.project);
}
function finish(f: ReturnType<typeof policyFixture>, task: Task) {
  const store = install(f, task), saved = store.get("tab1")!, journal = journalFor(saved);
  journal.activeExecutionId = journal.executions.find((run) => !run.processEnded)?.id ?? null;
  saveJournal(f.root, "tab1", journal);
  const result = store.finish({ tabId: "tab1", taskId: saved.id, planVersion: saved.planVersion, recordRevision: saved.recordRevision }, "Finished under saved policy", store.actor("leader"), journal);
  return { result, store };
}
test("archive write/read retains snapshot revision, every skip, missing reviews and unfinished shipping", (t) => {
  const f = policyFixture(t), task = f.get();
  task.reviews = []; task.plan.shipping = ["commit"];
  off(task, "ordinary-review", "completed-shipping"); task.policySnapshot!.revision = 7;
  for (const approval of [task.ownerScopeApproval, task.ownerRoughApproval]) if (approval) approval.policyRevision = 7;
  const { result, store } = finish(f, task);
  const read = readTaskArchive(f.root, "tab1", task.id);
  assert.equal(store.get("tab1"), null);
  assert.equal(read.task.policySnapshot!.revision, 7);
  assert.deepEqual(read.task.policySnapshot, task.policySnapshot);
  assert.deepEqual(read.task.gateSkips, result.task.gateSkips);
  assert.deepEqual(read.task.gateSkips!.map((skip) => skip.gateId), ["ordinary-review", "completed-shipping"]);
  assert.ok(read.task.gateSkips!.every((skip) => skip.policyRevision === 7 && skip.taskId === task.id && skip.taskRevision === task.recordRevision));
  assert.equal(read.task.finishedWithGatesOff, true); assert.equal(read.task.reviews.length, 0);
  const listed = listTaskArchives(f.root, "tab1", "task").items;
  console.log(`A5d gates OFF archive list: ${JSON.stringify(listed)}`);
  assert.equal(listed.length, 1, "the finished gates-OFF task was FOUND");
  assert.equal(listed[0].id, task.id);
  assert.equal(listed[0].finishedWithGatesOff, true);
  assert.equal(read.task.executions.some((run) => run.kind === "commit"), false);
  const source = JSON.parse(readFileSync(archivePath(f.root, "tab1", task.id, "source.json"), "utf8"));
  assert.deepEqual(source.gateSkips, read.task.gateSkips);
  assert.equal(readJournalSnapshot(f.root, "tab1").executions.length, 0);
});
test("historical task without policy fields loads as ON without rewriting and archives unchanged", (t) => {
  const f = policyFixture(t), task = f.get();
  delete task.rulesSnapshot; delete task.policySnapshot; delete task.gateSkips; delete task.finishedWithGatesOff;
  const store = install(f, task), file = join(f.root, "tasks/tab1.json"), bytes = readFileSync(file, "utf8");
  const loaded = store.get("tab1")!;
  assert.equal(loaded.policySnapshot, undefined);
  for (const gate of Object.keys(defaultPolicy().gates)) assert.equal(gateOn(loaded.policySnapshot, gate as any), true);
  assert.equal(readFileSync(file, "utf8"), bytes);
  const { result } = finish(f, loaded);
  assert.equal(result.task.policySnapshot, undefined); assert.equal(result.task.gateSkips, undefined);
  assert.deepEqual(readTaskArchive(f.root, "tab1", task.id).task, result.task);
  const listed = listTaskArchives(f.root, "tab1", "task").items;
  console.log(`A5d historical archive list: ${JSON.stringify(listed)}`);
  assert.equal(listed.length, 1, "the historical task was FOUND");
  assert.equal(listed[0].id, task.id);
  assert.equal(listed[0].finishedWithGatesOff, false);
});

test("normal finished task lists an explicit false gates-off flag", (t) => {
  const f = policyFixture(t), task = f.get();
  finish(f, task);
  const listed = listTaskArchives(f.root, "tab1", "task").items;
  console.log(`A5d normal archive list: ${JSON.stringify(listed)}`);
  assert.equal(listed.length, 1, "the normally finished task was FOUND");
  assert.equal(listed[0].id, task.id);
  assert.equal(listed[0].finishedWithGatesOff, false);
});
test("archive retains unresolved FIX when its gate is OFF", (t) => {
  const f = policyFixture(t), task = f.get(), run = runFor(task, "review");
  task.findings.push({ id: "unresolved", executionId: run.id, real: true, minimal: false, text: "Unfixed visible issue" });
  task.triage.unresolved = { outcome: "FIX", reason: "Known issue" }; off(task, "no-open-fix");
  const { result } = finish(f, task);
  assert.equal(result.task.findings[0].id, "unresolved"); assert.equal(result.task.triage.unresolved.outcome, "FIX");
  assert.ok(result.task.gateSkips!.some((skip) => skip.gateId === "no-open-fix")); assert.equal(result.task.finishedWithGatesOff, true);
});
test("released unknown task execution is archived honestly while journal recovery tracking survives", (t) => {
  const f = policyFixture(t), task = f.get(), run = unresolved(task);
  off(task, "settled-executions");
  publishOwnerRelease(join(f.root, "logs"), { runId: run.id, tabId: task.tabId, taskId: task.id },
    "browser-owner", "Owner accepts the unknown process risk", task.policySnapshot!.revision);
  assertTaskGate(task, { kind: "build", route: "normal", change: "none" }, undefined, release(task, run.id));
  assertTaskComplete(task);
  const { result } = finish(f, task);
  const archived = result.task.executions.find((entry) => entry.id === run.id)!;
  assert.equal(archived.processEnd, "unknown"); assert.equal(archived.verified, false); assert.equal(archived.status, "interrupted");
  const retained = readJournalSnapshot(f.root, "tab1").executions;
  assert.equal(readJournalSnapshot(f.root, "tab1").activeExecutionId, run.id);
  assert.equal(retained.length, 1); assert.equal(retained[0].id, run.id); assert.equal(retained[0].processEnded, false);
  assert.equal(result.executions.some((entry) => entry.id === run.id), false, "Unknown run never retired as settled history");
  assert.deepEqual(readTaskArchive(f.root, "tab1", task.id).task, result.task);
});
test("created task takes a detached input policy snapshot and default tasks remain ON", (t) => {
  const f = policyFixture(t), task = f.get();
  assert.deepEqual(task.policySnapshot, defaultPolicy());
  const store = createTaskStore(f.root, () => f.project), policy = { revision: 9, gates: { "ordinary-review": false } };
  const created = store.create("tab2", task.plan, task.seats, store.actor("planner"), policy);
  policy.gates["ordinary-review"] = true;
  assert.equal(created.policySnapshot!.revision, 9); assert.equal(store.get("tab2")!.policySnapshot!.gates["ordinary-review"], false);
  assert.equal(gateOn(created.policySnapshot, "final-review"), true);
});
