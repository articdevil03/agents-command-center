import "./pack-b-isolation.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import { confirmation } from "./pack-a-policy-fixture.ts";
import { createGateStore } from "../server/workflow-gates/store.ts";
import { defaultPolicy } from "../server/workflow-gates/policy.ts";
import { createTaskStore } from "../server/fixed-crew/task-store.ts";
import { assertTaskGate } from "../server/fixed-crew/task-gates.ts";
import { assertTaskComplete } from "../server/fixed-crew/task-completion.ts";
import { transitionTask } from "../server/fixed-crew/task-transitions.ts";
import { validateTask } from "../server/fixed-crew/task-types.ts";

test("owner tab policy event records history and OFF choice across restart", (t) => {
  const f = fixture(t); f.approve();
  const old = f.get();
  const changed = f.store.changeTabPolicy(f.expected(), "scope-approval", false, confirmation("scope-approval"), f.actors.owner);
  assert.equal(changed.policySnapshot!.revision, 2); assert.equal(changed.policySnapshot!.gates["scope-approval"], false);
  assert.equal(changed.ownerScopeApproval, null); assert.equal(changed.policyHistory!.length, 1);
  const history = changed.policyHistory![0];
  assert.equal(history.who, "owner"); assert.equal(history.ownerSessionId, f.actors.owner.sessionId);
  assert.equal(history.oldRevision, old.policySnapshot!.revision); assert.equal(history.newRevision, 2);
  assert.deepEqual(history.changes, [{ gate: "scope-approval", before: true, after: false }]);
  assert.equal(history.offChoices[0].ownerNote, "Owner chooses one agent"); assert.ok(Number.isFinite(Date.parse(history.time)));
  assert.equal(changed.policyMismatch, undefined); assert.equal(changed.policyPublication, undefined);
  const disk = createGateStore(f.root).read("tab1"); assert.equal(disk.policy.revision, 2);
  assert.equal(disk.settings!.offChoices.length, 1);
  assert.deepEqual(createTaskStore(f.root, () => f.project).get("tab1"), changed);
  const executionId = f.action("build");
  assert.equal(f.get().executions.find(({ id }) => id === executionId)!.policyRevision, 2);
});
test("OFF event requires confirmation, owner authority and current catalog", (t) => {
  const f = fixture(t), before = f.get();
  assert.throws(() => f.store.changeTabPolicy(f.expected(), "checkpoint", false, undefined, f.actors.owner), /Confirm/);
  assert.throws(() => f.store.changeTabPolicy(f.expected(), "checkpoint", false, confirmation("ordinary-review"), f.actors.owner), /Confirm/);
  assert.throws(() => f.store.changeTabPolicy(f.expected(), "checkpoint", true, undefined, f.actors.leader), /owner/);
  assert.deepEqual(f.get(), before);
  const policy = { ...defaultPolicy(), revision: 2 }; policy.gates.checkpoint = false;
  assert.throws(() => f.apply({ type: "policyChange", policy, confirmations: {} }, f.actors.owner), /Confirm/);
  assert.throws(() => f.apply({ type: "policyChange", policy, confirmations: { checkpoint: confirmation("checkpoint") } }), /owner/);
  assert.throws(() => f.apply({ type: "policyChange", policy: { ...policy, catalogHash: "a".repeat(64) }, confirmations: { checkpoint: confirmation("checkpoint") } }, f.actors.owner), /catalog/);
});
test("policy change is refused for both reserved and running executions without changing settings", (t) => {
  const f = fixture(t); f.approve(); const executionId = f.action("build");
  for (const status of ["reserved", "running"]) {
    if (status === "running") f.apply({ type: "start", executionId });
    const before = f.get();
    assert.throws(() => f.store.changeTabPolicy(f.expected(), "checkpoint", false, confirmation("checkpoint"), f.actors.owner), /Wait for the running work/);
    assert.throws(() => f.apply({ type: "policyChange", policy: { ...defaultPolicy(), revision: 2 }, confirmations: {} }, f.actors.owner), /Wait for the running work/);
    assert.deepEqual(f.get(), before); assert.equal(createGateStore(f.root).read().policy.revision, 1);
  }
});
test("stale owner approval and old-policy reservation cannot launch after policy change", (t) => {
  const f = fixture(t); f.approve(); const approval = f.get().ownerScopeApproval;
  f.store.changeTabPolicy(f.expected(), "checkpoint", false, confirmation("checkpoint"), f.actors.owner);
  assert.throws(() => f.action("build"), /Approve this plan/);
  const oldApproval = f.get(); oldApproval.ownerScopeApproval = approval;
  assert.throws(() => assertTaskGate(oldApproval, { kind: "build", route: "normal", change: "none" }), /Approve this plan/);
  f.approve(); assert.equal(f.get().ownerScopeApproval!.policyRevision, 2);
  const executionId = f.action("build"), stale = f.get();
  stale.executions.find(({ id }) => id === executionId)!.policyRevision = 1;
  assert.throws(() => transitionTask(stale, { type: "start", executionId }, f.actors.leader), /stale gate policy/);
  f.apply({ type: "start", executionId }); assert.equal(f.get().executions.at(-1)!.status, "running");
});
test("turning scope gate back ON enforces the real approval again", (t) => {
  const f = fixture(t);
  f.store.changeTabPolicy(f.expected(), "scope-approval", false, confirmation("scope-approval"), f.actors.owner);
  const executionId = f.action("build"); f.finish(executionId); f.verify(executionId);
  assert.equal(f.get().ownerScopeApproval, null); assert.ok(f.get().gateSkips!.some(({ gateId }) => gateId === "scope-approval"));
  f.store.changeTabPolicy(f.expected(), "scope-approval", true, undefined, f.actors.owner);
  assert.equal(f.get().policySnapshot!.gates["scope-approval"], true);
  assert.throws(() => f.action("build"), /Approve this plan/);
  assert.equal(f.get().policyHistory!.length, 2); assert.equal(f.get().policyHistory![1].changes[0].after, true);
  f.approve(); assert.doesNotThrow(() => f.action("build"));
});
test("failed second publication keeps a durable hold; retry is idempotent across restart", (t) => {
  const f = fixture(t); f.approve();
  const taskFile = join(f.root, "tasks", "tab1.json"), settingsFile = join(f.root, "config", "workflow-gates.json");
  const rename = fs.renameSync;
  let fail = true;
  const mock = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (fail && String(to) === taskFile && fs.existsSync(settingsFile)) throw new Error("task snapshot publication failed");
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => f.store.changeTabPolicy(f.expected(), "checkpoint", false, confirmation("checkpoint"), f.actors.owner), /task snapshot publication failed/);
    const held = f.get();
    assert.deepEqual(held.policyMismatch, { expectedRevision: 2, actualRevision: 1 });
    assert.equal(JSON.parse(readFileSync(settingsFile, "utf8")).revision, 2);
    assert.equal(JSON.parse(readFileSync(taskFile, "utf8")).policySnapshot.revision, 1);
    assert.equal(JSON.parse(readFileSync(taskFile, "utf8")).policyMismatch.expectedRevision, 2);
    assert.throws(() => f.action("build"), /policy mismatch/);
    assert.throws(() => f.action("assist"), /policy mismatch/);
    assert.throws(() => assertTaskComplete(held), /policy mismatch/);
    assert.throws(() => f.store.retryPolicyChange(f.expected(), f.actors.owner), /publication failed/);
    assert.deepEqual(f.get().policyMismatch, held.policyMismatch);
    fail = false;
    const restart = createTaskStore(f.root, () => f.project), task = restart.get("tab1")!;
    assert.deepEqual(task.policyMismatch, held.policyMismatch);
    const owner = restart.actor("owner", "retry-owner");
    const expected = () => { const task = restart.get("tab1")!; return { tabId: task.tabId, taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision }; };
    let fixed!: ReturnType<typeof restart.retryPolicyChange>;
    assert.doesNotThrow(() => { fixed = restart.retryPolicyChange(expected(), owner); });
    assert.equal(fixed.policyMismatch, undefined); assert.equal(fixed.policyPublication, undefined);
    assert.equal(fixed.policySnapshot!.revision, 2); assert.equal(fixed.policyHistory!.length, 1);
    assert.equal(fixed.policyHistory![0].ownerSessionId, f.actors.owner.sessionId);
    const bytes = readFileSync(taskFile, "utf8");
    assert.deepEqual(restart.retryPolicyChange(expected(), owner), fixed); assert.equal(readFileSync(taskFile, "utf8"), bytes);
    assert.equal(createGateStore(f.root).read().settings!.offChoices.length, 1);
  } finally { mock.mock.restore(); syncBuiltinESMExports(); }
});
test("settings publication failure retains hold and retry completes without duplicating OFF choices", (t) => {
  const f = fixture(t), rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === join(f.root, "config", "workflow-gates.json")) throw new Error("settings publication failed");
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try { assert.throws(() => f.store.changeTabPolicy(f.expected(), "checkpoint", false, confirmation("checkpoint"), f.actors.owner), /settings publication failed/); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.ok(f.get().policyMismatch); assert.equal(createGateStore(f.root).read().policy.revision, 1);
  const fixed = f.store.retryPolicyChange(f.expected(), f.actors.owner);
  assert.equal(fixed.policyMismatch, undefined); assert.equal(fixed.policyHistory!.length, 1);
  assert.equal(createGateStore(f.root).read().settings!.offChoices.length, 1);
});
test("retry reconciles unrelated settings revisions while holding a conflicting tab choice", (t) => {
  const f = fixture(t), rename = fs.renameSync, taskFile = join(f.root, "tasks", "tab1.json"), gates = createGateStore(f.root);
  const mock = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === taskFile && gates.read().policy.revision > 1) throw new Error("snapshot failed");
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try { assert.throws(() => f.store.changeTabPolicy(f.expected(), "checkpoint", false, confirmation("checkpoint"), f.actors.owner), /snapshot failed/); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  gates.setTabOverride("tab1", "checkpoint", true);
  assert.throws(() => f.store.retryPolicyChange(f.expected(), f.actors.owner), /remains held/);
  assert.ok(f.get().policyMismatch);
  gates.setTabOverride("tab1", "checkpoint", false, confirmation("checkpoint"));
  gates.setGlobalDefault("ordinary-review", false, confirmation("ordinary-review"));
  const next = f.store.retryPolicyChange(f.expected(), f.actors.owner);
  assert.equal(next.policyMismatch, undefined); assert.equal(next.policySnapshot!.revision, gates.read().policy.revision);
  assert.equal(next.policySnapshot!.gates["ordinary-review"], true);
  assert.equal(next.policyHistory!.length, 1); assert.equal(next.policyHistory![0].newRevision, next.policySnapshot!.revision);
});
test("global changes leave existing and finished snapshots intact but new tasks inherit defaults", (t) => {
  const f = fixture(t), before = f.get();
  createGateStore(f.root).setGlobalDefault("checkpoint", false, confirmation("checkpoint"));
  assert.deepEqual(f.get(), before);
  const fresh = f.store.create("tab2", f.plan, f.seats, f.actors.planner);
  assert.equal(fresh.policySnapshot!.gates.checkpoint, false); assert.equal(fresh.policySnapshot!.revision, 2);
  const active = f.store.changeTabPolicy(f.expected(), "ordinary-review", false, confirmation("ordinary-review"), f.actors.owner);
  assert.equal(active.policySnapshot!.gates.checkpoint, true, "Global defaults cannot change an existing task through another tab control");
  const complete = { ...f.get(), stage: "complete" as const }, finishedRevision = complete.policySnapshot!.revision;
  assert.throws(() => transitionTask(complete, { type: "policyChange", policy: { ...defaultPolicy(), revision: 4 }, confirmations: {} }, f.actors.owner), /Finished tasks/);
  assert.equal(complete.policySnapshot!.revision, finishedRevision);
});
test("strict policy history and holds reject corruption and preserve failed retry", (t) => {
  const f = fixture(t);
  const changed = f.store.changeTabPolicy(f.expected(), "checkpoint", false, confirmation("checkpoint"), f.actors.owner);
  validateTask(changed);
  for (const patch of [{ who: "leader" }, { oldRevision: 9 }, { offChoices: [] }, { extra: true }]) {
    const copy = structuredClone(changed); Object.assign(copy.policyHistory![0], patch); assert.throws(() => validateTask(copy));
  }
  const file = join(f.root, "config", "workflow-gates.json");
  writeFileSync(file, "{bad");
  assert.throws(() => f.store.changeTabPolicy(f.expected(), "checkpoint", true, undefined, f.actors.owner), /unavailable/);
  assert.equal(readFileSync(file, "utf8"), "{bad"); assert.deepEqual(f.get(), changed);
});
