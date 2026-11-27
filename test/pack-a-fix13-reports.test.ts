import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, state } from "./pack-a-fix8-fixture.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { reportInstructions } from "../server/fixed-crew/task-reports.ts";
import { fixedWorkerPrompt } from "../server/main/fixed-task-launch.ts";
import { assertTaskGate } from "../server/fixed-crew/task-gates.ts";

async function reported(t: any, kind: "build" | "check" | "review" | "final" = "build") {
  const f = await setup(t); f.approve();
  if (["review", "final"].includes(kind)) { f.run("build"); f.run("check", { checkName: "unit" }); }
  if (kind === "final") f.run("review");
  const id = f.action(kind); f.apply({ type: "start", executionId: id });
  const record = f.journalRun(id), log = join(f.root, `${id}.log`);
  const report: any = { version: 1, runId: id, taskId: f.get().id, planVersion: 1, evidence: ["a.txt"],
    plan: null, findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [] };
  const save = () => writeFileSync(log, `CC_REPORT_BEGIN\n${JSON.stringify(report)}\nCC_REPORT_END\n`);
  save(); record.logPath = log;
  const journal = executionJournal(f.root, f.tab.id);
  Object.assign(journal.executions.find((run) => run.id === id)!, record); saveJournal(f.root, f.tab.id, journal);
  state.runRecords.set(id, { tabId: f.tab.id, seatKey: `${f.tab.id}.${record.role}`, status: "done", logPath: log } as any);
  return { ...f, id, report, record, save, verifyReport: (args = {}) => f.tool("verify_task_evidence", { expected: f.expected(), runId: id, checkName: null, ...args }) };
}

test("S2 check refusal names the missing tool field and bound evidence field", async (t) => {
  const f = await reported(t, "check");
  await assert.rejects(() => f.verifyReport(), /Check verification requires checkName or checkNames from plan.checks/, "check-name refusal must identify checkName or checkNames");
  await assert.rejects(() => f.verifyReport({ checkNames: ["unit"] }), /evidence must name every checkNames entry: unit/);
  f.report.evidence = ["checks/unit.log"]; f.save();
  assert.equal((await f.verifyReport({ checkNames: ["unit"] })).executions.at(-1).verified, true);
  const prompt = fixedWorkerPrompt(f.tab.id, f.id, "Check");
  assert.match(prompt, /checkName for one check or checkNames for several/);
  assert.match(prompt, /Planned checks: \["unit"\]/);
  assert.match(prompt, /tool arguments, not report fields/);
});

for (const kind of ["review", "final"] as const) {
  test(`S2 ${kind} finding provenance names expected executionId`, async (t) => {
    const f = await reported(t, kind);
    f.report.findings = [{ id: "F1", executionId: "review-1", text: "Issue", real: true, minimal: false }]; f.save();
    await assert.rejects(() => f.verifyReport(), new RegExp(`findings\\[F1\\].executionId must be ${f.id}`));
    const prompt = fixedWorkerPrompt(f.tab.id, f.id, "Review");
    assert.ok(prompt.includes(`Every findings[].executionId must be this run's own id "${f.id}"`));
    assert.match(prompt, /List in resolved every open FIX finding id/);
    f.report.findings[0].executionId = f.id; f.save();
    assert.equal((await f.verifyReport()).executions.at(-1).verified, true);
  });
}

test("S2 triage takes decisions, never copied or rewritten saved findings", async (t) => {
  const f = await reported(t, "review");
  f.report.findings = [{ id: "F1", executionId: f.id, text: "Saved text", real: true, minimal: false }]; f.save();
  await f.verifyReport();
  // Only vendor output is synthetic. Parsing, bound log, provenance and saved triage setter are real.
  const record = { ...f.record, id: "triage-run", role: "planner", kind: "triage", status: "done", logPath: join(f.root, "triage.log") } as any;
  const journal = executionJournal(f.root, f.tab.id); journal.executions.push(record); saveJournal(f.root, f.tab.id, journal);
  state.runRecords.set(record.id, { tabId: f.tab.id, seatKey: `${f.tab.id}.planner`, status: "done", logPath: record.logPath } as any);
  state.fixedRunBindings.set(record.id, { root: f.root, tabId: f.tab.id, instance: f.actor.instance, policyRevision: f.get().policySnapshot!.revision });
  t.after(() => state.fixedRunBindings.delete(record.id));
  const accept = () => f.tool("accept_planner_report", { expected: f.expected(), runId: record.id });
  const report = { ...f.report, runId: record.id, findings: [{ ...f.report.findings[0], text: "Rewritten" }], decisions: [] };
  const readFile = () => writeFileSync(record.logPath, `CC_REPORT_BEGIN\n${JSON.stringify(report)}\nCC_REPORT_END\n`);
  readFile();
  await assert.rejects(accept, /Triage findings must be \[\]; finding F1 must be referenced by decisions\[\].findingId/);
  report.findings = []; report.decisions = [{ findingId: "wrong", outcome: "FIX", reason: "Fix" }] as any;
  readFile();
  await assert.rejects(accept, /decisions\[\].findingId wrong/);
  report.decisions[0].findingId = "F1";
  readFile(); await accept();
  assert.equal(f.get().triage.F1.outcome, "FIX");
  assert.match(reportInstructions(record, f.get()), /Do not copy or rewrite saved finding text/);
});

test("S2 shipping names unresolved ids and both review kinds can resolve a real fix", async (t) => {
  const f = await reported(t, "review");
  f.report.findings = [{ id: "F1", executionId: f.id, text: "Fix it", real: true, minimal: false }]; f.save(); await f.verifyReport();
  f.apply({ type: "triage", decisions: [{ findingId: "F1", outcome: "FIX", reason: "Fix it" }] }, f.actors.planner);
  f.run("checkpoint"); const fix = f.action("fix", { batch: ["F1"] }); f.finish(fix); f.verify(fix);
  f.run("review");
  assert.throws(() => assertTaskGate(f.get(), { kind: "commit", route: "normal", change: "none" }), /Finish the accepted fixes before shipping\. Open FIX ids: F1.*resolved/);
  for (const kind of ["review", "final"] as const) {
    const id = f.action(kind); f.finish(id); f.verify(id, { resolved: ["F1"] });
    assert.deepEqual(f.get().reviews.at(-1)!.resolved, ["F1"]);
  }
  assert.doesNotThrow(() => assertTaskGate(f.get(), { kind: "commit", route: "normal", change: "none" }));
});
