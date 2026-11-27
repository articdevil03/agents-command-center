import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, state } from "./pack-a-fix8-fixture.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { reportInstructions } from "../server/fixed-crew/task-reports.ts";
import { assertTaskGate, taskNextStep } from "../server/fixed-crew/task-gates.ts";

async function reported(t: any, kind: string, fields: Record<string, unknown> = {}) {
  const f = await setup(t, { visibleWork: kind === "rough" }); f.approve();
  if (kind === "review" || kind === "final") {
    f.run("build"); f.run("check", { checkName: "unit" });
    if (kind === "final") f.run("review");
  }
  const id = f.action(kind); f.apply({ type: "start", executionId: id });
  const record = f.journalRun(id), log = join(f.root, `${id}.log`);
  const report = { version: 1, runId: id, taskId: f.get().id, planVersion: 1, evidence: ["a.txt"],
    plan: null, findings: [], resolved: [], baseFinal: null, unchanged: ["untouched.txt"], decisions: [], ...fields };
  if (fields.findings) report.findings = [{ id: "finding", executionId: id, text: "Untrusted finding", real: true, minimal: false }];
  writeFileSync(log, `CC_REPORT_BEGIN\n${JSON.stringify(report)}\nCC_REPORT_END\n`);
  record.logPath = log;
  const journal = executionJournal(f.root, f.tab.id);
  Object.assign(journal.executions.find((run) => run.id === id)!, record); saveJournal(f.root, f.tab.id, journal);
  state.runRecords.set(id, { tabId: f.tab.id, seatKey: `${f.tab.id}.${record.role}`, status: "done", logPath: log } as any);
  return { ...f, id, verifyReport: () => f.tool("verify_task_evidence", { expected: f.expected(), runId: id, checkName: null }) };
}

test("R1 real evidence tool accepts rough informational unchanged and unlocks visual check", async (t) => {
  const f = await reported(t, "rough");
  const before = f.get();
  assert.equal(before.executions.at(-1)!.status, "running");
  const next = taskNextStep(before);
  assert.match(next, /finished with a usable report, call verify_task_evidence for that run/);
  assert.match(next, /Reconcile only if it ended without a usable report; reconcile marks it failed/);
  assert.throws(() => assertTaskGate(before, { kind: "visualCheck", route: "normal", change: "none" }),
    (error: Error) => error.message.includes(next), "refusal and next step share the same recovery instruction");
  let verified: any;
  await assert.doesNotReject(async () => { verified = await f.verifyReport(); }, "rough informational unchanged must not strand verification");
  const run = verified.executions.find((run: any) => run.id === f.id);
  assert.equal(run.status, "success"); assert.equal(run.verified, true); assert.equal(run.processEnd, "confirmed");
  assert.deepEqual(run.evidence, ["a.txt"]);
  assert.equal(verified.stage, "rough"); assert.equal(verified.roughRevision, verified.revision.digest);
  assert.equal(executionJournal(f.root, f.tab.id).executions.find((run) => run.id === f.id)!.consumed, true);
  const visual = f.action("visualCheck");
  assert.ok(visual, "the real task store admits the next visual check reservation");
});

for (const fields of [{ findings: true }, { resolved: ["finding"] }, { baseFinal: "final-run" }]) {
  test(`R1 non-review ${Object.keys(fields)[0]} remains refused`, async (t) => {
    const f = await reported(t, "rough", fields);
    await assert.rejects(f.verifyReport, /Only reviews can supply findings or coverage/);
    assert.equal(f.get().executions.at(-1)!.verified, false);
    assert.equal(executionJournal(f.root, f.tab.id).executions.at(-1)!.consumed, false);
  });
}

for (const kind of ["review", "final"]) test(`R1 ${kind} retains unchanged coverage`, async (t) => {
  const f = await reported(t, kind);
  const verified = await f.verifyReport();
  assert.deepEqual(verified.reviews.at(-1).unchanged, ["untouched.txt"]);
  assert.equal(verified.reviews.at(-1).final, kind === "final");
});

test("R1 report instructions restrict execution coverage without changing Planner schema or review coverage", () => {
  for (const kind of ["rough", "polish", "fix", "check", "build", "visualCheck", "inspect"]) {
    const text = reportInstructions({ id: "run", taskId: "task", planVersion: 1, kind } as any);
    assert.match(text, /unchanged must be \[\]/, kind);
    assert.match(text, /findings and resolved must be \[\]; baseFinal must be null/, kind);
    assert.match(text, /list changed or checked files in evidence only/, kind);
  }
  for (const kind of ["review", "final", "planning", "triage"]) {
    const text = reportInstructions({ id: "run", taskId: "task", planVersion: 1, kind } as any);
    if (kind === "triage") assert.match(text, /unchanged must be \[\]/, kind);
    else assert.doesNotMatch(text, /unchanged must be \[\]/, kind);
    if (kind === "planning") assert.match(text, /Valid report example/);
  }
});
