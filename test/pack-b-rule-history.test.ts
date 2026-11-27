import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir, importWithTempDataRoot } from "./temp-root.ts";
const { modules: { createTaskStore } } = await importWithTempDataRoot(() => import("../server/fixed-crew/task-store.ts"));
const { createTask, revisePlan } = await import("../server/fixed-crew/task-plan.ts");
const { digest, fingerprint } = await import("../server/fixed-crew/task-revision.ts");
const { createWorkRulesStore } = await import("../server/work-rules/store.ts");
const { defaultPolicy } = await import("../server/workflow-gates/policy.ts");
const { listTaskArchives, readTaskArchive } = await import("../server/fixed-crew/task-archive-files.ts");
const { selectInitialShipping } = await import("../server/fixed-crew/task-shipping.ts");
const { validateTask } = await import("../server/fixed-crew/task-types.ts");
const { plan } = await import("./fixed-crew-execution-helpers.ts");
const { saveJournal } = await import("../server/fixed-crew/task-execution.ts");
const seats = { planner: { cli: "codex" as const, model: "gpt-6.1-sol", effort: "medium" } };
function fixture() {
  const root = scratchDir(), folder = join(root, "project"); mkdirSync(folder); writeFileSync(join(folder, "owned.txt"), "before");
  const rules = createWorkRulesStore(root), store = createTaskStore(root, () => folder), actor = store.actor("planner", "planning-session");
  return { root, folder, rules, store, actor, file: join(root, "tasks", "tab.json") };
}
test("B1 task snapshot setter and digest bind effective rules at creation and shipping selection", () => {
  const f = fixture(), captured = { ...f.rules.requireSnapshot("tab"), digestVersion: 2 as const };
  const direct = createTask("task", "tab", plan(), seats, fingerprint(f.folder, plan()), undefined, captured);
  assert.deepEqual(direct.rulesSnapshot, captured, "the task snapshot setter must store the captured rules");
  assert.notEqual(direct.planDigest, digest({ plan: direct.plan, seats }), "rules must participate in the digest");
  const task = f.store.create("tab", plan(), seats, f.actor);
  assert.deepEqual(task.rulesSnapshot, captured);
  const other = structuredClone(task); other.rulesSnapshot!.rules = [];
  assert.equal(revisePlan(task, task.plan, task.seats, other.rulesSnapshot).planDigest, task.planDigest, "a supplied revision snapshot cannot replace captured rules");
  const offer = { tabId: "tab", project: "project", repository: false, branch: null, commit: false, push: false, destination: null, defaults: [], digest: "offer" };
  selectInitialShipping(direct, [], "offer", offer);
  assert.equal(direct.planDigest, digest({ plan: direct.plan, seats, rulesSnapshot: { digestVersion: 2, rules: captured.rules.filter((rule) => rule.enabled) } }));
  writeFileSync(f.file, JSON.stringify({ ...task, rulesSnapshot: other.rulesSnapshot }));
  assert.throws(() => createTaskStore(f.root, () => f.folder).get("tab"), /digest mismatch/);
});
test("B1 later global edits preserve existing snapshots and digests; explicit same-plan revision keeps rules and approval", () => {
  const f = fixture(), task = f.store.create("tab", plan(), seats, f.actor);
  const expected = (id: string) => { const task = f.store.get("tab")!; return { tabId: "tab", taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision, requestId: id }; };
  f.store.apply(expected("approve"), { type: "approvePlan" }, f.store.actor("owner"));
  f.rules.setEnabled(1, "default-risk", false);
  const before = readFileSync(f.file);
  const restarted = createTaskStore(f.root, () => f.folder).get("tab")!;
  assert.deepEqual(restarted.rulesSnapshot, task.rulesSnapshot); assert.equal(restarted.planDigest, task.planDigest);
  assert.deepEqual(readFileSync(f.file), before, "startup must not rewrite settled tasks");
  f.store.apply(expected("replan"), { type: "plan", plan: task.plan }, f.actor);
  const next = f.store.get("tab")!;
  assert.equal(next.planVersion, 1); assert.deepEqual(next.ownerScopeApproval, restarted.ownerScopeApproval); assert.equal(next.planDigest, task.planDigest);
  assert.deepEqual(next.rulesSnapshot, task.rulesSnapshot);
});
test("B1 historical task and immutable archive without rules load and finish with the original digest and bytes", () => {
  const f = fixture(), policy = defaultPolicy();
  for (const gate of Object.keys(policy.gates)) (policy.gates as any)[gate] = false;
  let old: ReturnType<typeof createTask> | undefined;
  assert.doesNotThrow(() => { old = createTask("historical", "tab", { ...plan(), shipping: [] }, seats, fingerprint(f.folder, plan()), policy); });
  assert.ok(old);
  assert.equal(Object.hasOwn(old, "rulesSnapshot"), false); assert.doesNotThrow(() => validateTask(old));
  assert.equal(old.planDigest, digest({ plan: old.plan, seats }));
  mkdirSync(join(f.root, "tasks"), { recursive: true }); writeFileSync(f.file, JSON.stringify(old));
  const bytes = readFileSync(f.file), loaded = f.store.get("tab")!;
  assert.deepEqual(loaded, old); assert.deepEqual(readFileSync(f.file), bytes);
  const finished = f.store.finish({ tabId: "tab", taskId: old.id, planVersion: 1, recordRevision: 1 }, "Finished historical work", f.store.actor("leader"), { version: 1, activeExecutionId: null, executions: [] });
  assert.equal(Object.hasOwn(finished.task, "rulesSnapshot"), false);
  const archive = readTaskArchive(f.root, "tab", old.id);
  assert.equal(archive.task.planDigest, old.planDigest); assert.equal(Object.hasOwn(archive.task, "rulesSnapshot"), false);
});

test("B1 new task archive retains its captured rules after later defaults change", () => {
  const f = fixture(), policy = defaultPolicy();
  for (const gate of Object.keys(policy.gates)) (policy.gates as any)[gate] = false;
  const task = f.store.create("tab", { ...plan(), shipping: [] }, seats, f.actor, policy);
  f.rules.setEnabled(1, "default-risk", false);
  const journal = { version: 1 as const, activeExecutionId: null, executions: [{ id: f.actor.sessionId, tabId: "tab", taskId: null, planVersion: 0,
    role: "planner" as const, selectedSlot: "planner" as const, selectionReason: "Accepted planning run", assignment: seats.planner,
    kind: "planning" as const, status: "done" as const, processEnded: true, consumed: true, logPath: null, rulesSnapshot: task.rulesSnapshot }] };
  saveJournal(f.root, "tab", journal);
  f.store.finish({ tabId: "tab", taskId: task.id, planVersion: 1, recordRevision: task.recordRevision }, "Finished", f.store.actor("leader"), journal);
  const archive = readTaskArchive(f.root, "tab", task.id);
  assert.deepEqual(archive.task.rulesSnapshot, task.rulesSnapshot);
  assert.deepEqual(archive.executions[0].rulesSnapshot, task.rulesSnapshot);
  assert.equal(archive.task.planDigest, task.planDigest);
});

test("B1 effective content ignores unrelated revisions and disabled rules; saved rules stay fixed across explicit re-plans", () => {
  const f = fixture(), initial = f.store.create("tab", plan(), seats, f.actor);
  const expected = (requestId: string) => { const task = f.store.get("tab")!; return { tabId: "tab", taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision, requestId }; };
  f.store.apply(expected("approve-content"), { type: "approvePlan" }, f.store.actor("owner"));
  const approved = f.store.get("tab")!;
  const revision = () => f.rules.requireSnapshot("tab").revision;
  f.rules.setTabOverride(revision(), "other-tab", []);
  f.rules.add(revision(), { title: "Disabled", text: "Does not apply", enabled: false, positions: ["leader"] });
  const unchanged = revisePlan(approved, approved.plan, approved.seats, f.rules.requireSnapshot("tab"));
  assert.equal(unchanged.planDigest, initial.planDigest); assert.equal(unchanged.planVersion, 1);
  assert.deepEqual(unchanged.ownerScopeApproval, approved.ownerScopeApproval);
  f.rules.edit(revision(), "default-risk", { title: "Changed", text: "New applicable rule", enabled: true, positions: ["planner"] });
  const saved = f.store.get("tab")!;
  assert.equal(saved.planDigest, initial.planDigest); assert.deepEqual(saved.ownerScopeApproval, approved.ownerScopeApproval);
  f.store.apply(expected("explicit-new-rules"), { type: "plan", plan: saved.plan }, f.actor);
  const replanned = f.store.get("tab")!;
  assert.equal(replanned.planDigest, initial.planDigest); assert.deepEqual(replanned.ownerScopeApproval, approved.ownerScopeApproval);
  assert.deepEqual(replanned.rulesSnapshot, initial.rulesSnapshot);
});

test("B1 pre-fix snapshots retain their revision digest and approvals until a real re-plan", () => {
  const f = fixture(), task = f.store.create("tab", plan(), seats, f.actor);
  delete task.rulesSnapshot!.digestVersion;
  task.planDigest = digest({ plan: task.plan, seats: task.seats, rulesSnapshot: task.rulesSnapshot });
  task.ownerScopeApproval = { planVersion: task.planVersion, digest: task.planDigest, policyRevision: task.policySnapshot!.revision } as any;
  // Use the real approval shape from the public setter before storing the historical digest.
  const store = createTaskStore(f.root, () => f.folder);
  const approved = f.store.get("tab")!;
  f.store.apply({ tabId: "tab", taskId: approved.id, planVersion: 1, recordRevision: approved.recordRevision, requestId: "legacy-approval" }, { type: "approvePlan" }, f.store.actor("owner"));
  task.ownerScopeApproval = f.store.get("tab")!.ownerScopeApproval;
  task.ownerScopeApproval!.digest = task.planDigest;
  writeFileSync(f.file, JSON.stringify(task));
  const bytes = readFileSync(f.file), loaded = store.get("tab")!;
  assert.equal(loaded.planDigest, task.planDigest); assert.deepEqual(readFileSync(f.file), bytes);
  const same = revisePlan(loaded, loaded.plan, loaded.seats, { ...loaded.rulesSnapshot!, revision: 99 });
  assert.equal(same.planDigest, task.planDigest); assert.deepEqual(same.ownerScopeApproval, loaded.ownerScopeApproval);
  assert.equal(same.rulesSnapshot!.digestVersion, undefined);
});

test("QA plan versions carry the original rules unchanged and new tasks read edits", () => {
 const f=fixture(), original=f.store.create("tab",plan(),seats,f.actor);
 f.store.apply({tabId:"tab",taskId:original.id,planVersion:1,recordRevision:original.recordRevision,requestId:"approve-snapshot"},{type:"approvePlan"},f.store.actor("owner"));
 f.rules.setEnabled(1,"default-risk",false);
 let current=f.store.get("tab")!;
 assert.doesNotThrow(()=>f.store.apply({tabId:"tab",taskId:current.id,planVersion:current.planVersion,recordRevision:current.recordRevision,requestId:"same-plan-snapshot"},{type:"plan",plan:current.plan,rulesSnapshot:f.rules.requireSnapshot("tab")},f.actor), "a rule edit must not break an existing task revision");
 current=f.store.get("tab")!;
 assert.equal(current.planDigest,original.planDigest,"live rule edit cannot change an existing plan digest");
 assert.ok(current.ownerScopeApproval,"rule edit alone preserves approval");
 for(let i=0;i<2;i++){
  f.store.apply({tabId:"tab",taskId:current.id,planVersion:current.planVersion,recordRevision:current.recordRevision,requestId:"revise-snapshot-"+i},{type:"plan",plan:{...current.plan,scope:current.plan.scope+" revision "+i},rulesSnapshot:f.rules.requireSnapshot("tab")},f.actor);
  current=f.store.get("tab")!;
  assert.deepEqual(current.rulesSnapshot,original.rulesSnapshot,"every plan version keeps initial snapshot bytes");
 }
 const next=f.store.create("new-task",plan(),seats,f.actor);
 assert.equal(next.rulesSnapshot!.rules.find(r=>r.id==="default-risk")!.enabled,false,"a new task captures edited live rules");
});

test("QA archive listing derives a short title without rewriting saved plan scope",()=>{
 const f=fixture(),policy=defaultPolicy();for(const gate of Object.keys(policy.gates))policy.gates[gate]=false;
 const scope='Owner request verbatim: "Add dark mode to Settings." This revision adds an existing helper file and preserves report envelope planVersion 1.';
 const task=f.store.create("tab",{...plan(),scope,shipping:[]},seats,f.actor,policy);
 const journal={version:1 as const,activeExecutionId:null,executions:[{id:f.actor.sessionId,tabId:"tab",taskId:null,planVersion:0,role:"planner" as const,selectedSlot:"planner" as const,assignment:seats.planner,selectionReason:"Accepted planning run",kind:"planning" as const,status:"done" as const,processEnded:true,consumed:true,logPath:null,rulesSnapshot:task.rulesSnapshot}]};
 saveJournal(f.root,"tab",journal);
 f.store.finish({tabId:"tab",taskId:task.id,planVersion:1,recordRevision:task.recordRevision},"Finished",f.store.actor("leader"),journal);
 assert.equal(listTaskArchives(f.root,"tab","task").items[0].scope,"Add dark mode to Settings.","Finished tasks has a short title");
 assert.equal(readTaskArchive(f.root,"tab",task.id).task.plan.scope,scope,"saved scope remains untouched");
});
