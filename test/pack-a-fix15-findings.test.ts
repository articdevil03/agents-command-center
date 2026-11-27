import test from "node:test";
import assert from "node:assert/strict";
import { setup, fixedTaskMessages } from "./pack-a-fix8-fixture.ts";
import { reserveFixedExecution, assertFixedTaskLaunch, fixedTreeEnd, fixedRunStatus } from "../server/main/fixed-task-launch.ts";
import { openFixFindings, hasOpenFix, assertTaskGate } from "../server/fixed-crew/task-gates.ts";
import { reportInstructions } from "../server/fixed-crew/task-reports.ts";

const { passAuditState, recordPassAudit } = await import("../server/fixed-crew/task-pass-audit.ts");

const action = { kind: "fix", route: "normal", change: "logic" } as const;
async function unclean(t: any, ownerRequest = false) {
  const f = await setup(t);
  if (ownerRequest) f.apply({ type: "plan", plan: f.plan, seats: { ...f.seats, leader: f.tab.fixedCrew!.preferences.leader.assignment! } }, f.actors.planner);
  for (const [slot, assignment] of Object.entries(f.get().seats)) f.tab.fixedCrew!.preferences[slot].assignment = assignment;
  f.approve(); f.run("build"); f.run("check", { checkName: "unit" });
  const review = f.action("review"); f.finish(review);
  f.verify(review, { findings: ["F1", "F2"].map((id) => ({ id, executionId: review, text: "Real issue", real: true, minimal: false })) });
  f.apply({ type: "triage", decisions: ["F1", "F2"].map((findingId) => ({ findingId, outcome: "FIX", reason: "User visible" })) }, f.actors.planner);
  f.run("checkpoint"); const fix = f.action("fix", { batch: ["F1", "F2"] }); f.finish(fix); f.verify(fix);
  const second = f.action("review"); f.finish(second);
  f.verify(second, { resolved: ["F1", "F2"], findings: [{ id: "R2-N1", executionId: second, text: "New issue", real: true, minimal: false }] });
  f.apply({ type: "triage", decisions: [{ findingId: "R2-N1", outcome: "FIX", reason: "User visible" }] }, f.actors.planner);
  return f;
}

test("S1 launch and gate agree after a resolving review raises another real FIX", async (t) => {
  const f = await unclean(t);
  const ids = ["F1", "F2", "R2-N1"];
  const read = new Map(fixedTaskMessages()).get("getFixedTask")!;
  await read(f.ws, { type: "getFixedTask", tabId: f.tab.id, requestId: "open-fix-view" });
  assert.deepEqual(f.replies.at(-1).task.openFixIds, ids, "panel receives the canonical server list");
  assert.deepEqual(openFixFindings(f.get()).map((f) => f.id), ids);
  let launch: ReturnType<typeof reserveFixedExecution> | undefined;
  assert.doesNotThrow(() => { launch = reserveFixedExecution(f.actor, action); }, "launch must admit the full accepted-clean batch");
  const { execution, context } = launch!;
  assert.deepEqual(f.get().executions.at(-1)!.batch, ids, "launch must batch unresolved ids from the accepted-clean rule");
  assert.doesNotThrow(() => assertTaskGate(f.get(), action, f.get().executions.at(-1)!));
  assertFixedTaskLaunch(f.tab.id, execution.role, context);
  fixedTreeEnd(f.tab.id, execution.id, true); fixedRunStatus(f.tab.id, execution.id, "done");
  f.apply({ type: "result", executionId: execution.id, taskId: f.get().id, planVersion: 1, role: execution.role,
    success: true, processEnd: "confirmed", evidence: ["a.txt"] }, f.store.actor(execution.role, f.get().executions.at(-1)!.sessionId));
  f.verify(execution.id);
  f.run("review", { resolved: ids });
  assert.equal(hasOpenFix(f.get()), false, "fresh clean review closes all three accepted fixes");
  const prompt = reportInstructions({ kind: "review" } as any, f.get());
  assert.match(prompt, /Saved FIX findings: \[\]/, "review prompt uses the same open list");
});

test("S1 mixed histories share the same open ids and bounded refusals name both lists", async (t) => {
  const f = await unclean(t), task = structuredClone(f.get());
  const original = task.reviews.at(-1)!;
  task.findings.push(...["clean", "unaccepted", "pass", "notreal"].map((id) => ({ id, executionId: original.executionId, text: id, real: id !== "notreal", minimal: false })));
  for (const id of ["clean", "unaccepted", "notreal"]) task.triage[id] = { outcome: "FIX", reason: "Real issue" };
  task.triage.pass = { outcome: "PASS", reason: "Harmless" };
  task.reviews.push({ ...original, findings: [], resolved: ["clean"] }, { ...original, executionId: "missing", findings: [], resolved: ["unaccepted"] });
  recordPassAudit(task, passAuditState(task).digest, [], { role: "owner", sessionId: "test-owner" });
  const ids = openFixFindings(task).map((f) => f.id);
  assert.deepEqual(ids, ["F1", "F2", "R2-N1", "unaccepted"]);
  const run = { ...task.executions.find((e) => e.kind === "fix")!, id: "next-fix", batch: ids };
  assert.doesNotThrow(() => assertTaskGate(task, action, run));
  assert.throws(() => assertTaskGate(task, action, { ...run, batch: ["R2-N1"] }), /Fix every accepted finding in one sequential batch\. Open ids: F1, F2, R2-N1, unaccepted\. Batch ids: R2-N1/);
  assert.throws(() => assertTaskGate(task, { kind: "commit", route: "normal", change: "none" }), /Open FIX ids: F1, F2, R2-N1, unaccepted/);
  for (let i = 0; i < 12; i++) { const id = `extra${i}`; task.findings.push({ id, executionId: original.executionId, text: id, real: true, minimal: false }); task.triage[id] = { outcome: "FIX", reason: "Real" }; }
  assert.throws(() => assertTaskGate(task, action, { ...run, batch: [] }), /and 6 more\. Batch ids: \(none\)/);
  assert.throws(() => assertTaskGate(task, action, { ...run, batch: Array.from({ length: 12 }, (_, i) => `batch${i}`) }), /Batch ids: batch0, batch1, batch2, batch3, batch4, batch5, batch6, batch7, batch8, batch9 and 2 more/);
  assert.throws(() => assertTaskGate(task, { kind: "commit", route: "normal", change: "none" }), /and 6 more\./);
});

test("S1 follow-up refusal names the finding and missing fix cause", async (t) => {
  const f = await unclean(t); const review = f.action("review"); f.finish(review);
  await assert.rejects(async () => f.verify(review, { resolved: ["R2-N1"] }), /A fresh follow-up must verify the accepted batch\. Finding R2-N1: no verified fix batch at the current revision lists it/);
});

test("S1 owner action endpoint reserves the same complete fix batch", async (t) => {
  const f = await unclean(t, true);
  const starts = () => f.peers.reduce((n, peer) => n + peer.starts.length, 0), before = starts();
  const handler = new Map(fixedTaskMessages()).get("requestFixedTaskAction")!;
  handler(f.ws, { type: "requestFixedTaskAction", ...f.expected(), action: "fix" });
  assert.deepEqual(f.get().executions.at(-1)!.batch, ["F1", "F2", "R2-N1"], "owner reservations must use the canonical batch");
  for (let i = 0; i < 200 && starts() === before; i++) await new Promise((done) => setImmediate(done));
  assert.ok(starts() > before, "the reservation must reach the real Leader delivery boundary");
  f.peers.at(-1)!.complete();
  await new Promise((done) => setImmediate(done));
  await new Promise((done) => setImmediate(done));
});
