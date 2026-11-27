import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { policyFixture, confirmation } from "./pack-a-policy-fixture.ts";
import { createTaskStore } from "../server/fixed-crew/task-store.ts";
import { validateTask, type Task } from "../server/fixed-crew/task-types.ts";
import { completionExecutions } from "../server/fixed-crew/task-journal-archive.ts";
import { archivePath, readTaskArchive } from "../server/fixed-crew/task-archive-files.ts";
import { saveJournal, type Journal } from "../server/fixed-crew/task-execution.ts";
import { createGateStore } from "../server/workflow-gates/store.ts";

function workerJournal(task: Task): Journal {
  return { version: 1, activeExecutionId: null, executions: task.executions.map((run) => ({
    id: run.id, tabId: task.tabId, taskId: task.id, planVersion: run.planVersion,
    role: run.role, selectedSlot: run.role, selectionReason: "Accepted worker fixture", assignment: task.seats[run.role]!,
    kind: run.kind, status: "done", processEnded: true, consumed: true, logPath: null,
  })) };
}

test("A4 source validation is exact and missing source retains historical Planner provenance", (t) => {
  const f = policyFixture(t), task = f.get();
  assert.equal(task.source, "planner");
  for (const source of ["planner", "leader-supplied"] as const) assert.equal(validateTask({ ...task, source }).source, source);
  for (const source of [null, "leader", "", false]) assert.throws(() => validateTask({ ...task, source }));
  assert.throws(() => validateTask({ ...task, unexpected: true }));
  delete task.source;
  const file = join(f.root, "tasks", "tab1.json"), bytes = JSON.stringify(task);
  writeFileSync(file, bytes);
  let loaded: Task;
  assert.doesNotThrow(() => { loaded = createTaskStore(f.root, () => f.project).get("tab1")!; });
  assert.deepEqual(loaded, task);
  assert.equal(readFileSync(file, "utf8"), bytes, "loading legacy provenance does not rewrite source bytes");
  assert.throws(() => completionExecutions(f.root, "tab1", loaded, workerJournal(loaded)), { code: "ENOENT" }, "legacy tasks still require their first Planner archive");
});

test("A4 dedicated owner-scope API enforces Leader authority, OFF policy and current revision", (t) => {
  const f = policyFixture(t), original = f.get(), store = createTaskStore(f.root, () => f.project);
  assert.throws(() => store.createFromOwnerScope("new-tab", original.plan, original.seats, store.actor("planner"), 1), /Only the server Leader/);
  assert.throws(() => store.createFromOwnerScope("new-tab", original.plan, original.seats, store.actor("leader"), 1), /Plan required is ON/);
  const gates = createGateStore(f.root);
  const policy = gates.setTabOverride("new-tab", "plan-required", false, confirmation("plan-required"));
  assert.throws(() => store.createFromOwnerScope("new-tab", original.plan, original.seats, store.actor("leader"), 1), /Stale policy/);
  const created = store.createFromOwnerScope("new-tab", original.plan, original.seats, store.actor("leader"), policy.policy.revision);
  assert.equal(created.source, "leader-supplied");
  assert.deepEqual(created.coordinatorSessions, []);
  assert.equal(created.gateSkips![0].what, "leader-supplied");
  assert.equal(created.gateSkips![0].operation, "create_task_from_owner_scope");
  assert.equal(created.ownerScopeApproval, null);
  assert.deepEqual(createTaskStore(f.root, () => f.project).get("new-tab"), created);
  assert.throws(() => store.createFromOwnerScope("new-tab", original.plan, original.seats, store.actor("leader"), policy.policy.revision), /already exists/);
});

test("A4 Leader-supplied completion archives real workers and Leader sessions without a Planner", (t) => {
  const f = policyFixture(t), task = f.get();
  task.source = "leader-supplied";
  task.coordinatorSessions = ["real-leader-session"];
  const file = join(f.root, "tasks", "tab1.json");
  writeFileSync(file, JSON.stringify(task));
  const store = createTaskStore(f.root, () => f.project), journal = workerJournal(task);
  saveJournal(f.root, "tab1", journal);
  let result: ReturnType<typeof store.finish>;
  assert.doesNotThrow(() => { result = store.finish({ tabId: "tab1", taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision },
    "Owner work complete", store.actor("leader"), journal); });
  const archive = readTaskArchive(f.root, "tab1", task.id);
  assert.equal(store.get("tab1"), null);
  assert.deepEqual(archive.task, result.task);
  assert.equal(archive.task.source, "leader-supplied");
  assert.deepEqual(archive.task.coordinatorSessions, ["real-leader-session"]);
  assert.ok(archive.executions.length > 0, "real worker archives must exist");
  assert.ok(archive.executions.every((run) => run.role !== "planner"), "no Planner execution is invented");
  for (const leaf of ["source.json", "task.json"]) {
    assert.equal(JSON.parse(readFileSync(archivePath(f.root, "tab1", task.id, leaf), "utf8")).source, "leader-supplied");
  }
});

test("A4 explicit Planner source still refuses missing accepting Planner archive", (t) => {
  const f = policyFixture(t), task = f.get();
  assert.equal(task.source, "planner");
  assert.ok(task.coordinatorSessions.length > 0);
  assert.throws(() => completionExecutions(f.root, "tab1", task, workerJournal(task)), { code: "ENOENT" });
});
