import "./pack-b-isolation.ts";
import nodeTest, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GATE_CATALOG, validateCatalog, type GateId } from "../server/workflow-gates/catalog.ts";
import { defaultPolicy, gateOn, validatePolicy, type GateHooks, finishedWithGatesOff } from "../server/workflow-gates/policy.ts";
import { assertTaskGate, freshFinal } from "../server/fixed-crew/task-gates.ts";
import { assertTaskComplete } from "../server/fixed-crew/task-completion.ts";
import { transitionTask } from "../server/fixed-crew/task-transitions.ts";
import { validateTask, type Task } from "../server/fixed-crew/task-types.ts";
import { policyFixture, off, runFor, unresolved, release, fixState } from "./pack-a-policy-fixture.ts";

const test = (name: string, check: (t: TestContext) => void) => nodeTest(name, (t) => assert.doesNotThrow(() => check(t), name));

const ids = ["plan-required", "scope-approval", "interrupted-work-hold", "settled-executions", "assigned-position", "rough-first", "current-rough", "visual-check", "leader-inspection", "rough-approval", "verified-implementation", "verified-execution", "required-checks", "current-evidence", "ordinary-review", "final-review", "fresh-independent-session", "planner-triage", "checkpoint", "accepted-fix-batch", "complete-fix-batch", "post-final-route", "minimal-only-route", "correction-coverage", "no-open-fix", "pass-audit", "approved-shipping-scope", "completed-shipping", "crew-only"];
// These refusals protect identity, truthful records or event structure rather than optional workflow.
const unconditional = ["A current server shipping offer is required.", "An implementation plan is required.", "This actor cannot record this task event.", "Unknown task event", "Unknown current execution", "This stage is set by its owning event", "The inspected rough revision changed", "Duplicate triage decisions", "Unknown or already triaged finding", "Execution already started", "Evidence identity does not match the server execution", "Only a running execution can report a result", "Read-only evidence changed its covered revision", "Only the exact unconsumed request can be cancelled", "No interrupted result to reconcile", "Accepted evidence cannot be abandoned", "Evidence must be successful, ended and current", "Invalid findings", "Only reviews can supply findings or coverage", "Duplicate or mismatched finding", "Unknown required check", "Only checks have a check name", "Unknown base final review"];
test("catalog has every named control and every refusal site is accounted for", () => {
  assert.deepEqual(GATE_CATALOG.map((gate) => gate.id), ids);
  validateCatalog(GATE_CATALOG);
  assert.throws(() => validateCatalog([...GATE_CATALOG, GATE_CATALOG[0]]));
  assert.throws(() => validateCatalog([{ id: "unknown", refusals: [] }]));
  const seen: string[] = [];
  for (const file of ["task-gates.ts", "task-completion.ts", "task-transitions.ts"]) {
    const actual = readFileSync(new URL(`../server/fixed-crew/${file}`, import.meta.url), "utf8");
    // These enriched refusals retain their catalogued prefix; executable fix13 tests check the details.
    const dynamic = [...actual.matchAll(/`(Reconcile the interrupted task before completion\.|Unresolved or unverified task execution\.|Finish the accepted fixes before shipping\.|Unknown or already triaged finding|Duplicate or mismatched finding|Fix every accepted finding in one sequential batch\.|A fresh follow-up must verify the accepted batch)[^`]*?\$\{[^\n]+?`/g)];
    assert.equal(dynamic.length, file === "task-completion.ts" ? 3 : file === "task-gates.ts" ? 2 : 3, `${file}: enriched refusal sites must be FOUND`);
    const source = dynamic.reduce((text, match) => text.replace(match[0], JSON.stringify(match[1])), actual)
      .replace('"Unknown required check: checkName or checkNames must name plan.checks entries"', '"Unknown required check"');
    assert.equal([...source.matchAll(/throw new Error\(/g)].length, [...source.matchAll(/throw new Error\("[^"]+"\)/g)].length, `${file}: every throw must have a catalogued literal message`);
    const helperCalls = [...source.matchAll(/requireGate\(task, "rough-approval", roughNextStep\(task\), action.kind, hooks\)/g)];
    assert.equal(helperCalls.length, file === "task-gates.ts" ? 1 : 0, `${file}: only the known rough-step helper may supply a dynamic refusal`);
    const unsettledMessages: string[] = [];
    const unsettledCalls = [...source.matchAll(/requireGate\(task, "settled-executions", unsettledNextStep\(\), action.kind, hooks\)/g)];
    assert.equal(unsettledCalls.length, file === "task-gates.ts" ? 1 : 0, "only the known unsettled helper supplies this refusal");
    if (unsettledCalls.length) {
      const helper = source.match(/function unsettledNextStep\(\): string \{([\s\S]*?)\n\}/)?.[1];
      assert.ok(helper, "unsettled helper must be FOUND whole");
      const messages = [...helper.matchAll(/return "([^"]+)"/g)].map((match) => match[1]);
      assert.equal(messages.length, 1, "one shared unsettled message must be FOUND");
      unsettledMessages.push(...messages);
      assert.ok((GATE_CATALOG.find((gate) => gate.id === "settled-executions")!.refusals as readonly string[]).includes(messages[0]));
    }
    const checkCalls = [...source.matchAll(/requireGate\(task, "required-checks", requiredChecksRefusal\(task, revision, "([^"]+)"\), (action.kind|"complete"), hooks\)/g)];
    assert.equal(checkCalls.length, file === "task-gates.ts" ? 2 : file === "task-completion.ts" ? 1 : 0, `${file}: every named-check refusal must be FOUND`);
    for (const match of checkCalls) assert.ok((GATE_CATALOG.find((gate) => gate.id === "required-checks")!.refusals as readonly string[]).includes(match[1]), `required-checks: UNMAPPED ${match[1]}`);
    assert.equal([...source.matchAll(/requireGate\(/g)].length, [...source.matchAll(/requireGate\([^,]+, "[^"]+", "[^"]+"/g)].length + helperCalls.length + unsettledCalls.length + checkCalls.length, `${file}: every gate call must name its control and refusal`);
    const refusals = [...source.matchAll(/(?:throw new Error\(|requireGate\([^,]+, "[^"]+", )"([^"]+)"/g)].map((match) => match[1]);
    refusals.push(...checkCalls.map((match) => match[1]));
    if (helperCalls.length) {
      const helper = source.match(/function roughNextStep\(task: Task\): string \{([\s\S]*?)\n\}/)?.[1];
      assert.ok(helper, "rough-step helper must be FOUND whole");
      const messages = [...helper.matchAll(/(?:return |\? |: )"([^"]+)"/g)].map((match) => match[1]);
      assert.equal(messages.length, 4, "every rough-step message must be FOUND");
      for (const message of messages) assert.ok((GATE_CATALOG.find((gate) => gate.id === "rough-approval")!.refusals as readonly string[]).includes(message), `rough-approval: UNMAPPED ${message}`);
      refusals.push(...messages);
    }
    assert.ok(refusals.length >= (file === "task-gates.ts" ? 24 : file === "task-completion.ts" ? 7 : 25), `${file}: matched ${refusals.length}: ${refusals.join("; ")}`);
    for (const refusal of refusals) assert.ok(unconditional.includes(refusal) || GATE_CATALOG.some((gate) => (gate.refusals as readonly string[]).includes(refusal)), `${file}: UNMAPPED ${refusal}`);
    for (const match of source.matchAll(/requireGate\([^,]+, "([^"]+)", "([^"]+)"/g)) {
      const entry = GATE_CATALOG.find((gate) => gate.id === match[1]);
      assert.ok(entry && (entry.refusals as readonly string[]).includes(match[2]), `${file}: wrong control ${match[1]} for ${match[2]}`);
    }
    seen.push(...refusals);
  }
  assert.ok(seen.length >= 60, `Matched ${seen.length}: ${seen.join("; ")}`);
  for (const gate of GATE_CATALOG) {
    assert.ok(gate.title && gate.group && gate.offConsequence, gate.id);
    if (!["crew-only", "correction-coverage"].includes(gate.id)) assert.ok(gate.refusals.length, gate.id);
  }
});
test("policy defaults ON, missing ids ON, strict validation and detached snapshots", (t) => {
  const policy = defaultPolicy(); assert.equal(Object.keys(policy.gates).length, ids.length);
  for (const gate of ids as GateId[]) { assert.equal(gateOn(policy, gate), true); assert.equal(gateOn(undefined, gate), true); assert.equal(gateOn({ revision: 2, gates: {} }, gate), true); }
  for (const gates of [{ unknown: false }, { checkpoint: "false" }, { checkpoint: null }]) assert.throws(() => validatePolicy({ revision: 1, gates }));
  assert.throws(() => gateOn(policy, "unknown" as GateId));
  const f = policyFixture(t); assert.equal(f.get().policySnapshot!.revision, 1); assert.deepEqual(f.get().policySnapshot, policy);
  policy.gates.checkpoint = false; assert.equal(f.get().policySnapshot!.gates.checkpoint, true);
});
type Case = { id: GateId; prepare: (task: Task) => void; call: (task: Task, hooks?: GateHooks) => unknown; hooks?: (task: Task) => GateHooks };
const action = (kind: any, route: any = "normal", change: any = "none") => (task: Task, hooks?: GateHooks) => assertTaskGate(task, { kind, route, change }, undefined, hooks);
const verify = (task: Task) => transitionTask(task, { type: "verify", executionId: runFor(task, "build").id, checkName: null, findings: [], resolved: [], baseFinal: null, unchanged: [] }, { role: "leader", sessionId: "independent" });
const cases: Case[] = [
  { id: "plan-required", prepare() {}, call: (task, hooks) => assertTaskGate(null, { kind: "build", route: "normal", change: "none" }, undefined, { ...hooks, leaderWorkRecord: task }) },
  { id: "scope-approval", prepare(task) { task.ownerScopeApproval = null; }, call: action("build") },
  { id: "interrupted-work-hold", prepare(task) { task.stage = "interrupted"; unresolved(task); }, call: action("assist"), hooks: (task) => release(task, "unknown-run") },
  { id: "settled-executions", prepare: unresolved, call: action("build"), hooks: (task) => release(task, "unknown-run") },
  { id: "assigned-position", prepare(task) { delete task.seats.coder; }, call: action("build"), hooks: (task) => ({ assignmentFallback: { taskId: task.id, role: "coder", policyRevision: 1, ownerSessionId: "owner", reason: "Use Leader assignment", time: new Date().toISOString() } }) },
  { id: "rough-first", prepare(task) { task.plan.visibleWork = true; }, call: action("build") },
  { id: "current-rough", prepare() {}, call: action("visualCheck") },
  { id: "visual-check", prepare() {}, call: action("inspect") },
  { id: "leader-inspection", prepare() {}, call: action("polish") },
  { id: "rough-approval", prepare(task) { task.plan.visibleWork = true; task.stage = "inspected"; }, call: action("polish") },
  { id: "verified-implementation", prepare(task) { runFor(task, "build").verified = false; }, call: action("review") },
  { id: "verified-execution", prepare(task) { const run = runFor(task, "build"); run.verified = false; run.evidence = []; }, call: verify },
  { id: "required-checks", prepare(task) { task.checks = []; }, call: action("review") },
  { id: "current-evidence", prepare(task) { const run = runFor(task, "build"); run.verified = false; run.resultRevision = "a".repeat(64); }, call: verify },
  { id: "ordinary-review", prepare(task) { task.reviews = []; }, call: action("final") },
  { id: "final-review", prepare(task) { task.plan.integration = true; task.plan.shipping = ["commit"]; }, call: action("commit") },
  { id: "fresh-independent-session", prepare() {}, call(task) { const run = { ...runFor(task, "review"), id: "new-review", sessionId: task.coordinatorSessions[0] }; assertTaskGate(task, { kind: "review", route: "normal", change: "none" }, run); } },
  { id: "planner-triage", prepare(task) { fixState(task); task.triage = {}; }, call: action("checkpoint") },
  { id: "checkpoint", prepare(task) { fixState(task); task.checkpoints = []; }, call: action("fix") },
  { id: "accepted-fix-batch", prepare() {}, call: action("fix"), hooks() { return {}; } },
  { id: "complete-fix-batch", prepare: fixState, call(task) { assertTaskGate(task, { kind: "fix", route: "normal", change: "logic" }, { ...runFor(task, "build"), kind: "fix", id: "new-fix", batch: [] }); } },
  { id: "post-final-route", prepare: fixState, call: action("fix", "postFinal", "logic") },
  { id: "minimal-only-route", prepare(task) { fixState(task); task.reviews.push({ ...task.reviews[0], final: true }); }, call: action("fix", "minimal", "logic") },
  { id: "no-open-fix", prepare(task) { fixState(task); task.plan.shipping = ["commit"]; }, call: action("commit") },
  { id: "approved-shipping-scope", prepare() {}, call: action("commit") },
  { id: "completed-shipping", prepare(task) { task.plan.shipping = ["commit"]; }, call: assertTaskComplete },
];
for (const entry of cases) test(`${entry.id}: real caller blocks ON, records bypass OFF, and blocks when restored ON`, (t) => {
  const f = policyFixture(t);
  if (entry.id === "accepted-fix-batch") f.run("checkpoint");
  const task = f.get(); entry.prepare(task);
  const before = structuredClone(task);
  assert.throws(() => entry.call(task, entry.hooks?.(task)));
  assert.deepEqual(task, before, "ON does not record skips");
  off(task, entry.id);
  let result: any;
  assert.doesNotThrow(() => { result = entry.call(task, entry.hooks?.(task)); });
  const after = result?.task ?? task;
  assert.ok(after.gateSkips!.some((skip: any) => skip.gateId === entry.id), `Missing skip setter for ${entry.id}`);
  if (["verified-execution", "current-evidence"].includes(entry.id)) assert.equal(runFor(after, "build").verified, false, "No fabricated verification");
  assert.equal(after.ownerRoughApproval, before.ownerRoughApproval);
  task.policySnapshot!.gates[entry.id] = true;
  assert.throws(() => entry.call(task, entry.hooks?.(task)));
});
test("ordinary review OFF permits shipping and completion but final ON remains required", (t) => {
  const task = policyFixture(t).get(); task.reviews = []; off(task, "ordinary-review");
  assertTaskGate(task, { kind: "final", route: "normal", change: "none" }); assertTaskComplete(task);
  task.plan.integration = true;
  assert.throws(() => assertTaskComplete(task), /final review/);
  task.plan.shipping = ["commit"];
  assert.throws(() => assertTaskGate(task, { kind: "commit", route: "normal", change: "none" }), /final review/);
  off(task, "final-review", "completed-shipping"); assertTaskComplete(task);
  const next = transitionTask(task, { type: "stage", stage: "complete" }, { role: "leader", sessionId: "leader" }).task;
  assert.equal(next.finishedWithGatesOff, true); assert.equal(finishedWithGatesOff(next), true); assert.equal(next.reviews.length, 0);
});

test("ordinary review shipping guard refuses ON and records the real missing review when OFF", (t) => {
  const task = policyFixture(t).get(); task.reviews = []; task.plan.shipping = ["commit"];
  assert.throws(() => assertTaskGate(task, { kind: "commit", route: "normal", change: "none" }), /fresh review/);
  off(task, "ordinary-review");
  assertTaskGate(task, { kind: "commit", route: "normal", change: "none" });
  assert.ok(task.gateSkips!.some(skip => skip.gateId === "ordinary-review" && skip.operation === "commit"));
  assert.deepEqual(task.reviews, []);
});
test("process gates OFF still require explicit identified releases and never release known live work", (t) => {
  const task = policyFixture(t).get(); const run = unresolved(task); off(task, "settled-executions");
  assert.throws(() => action("build")(task));
  assert.throws(() => action("build")(task, release(task, "different-run")));
  action("build")(task, release(task, run.id)); assert.equal(run.processEnd, "unknown"); assert.equal(run.status, "interrupted");
  run.status = "running"; assert.throws(() => action("build")(task, release(task, run.id)));
});
test("assigned position OFF requires an explicit fallback and plan OFF requires a bounded record", (t) => {
  const task = policyFixture(t).get(); delete task.seats.coder; off(task, "assigned-position");
  assert.throws(() => action("build")(task));
  assert.throws(() => action("build")(task, { assignmentFallback: { taskId: task.id, role: "reviewer1", policyRevision: 1, ownerSessionId: "owner", reason: "Wrong position fallback", time: new Date().toISOString() } }));
  assert.throws(() => assertTaskGate(null, { kind: "build", route: "normal", change: "none" }));
});
test("skip validation rejects altered identity, policy revision and derived finish flags", (t) => {
  const task = policyFixture(t).get(); task.ownerScopeApproval = null; off(task, "scope-approval"); action("build")(task);
  validateTask(task);
  for (const patch of [{ taskId: "wrong" }, { policyRevision: 99 }, { gateId: "unknown" }, { time: "bad" }]) {
    const copy = structuredClone(task); Object.assign(copy.gateSkips![0], patch); assert.throws(() => validateTask(copy));
  }
  assert.throws(() => validateTask({ ...task, finishedWithGatesOff: true }));
});
test("correction coverage ON refuses incomplete coverage, OFF preserves and records it", (t) => {
  const task = policyFixture(t).get(), revision = task.revision.digest, oldRevision = "b".repeat(64);
  task.plan.integration = true; task.plan.shipping = ["commit"];
  const base = runFor(task, "review"), final = { ...base, id: "final-old", kind: "final" as const, resultRevision: oldRevision };
  task.executions.push(final, { ...runFor(task, "build"), id: "fixed", kind: "fix", route: "postFinal", batch: [] });
  task.revisions.push({ digest: oldRevision, files: { "a.txt": "c".repeat(64) } });
  task.reviews.push({ executionId: final.id, revision: oldRevision, evidence: final.evidence, final: true, findings: [], resolved: [], baseFinal: null, unchanged: [] });
  const correction = task.reviews[0]; correction.baseFinal = final.id; correction.unchanged = ["wrong.txt"];
  assert.equal(freshFinal(task, revision), false); assert.throws(() => action("commit")(task), /final review/);
  off(task, "correction-coverage"); action("commit")(task);
  assert.ok(task.gateSkips!.some((skip) => skip.gateId === "correction-coverage")); assert.deepEqual(correction.unchanged, ["wrong.txt"]);
  task.policySnapshot!.gates["correction-coverage"] = true; assert.throws(() => action("commit")(task), /final review/);
});

test("repeated admitted operations append skips without changing prior records", (t) => {
  const task = policyFixture(t).get(); task.ownerScopeApproval = null; off(task, "scope-approval");
  action("build")(task); const first = structuredClone(task.gateSkips![0]); task.recordRevision++;
  action("build")(task); assert.equal(task.gateSkips!.length, 2); assert.deepEqual(task.gateSkips![0], first);
});
test("rough bypasses never create owner approval and scope OFF does not require it through rough gate", (t) => {
  const task = policyFixture(t).get(); task.plan.visibleWork = true; task.stage = "inspected";
  task.roughRevision = task.revision.digest;
  task.ownerRoughApproval = { planVersion: task.planVersion, digest: task.planDigest, revision: task.roughRevision };
  task.ownerScopeApproval = null; off(task, "scope-approval"); action("polish")(task);
  task.ownerRoughApproval = null; off(task, "rough-approval"); action("polish")(task);
  assert.equal(task.ownerRoughApproval, null); assert.equal(task.ownerScopeApproval, null);
});

test("correction coverage OFF records a bypass without manufacturing a resolved FIX", (t) => {
  const f = policyFixture(t), findingRun = f.action("review"); f.finish(findingRun);
  f.verify(findingRun, { findings: [{ id: "unfixed", executionId: findingRun, text: "Visible issue", real: true, minimal: false }] });
  f.apply({ type: "triage", decisions: [{ findingId: "unfixed", outcome: "FIX", reason: "Needs work" }] }, f.actors.planner);
  const review = f.action("review"); f.finish(review);
  const task = f.get(); off(task, "correction-coverage");
  const result = transitionTask(task, { type: "verify", executionId: review, checkName: null, findings: [], resolved: ["unfixed"], baseFinal: null, unchanged: [] }, f.actors.leader).task;
  assert.deepEqual(result.reviews.at(-1)!.resolved, []); assert.equal(result.triage.unfixed.outcome, "FIX");
  assert.ok(result.gateSkips!.some((skip) => skip.gateId === "correction-coverage")); validateTask(result);
});

test("released unknown work permits action reservation then start without claiming the old run ended", (t) => {
  const task = policyFixture(t).get(), old = unresolved(task); off(task, "settled-executions");
  const actor = { role: "leader" as const, sessionId: "leader" };
  const reserved = transitionTask(task, { type: "action", action: { kind: "build", route: "normal", change: "none" }, sessionId: "fresh-worker", batch: [] }, actor, false, release(task, old.id));
  const started = transitionTask(reserved.task, { type: "start", executionId: reserved.executionId! }, actor).task;
  assert.equal(started.executions.at(-1)!.status, "running");
  assert.equal(started.executions.find((run) => run.id === old.id)!.processEnd, "unknown");
  assert.equal(started.executions.find((run) => run.id === old.id)!.status, "interrupted");
  validateTask(started);
});
