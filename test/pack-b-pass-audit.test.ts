import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { importWithTempDataRoot } from "./temp-root.ts";
const { modules: { setup, state } } = await importWithTempDataRoot(() => import("./pack-a-fix8-fixture.ts"));
const { policyFixture } = await import("./pack-a-policy-fixture.ts");
const { passAuditState, PASS_AUDIT_REFUSAL } = await import("../server/fixed-crew/task-pass-audit.ts");
const { assertTaskComplete } = await import("../server/fixed-crew/task-completion.ts");
const { assertTaskGate, openFixFindings, taskNextStep } = await import("../server/fixed-crew/task-gates.ts");
const { handleMessage } = await import("../server/main/messages/index.ts");
const { createTaskStore } = await import("../server/fixed-crew/task-store.ts");
const { createGateStore } = await import("../server/workflow-gates/store.ts");
const { saveJournal } = await import("../server/fixed-crew/task-execution.ts");
const { readTaskArchive } = await import("../server/fixed-crew/task-archive-files.ts");
const { taskGateState } = await import("../server/main/task-gate-messages.ts");

test("B2 historical task gate messages explicitly mark PASS audit as unused; new tasks remain ON", async (t) => {
  const f = await setup(t, { shipping: [] });
  assert.equal(taskGateState("tab1").historicalPassAudit, false);
  assert.equal(taskGateState("tab1").policy?.gates["pass-audit"], true);
  const task = f.get(); delete task.policySnapshot!.gates["pass-audit"];
  writeFileSync(join(f.root, "tasks", "tab1.json"), JSON.stringify(task));
  state.setFixedTasks(createTaskStore(f.root, () => f.project));
  const replies: any[] = [], ws: any = { send: (raw: string) => replies.push(JSON.parse(raw)) };
  await handleMessage(ws, JSON.stringify({ type: "getWorkflowGates", requestId: "historical-gate", tabId: "tab1" }));
  assert.equal(replies.at(-1).historicalPassAudit, true, "server message marks this task exempt");
});
function journalFor(task: any): any {
  const executions = task.executions.map((run) => ({ id: run.id, tabId: task.tabId, taskId: task.id, planVersion: run.planVersion,
    role: run.role, selectedSlot: run.role, selectionReason: "Real task fixture", assignment: task.seats[run.role]!, kind: run.kind,
    status: run.status === "interrupted" ? "interrupted" as const : "done" as const, processEnded: run.processEnd === "confirmed", consumed: run.verified, logPath: null }));
  executions.push({ id: task.coordinatorSessions[0], tabId: task.tabId, taskId: null as any, planVersion: 0, role: "planner", selectedSlot: "planner",
    selectionReason: "Accepted initial planner", assignment: task.seats.planner!, kind: "planning" as any, status: "done", processEnded: true, consumed: true, logPath: null });
  return { version: 1, activeExecutionId: null, executions };
}
function pass(f: any, findingId = "passed", outcome = "PASS") {
  const run = f.action("review"); f.finish(run);
  f.verify(run, { findings: [{ id: findingId, executionId: run, text: "Harmless comment", real: true, minimal: true }] });
  f.apply({ type: "triage", decisions: [{ findingId, outcome, reason: "Harmless naming" }] }, f.actors.planner);
}
function answer(f: any, fixIds: string[] = []) { f.apply({ type: "passAudit", digest: passAuditState(f.get()).digest, fixIds }, f.actors.owner); }
const shipping = (task: any) => assertTaskGate(task, { kind: "commit", route: "normal", change: "none" });
function finish(f: any, task = f.get()) {
  const journal = journalFor(task); saveJournal(f.root, "tab1", journal);
  return f.store.finish({ tabId: "tab1", taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision }, "Owner completed", f.actors.leader, journal);
}
test("B2 PASS gate blocks shipping and Finish by name; owner Keep allows both and persists receipt across restart/archive", (t) => {
  const f = policyFixture(t); pass(f);
  assert.throws(() => shipping(f.get()), new RegExp(PASS_AUDIT_REFUSAL));
  assert.throws(() => finish(f), new RegExp(PASS_AUDIT_REFUSAL));
  assert.match(taskNextStep(f.get()), /owner to review the passed findings/);
  answer(f); const saved = f.get(); assert.equal(saved.passAudit?.decisions[0].decision, "keep", "audit receipt setter must persist owner Keep");
  assert.doesNotThrow(() => assertTaskComplete(saved));
  assert.doesNotThrow(() => shipping({ ...saved, plan: { ...saved.plan, shipping: ["commit"] } }));
  assert.deepEqual(createTaskStore(f.root, () => f.project).get("tab1")!.passAudit, saved.passAudit);
  let archive: ReturnType<typeof finish>;
  assert.doesNotThrow(() => { archive = finish(f); }, "audited task must archive with its receipt");
  assert.deepEqual(archive!.task.passAudit, saved.passAudit);
  assert.deepEqual(archive.manifest.passAudit?.receipt, saved.passAudit, "archive must retain the audit receipt");
  assert.deepEqual(readTaskArchive(f.root, "tab1", saved.id).task.passAudit, saved.passAudit);
});
test("B2 selected PASS and Planner FIX join one sequential batch; only a verified fix and fresh review resolve them", (t) => {
  const f = policyFixture(t); pass(f); pass(f, "ordinary", "FIX"); answer(f, ["passed"]);
  assert.equal(f.get().triage.passed.outcome, "PASS", "owner decision must not rewrite Planner triage");
  assert.deepEqual(openFixFindings(f.get()).map((finding) => finding.id).sort(), ["ordinary", "passed"], "owner-selected PASS must join open fixes");
  assert.throws(() => shipping(f.get()), /accepted fixes/);
  const premature = f.action("review"); f.finish(premature);
  assert.throws(() => f.verify(premature, { resolved: ["passed"] }), /verified fix batch/);
  f.verify(premature);
  f.run("checkpoint");
  assert.throws(() => f.action("fix", { batch: ["ordinary"] }), /one sequential batch/);
  const fix = f.action("fix", { batch: ["ordinary", "passed"] }); f.finish(fix); f.verify(fix);
  assert.equal(openFixFindings(f.get()).length, 2);
  f.run("review", { resolved: ["ordinary", "passed"] });
  assert.deepEqual(openFixFindings(f.get()), []);
  assert.doesNotThrow(() => assertTaskComplete(f.get()));
});
test("B2 a new PASS or changed list invalidates audit; stale digest and non-owner setter are refused", (t) => {
  const f = policyFixture(t); pass(f); answer(f); const digest = passAuditState(f.get()).digest;
  pass(f, "new-pass"); assert.equal(passAuditState(f.get()).required, true, "PASS-list changes must invalidate the receipt");
  assert.throws(() => f.apply({ type: "passAudit", digest, fixIds: [] }, f.actors.owner), /Stale PASS/);
  assert.throws(() => f.apply({ type: "passAudit", digest: passAuditState(f.get()).digest, fixIds: [] }), /Only the owner/);
  assert.throws(() => assertTaskComplete(f.get()), new RegExp(PASS_AUDIT_REFUSAL));
});
test("B2 gate OFF records honest skip in finish manifest; no PASS needs no audit", (t) => {
  const f = policyFixture(t); assert.doesNotThrow(() => assertTaskComplete(f.get())); pass(f);
  const task = f.get(); task.policySnapshot!.gates["pass-audit"] = false;
  writeFileSync(join(f.root, "tasks/tab1.json"), JSON.stringify(task));
  const store = createTaskStore(f.root, () => f.project), loaded = store.get("tab1")!, journal = journalFor(loaded); saveJournal(f.root, "tab1", journal);
  const archive = store.finish({ tabId: "tab1", taskId: loaded.id, planVersion: loaded.planVersion, recordRevision: loaded.recordRevision }, "Gate OFF", store.actor("leader"), journal);
  assert.equal(archive.manifest.passAudit?.state, "skipped"); assert.equal(archive.task.passAudit, undefined);
  assert.ok(archive.manifest.passAudit?.skips.some((skip) => skip.what === "PASS audit skipped because the gate was OFF"), "OFF must record the honest skip in the manifest");
});
test("B2 old policy/settings, tasks and archives retain compatibility and startup bytes", (t) => {
  const f = policyFixture(t); pass(f); const task = f.get(); delete task.policySnapshot!.gates["pass-audit"];
  const file = join(f.root, "tasks/tab1.json"); writeFileSync(file, JSON.stringify(task)); const bytes = readFileSync(file);
  const store = createTaskStore(f.root, () => f.project); assert.equal(passAuditState(store.get("tab1")!).required, false);
  assert.deepEqual(readFileSync(file), bytes); const journal = journalFor(task); saveJournal(f.root, "tab1", journal);
  const archive = store.finish({ tabId: "tab1", taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision }, "Historical", store.actor("leader"), journal);
  assert.equal(archive.manifest.passAudit, undefined); assert.equal(readTaskArchive(f.root, "tab1", task.id).task.passAudit, undefined);
  writeFileSync(join(f.root, "config/workflow-gates.json"), JSON.stringify({ version: 1, revision: 1, defaults: {}, tabs: {}, offChoices: [] }));
  assert.equal(createGateStore(f.root).read("tab1").policy.gates["pass-audit"], true);
});
test("B2 real page messages enforce owner connection, selected tab, exact digest and record revision", async (t) => {
  const f = await setup(t, { shipping: [] }); f.approve(); f.run("build"); f.run("check", { checkName: "unit" }); pass(f);
  let seq = 0;
  const send = async (type: string, extra = {}, ws = f.ws) => { const requestId = `audit${++seq}`; await handleMessage(ws, JSON.stringify({ type, requestId, tabId: "tab1", ...extra })); return [...f.replies].reverse().find((reply) => reply.requestId === requestId); };
  const read = await send("getPassAudit"); assert.equal(read.state, "pending");
  const decision = { taskId: f.get().id, planVersion: 1, recordRevision: f.get().recordRevision, digest: read.digest, fixIds: [] };
  const rogue: any = { send: (raw: string) => f.replies.push(JSON.parse(raw)) };
  assert.match((await send("submitPassAudit", decision, rogue)).message, /authenticated/);
  state.setSelectedTabId("another"); assert.match((await send("submitPassAudit", decision)).message, /Select this tab/); state.setSelectedTabId("tab1");
  assert.match((await send("submitPassAudit", { ...decision, digest: "0".repeat(64) })).message, /Stale PASS/);
  assert.equal((await send("submitPassAudit", decision)).state, "answered");
  assert.match((await send("submitPassAudit", decision)).message, /Stale task revision/);
});

test("B2 re-audits retain prior owner selections in task and archive; unclean resolving reviews keep selected fixes current", (t) => {
  const f = policyFixture(t); pass(f); answer(f, ["passed"]);
  const original = f.get().passAudit!;
  f.run("checkpoint"); const fix = f.action("fix", { batch: ["passed"] }); f.finish(fix); f.verify(fix);
  const review = f.action("review"); f.finish(review);
  f.verify(review, { resolved: ["passed"], findings: [{ id: "later", executionId: review, text: "Another harmless detail", real: true, minimal: true }] });
  assert.ok(passAuditState(f.get()).list.some((item) => item.findingId === "passed"), "an unclean resolving review cannot remove an owner-selected fix from the current audit list");
  f.apply({ type: "triage", decisions: [{ findingId: "later", outcome: "PASS", reason: "Harmless later reason" }] }, f.actors.planner);
  assert.deepEqual(passAuditState(f.get()).list.map((item) => item.findingId), ["later"]);
  answer(f);
  assert.deepEqual(f.get().passAudit!.history, [original], "earlier owner receipt and selected fixes must remain persisted");
  const reopened = f.get();
  const resolving = reopened.reviews.find((entry) => entry.executionId === review)!;
  reopened.findings.push({ id: "bad", executionId: review, text: "Unresolved issue", real: true, minimal: false });
  resolving.findings.push("bad"); reopened.triage.bad = { outcome: "FIX", reason: "Needs work" };
  assert.ok(openFixFindings(reopened).some((item) => item.id === "passed"), "an earlier owner-selected fix reopens just like a Planner FIX when its resolving review is unclean");
  const archive = finish(f);
  assert.deepEqual(archive.manifest.passAudit?.receipt?.history, [original]);
  assert.deepEqual(readTaskArchive(f.root, "tab1", f.get()?.id ?? archive.task.id).task.passAudit?.history, [original]);
});

test("B2 a pre-upgrade interrupted gate publication loads unchanged and retries without changing F-131 approvals", async (t) => {
  const f = policyFixture(t); pass(f); const task = f.get();
  const { GATE_CATALOG } = await import("../server/workflow-gates/catalog.ts");
  const { applyPolicyChange } = await import("../server/fixed-crew/task-policy-events.ts");
  const oldHash = "d9bf73fc6c9509033dd2617543c682cb3f77771784f1e3664f5fb0a2da0fa6d0";
  delete task.policySnapshot!.gates["pass-audit"]; task.policySnapshot!.catalogHash = oldHash;
  const gate = GATE_CATALOG.find((gate) => gate.id === "ordinary-review")!;
  const event = { type: "policyChange" as const, policy: { ...task.policySnapshot!, revision: 2, gates: { ...task.policySnapshot!.gates, "ordinary-review": false } },
    confirmations: { "ordinary-review": { confirmed: true as const, consequence: gate.offConsequence } } };
  assert.throws(() => applyPolicyChange(task, event, { role: "owner", sessionId: "owner" }), /catalog changed/, "live changes must still require the current catalog");
  task.policyMismatch = { expectedRevision: 2, actualRevision: 1 };
  task.policyPublication = { baseRevision: 1, gate: "ordinary-review", enabled: false, event, ownerSessionId: "owner", time: new Date().toISOString() };
  task.recordRevision++;
  const file = join(f.root, "tasks/tab1.json"); writeFileSync(file, JSON.stringify(task)); const bytes = readFileSync(file);
  const store = createTaskStore(f.root, () => f.project);
  assert.doesNotThrow(() => store.get("tab1"), "old pending catalog must remain readable"); assert.deepEqual(readFileSync(file), bytes);
  let next: ReturnType<typeof store.get>;
  assert.doesNotThrow(() => { next = store.retryPolicyChange({ tabId: "tab1", taskId: task.id, planVersion: task.planVersion, recordRevision: task.recordRevision }, store.actor("owner")); }, "old pending publication must recover");
  assert.equal(next!.policyPublication, undefined); assert.equal(next!.policyMismatch, undefined);
  assert.equal(next!.ownerScopeApproval, null); assert.equal(next!.ownerRoughApproval, null, "F-131 still voids approvals");
  assert.equal(next!.policySnapshot!.gates["ordinary-review"], false); assert.equal(passAuditState(next!).supported, false);
  assert.equal(createGateStore(f.root).read("tab1").policy.gates["pass-audit"], true, "new tasks still default ON");
});

test("B2 next step asks for the audit after other enabled work gates, and respects their OFF switches", (t) => {
  const f = policyFixture(t); pass(f); const ready = f.get();
  assert.match(taskNextStep(ready), /owner to review the passed findings/);
  const review = ready.reviews.at(-1)!;
  const cases: [string, (task: typeof ready) => void][] = [
    ["ordinary-review", (task) => { task.reviews = []; }],
    ["required-checks", (task) => { task.checks = []; }],
    ["final-review", (task) => { task.reviewPolicy.finalRequired = true; }],
    ["no-open-fix", (task) => { task.findings.push({ id: "todo", executionId: review.executionId, text: "Fix it", real: true, minimal: false }); task.triage.todo = { outcome: "FIX", reason: "Visible" }; }],
    ["planner-triage", (task) => { task.findings.push({ id: "untriaged", executionId: review.executionId, text: "Check it", real: true, minimal: false }); }],
  ];
  for (const [gate, makeIncomplete] of cases) {
    const task = structuredClone(ready); makeIncomplete(task);
    assert.doesNotMatch(taskNextStep(task), /owner to review the passed findings/, `${gate}: finish the other work before asking for the audit`);
    (task.policySnapshot!.gates as Record<string, boolean>)[gate] = false;
    assert.match(taskNextStep(task), /owner to review the passed findings/, `${gate} OFF must not strand the audit`);
  }
});

test("B2 ordinary small Leader status shows the audit step and detail reads keep their contract", async (t) => {
  const f = await setup(t, { shipping: [] }); f.approve(); f.run("build"); f.run("check", { checkName: "unit" }); pass(f);
  const output = await f.tool("get_fixed_task");
  assert.ok(JSON.stringify(output).length < 38000);
  assert.match(output.nextStep, /owner to review the passed findings/, "ordinary status must deliver the audit step to the Leader");
  const detail = await f.tool("get_fixed_task", { fieldPath: ["task", "triage"] });
  assert.deepEqual(detail.value, f.get().triage); assert.equal(Object.hasOwn(detail, "nextStep"), false);
});
test("B2 reading readiness with correction coverage OFF does not invent a recorded gate skip", (t) => {
  const f = policyFixture(t); pass(f); const task = f.get(), old = "f".repeat(64);
  task.reviewPolicy.finalRequired = true; task.policySnapshot!.gates["correction-coverage"] = false;
  task.revisions.push({ digest: old, files: { "a.txt": "c".repeat(64) } });
  const base = task.executions.find((run) => run.kind === "review")!;
  task.executions.push({ ...base, id: "old-final", kind: "final", role: "final", sessionId: "old-final-session", revision: old, resultRevision: old });
  task.reviews.push({ executionId: "old-final", revision: old, evidence: base.evidence, final: true, findings: [], resolved: [], baseFinal: null, unchanged: [] });
  task.reviews[0].baseFinal = "old-final"; task.reviews[0].unchanged = ["wrong"];
  const before = JSON.stringify(task);
  assert.match(taskNextStep(task), /owner to review the passed findings/);
  assert.equal(JSON.stringify(task), before, "next-step reads must not append gate skips");
});

test("B2 resolved owner-selected fixes preserve Keep receipts; changed reasons and new PASS items invalidate them", (t) => {
  const f = policyFixture(t); pass(f, "selected"); pass(f, "kept"); answer(f, ["selected"]);
  f.run("checkpoint"); const fix = f.action("fix", { batch: ["selected"] }); f.finish(fix); f.verify(fix);
  f.run("review", { resolved: ["selected"] });
  assert.deepEqual(passAuditState(f.get()).list.map((item) => item.findingId), ["kept"]);
  assert.equal(passAuditState(f.get()).required, false, "remaining kept items retain their owner receipt");
  assert.doesNotThrow(() => assertTaskComplete(f.get()));
  const changed = f.get(); changed.triage.kept.reason += " changed";
  assert.equal(passAuditState(changed).required, true, "changed reason invalidates Keep");
  pass(f, "new-pass"); assert.equal(passAuditState(f.get()).required, true, "new PASS invalidates Keep");
});

test("B2 an unrelated live policy change preserves historical absence of PASS audit", async (t) => {
  const f = policyFixture(t); pass(f); const task = f.get(); delete task.policySnapshot!.gates["pass-audit"];
  const { applyPolicyChange } = await import("../server/fixed-crew/task-policy-events.ts");
  const { defaultPolicy } = await import("../server/workflow-gates/policy.ts");
  const policy = defaultPolicy(); policy.revision = task.policySnapshot!.revision + 1; policy.gates["ordinary-review"] = false;
  const gate = (await import("../server/workflow-gates/catalog.ts")).GATE_CATALOG.find((gate) => gate.id === "ordinary-review")!;
  for (const auditEnabled of [true, false]) {
  policy.gates["pass-audit"] = auditEnabled;
  const changed = applyPolicyChange(task, { type: "policyChange", policy, confirmations: { "ordinary-review": { confirmed: true, consequence: gate.offConsequence } } }, f.actors.owner);
  assert.equal(Object.hasOwn(changed.policySnapshot!.gates, "pass-audit"), false);
  assert.equal(passAuditState(changed).required, false);
  const { transitionTask } = await import("../server/fixed-crew/task-transitions.ts");
  const approved = transitionTask(changed, { type: "approvePlan" }, f.actors.owner).task;
  assert.doesNotThrow(() => shipping({ ...approved, plan: { ...approved.plan, shipping: ["commit"] } }));
  assert.equal(defaultPolicy().gates["pass-audit"], true);
  }
});
