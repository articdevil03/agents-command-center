import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, rmdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { FIRST_SCOPE_LIMIT, clampFirstScope, firstScopeOf } from "../server/fixed-crew/first-scope.ts";
import { createTaskStore } from "../server/fixed-crew/task-store.ts";
import { defaultPolicy } from "../server/workflow-gates/policy.ts";
import { validateTask } from "../server/fixed-crew/task-types.ts";
import { commitSubject } from "../server/main/commit-subject.ts";
import { listTaskArchives } from "../server/fixed-crew/task-archive-files.ts";

// The task's title text is the scope of its FIRST plan, saved when the task is created. The chat is never read (OR1 proves it through the real route).
// Removed with the chat heuristic (server/fixed-crew/owner-request.ts is deleted): the old OR1 (bare go-ahead words skipped), OR2 (last 10 owner
// messages, newest wins) and the "yes go" half of the old OR4. Each has no subject left; they are replaced by OR1 (chat noise cannot change the
// stored text, through the real planning route), OR2 (revisions never overwrite it) and OR4 (old files). The old clamp test is kept as OR3.
const FIRST = "Add a footer with the current year to every page";
const chatNoise: [string, string][] = [["user", "Add dark mode"], ["assistant", "Commit and push?"], ["user", "go ahead and push it"], ["user", "yes, commit it too please"], ["user", "sounds good to me"], ["user", "yes go"]];
const seats = {} as any;

function openStore() {
  const root = mkdtempSync(join(tmpdir(), "cc-first-scope-"));
  const project = join(root, "project"); mkdirSync(project);
  const store = createTaskStore(root, () => project);
  const policy: any = structuredClone(defaultPolicy()); for (const gate of Object.keys(policy.gates)) policy.gates[gate] = false;
  return { root, project, store, planner: store.actor("planner", "planner-session"), policy,
    close() { // Only what this helper made: files the store wrote, then its own empty folders, non-recursively.
      const remove = (dir: string) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) { remove(p); rmdirSync(p); } else rmSync(p); } };
      remove(root); rmdirSync(root);
    } };
}

test("OR1 the first plan's scope is stored at creation and survives plan versions 2 and 3, whatever the chat holds", async () => {
  const f = await fixedServer({});
  try {
    await f.tool("get_fixed_task");
    f.worker({ plan: { ...plan(), scope: FIRST } });
    const planning = await f.control("plan-run", { text: "yes go", messages: chatNoise });
    await f.ended(planning.runId);
    const accepted = await f.tool("accept_planner_report", { expected: null, runId: planning.runId });
    assert.equal(accepted.ok, true, accepted.text);
    assert.equal(f.task().firstScope, FIRST, "the first plan's scope, not 'yes go', 'Add dark mode' or an approval with extra words");
    assert.equal(f.task().ownerRequest, undefined, "the old field name is not written");
    for (const [version, scope] of [[2, "Plan revision 2: change the header instead."], [3, "Plan revision 3: also add a sitemap."]] as const) {
      f.worker({ plan: { ...plan(), scope } });
      const retry = await f.tool("begin_planning", { expected: f.expected(), brief: "Revise the plan" });
      assert.equal(retry.ok, true, retry.text);
      await f.ended(retry.value.runId);
      const revised = await f.tool("accept_planner_report", { expected: f.expected(), runId: retry.value.runId });
      assert.equal(revised.ok, true, revised.text);
      assert.equal(f.task().planVersion, version, "the plan was revised");
      assert.equal(f.task().plan.scope, scope);
      assert.equal(f.task().firstScope, FIRST, `version ${version} keeps the first plan's scope`);
    }
  } finally { await f.close(); }
});

test("OR2 the title, commit subject and Finished title use the stored first scope after revisions", () => {
  const h = openStore();
  try {
    let task: any = h.store.create("tab-or2", { ...plan(), scope: FIRST, shipping: [] } as any, seats, h.planner, h.policy);
    assert.equal(task.firstScope, FIRST);
    for (const version of [2, 3]) {
      h.store.apply({ tabId: task.tabId, taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision, requestId: `rev-${version}` },
        { type: "plan", plan: { ...plan(), scope: `Proposed plan revision ${version} keeps the owner request verbatim: "Short."` } as any }, h.planner);
      task = h.store.get("tab-or2");
      assert.equal(task.firstScope, FIRST, `version ${version} does not overwrite it`);
    }
    assert.equal(commitSubject(task.plan.scope, "commit", firstScopeOf(task)), FIRST);
    assert.equal(commitSubject(task.plan.scope, "checkpoint", firstScopeOf(task)), `checkpoint: ${FIRST}`);
    task.coordinatorSessions = [];
    writeFileSync(join(h.root, "tasks", "tab-or2.json"), JSON.stringify(task));
    const reloaded = createTaskStore(h.root, () => h.project);
    reloaded.finish({ tabId: task.tabId, taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision }, "Finished", reloaded.actor("leader"), { version: 1, activeExecutionId: null, executions: [] } as any);
    assert.equal(listTaskArchives(h.root, "tab-or2", "task").items[0].scope, FIRST, "Finished title");
  } finally { h.close(); }
});

test("OR3 a long first scope is clamped to 2000 characters on a character boundary and the first plan still saves", () => {
  assert.equal(clampFirstScope("x".repeat(5000)).length, FIRST_SCOPE_LIMIT);
  const pair = "a".repeat(FIRST_SCOPE_LIMIT - 1) + "\u{1F600}" + "tail";
  assert.equal(clampFirstScope(pair), "a".repeat(FIRST_SCOPE_LIMIT - 1), "a surrogate pair is never split");
  assert.equal(clampFirstScope("short"), "short");
  const h = openStore();
  try {
    const task: any = h.store.create("tab-or3", { ...plan(), scope: "Build the report page. " + "detail ".repeat(800) } as any, seats, h.planner, h.policy);
    assert.equal(task.firstScope.length <= FIRST_SCOPE_LIMIT, true, "stored text clamped");
    assert.ok(task.firstScope.startsWith("Build the report page."));
    assert.ok(task.plan.scope.length > FIRST_SCOPE_LIMIT, "the plan itself keeps its full scope");
  } finally { h.close(); }
});

test("OR4 an old task file with ownerRequest and one with neither still load and give a title", () => {
  const h = openStore();
  try {
    const base: any = h.store.create("tab-or4", { ...plan(), scope: "Plan scope of the old task. More words." } as any, seats, h.planner, h.policy);
    const { firstScope: _dropped, ...legacy } = JSON.parse(JSON.stringify(base));
    const withOld = validateTask({ ...legacy, ownerRequest: "Request saved by the round 7 build" });
    assert.equal(commitSubject(withOld.plan.scope, "commit", firstScopeOf(withOld)), "Request saved by the round 7 build", "legacy ownerRequest is read");
    const neither = validateTask(legacy);
    assert.equal(firstScopeOf(neither), undefined);
    assert.equal(commitSubject(neither.plan.scope, "commit", firstScopeOf(neither)), "Plan scope of the old task.", "falls back to the plan scope");
    assert.throws(() => validateTask({ ...legacy, firstScope: "  " }), /Invalid first plan scope/);
  } finally { h.close(); }
});
