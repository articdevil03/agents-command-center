import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, state } from "./pack-a-fix8-fixture.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { reportInstructions } from "../server/fixed-crew/task-reports.ts";

async function reported(t: any, fields: Record<string, unknown> = {}) {
  const f = await setup(t); f.approve();
  const id = f.action("build"); f.apply({ type: "start", executionId: id });
  const record = f.journalRun(id), log = join(f.root, `${id}.log`);
  const report = { version: 1, runId: id, taskId: f.get().id, planVersion: 1, evidence: ["a.txt"],
    plan: null, findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [], ...fields };
  writeFileSync(log, `CC_REPORT_BEGIN\n${JSON.stringify(report)}\nCC_REPORT_END\n`);
  record.logPath = log;
  const journal = executionJournal(f.root, f.tab.id);
  Object.assign(journal.executions.find((run) => run.id === id)!, record); saveJournal(f.root, f.tab.id, journal);
  state.runRecords.set(id, { tabId: f.tab.id, seatKey: `${f.tab.id}.${record.role}`, status: "done", logPath: log } as any);
  return { ...f, id, verifyReport: () => f.tool("verify_task_evidence", { expected: f.expected(), runId: id, checkName: null }) };
}

test("S2 real evidence entry point distinguishes decisions, plan and empty evidence refusals", async (t) => {
  const f = await reported(t, { decisions: [{ findingId: "finding", outcome: "FIX", reason: "Worker suggestion" }] });
  await assert.rejects(f.verifyReport, { message: "Execution report decisions must be []; only Planner triage may supply decisions." }, "decisions refusal must name the field");
  assert.equal(f.get().executions.at(-1)!.verified, false);
  assert.equal(executionJournal(f.root, f.tab.id).executions.at(-1)!.consumed, false);
});
test("S2 real evidence entry point names a present plan", async (t) => {
  const f = await reported(t);
  const log = join(f.root, `${f.id}.log`);
  const report = { version: 1, runId: f.id, taskId: f.get().id, planVersion: 1, evidence: ["a.txt"],
    plan: f.plan, findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [] };
  writeFileSync(log, `CC_REPORT_BEGIN\n${JSON.stringify(report)}\nCC_REPORT_END\n`);
  await assert.rejects(f.verifyReport, { message: "Execution report plan must be null." });
});
test("S2 real evidence entry point names empty evidence", async (t) => {
  const f = await reported(t, { evidence: [] });
  await assert.rejects(f.verifyReport, { message: "Execution report evidence must not be empty." });
});
test("S2 empty decisions still verify through the real evidence tool", async (t) => {
  const f = await reported(t);
  const verified = await f.verifyReport();
  assert.equal(verified.executions.at(-1).verified, true);
  assert.equal(executionJournal(f.root, f.tab.id).executions.at(-1)!.consumed, true);
});
test("S2 report instructions reserve decisions for triage and plans for planning", () => {
  for (const kind of ["rough", "build", "polish", "fix", "check", "visualCheck", "inspect", "review", "final", "assist", "planning", "triage"]) {
    const text = reportInstructions({ id: "run", taskId: "task", planVersion: 1, kind } as any);
    if (kind === "triage") assert.doesNotMatch(text, /decisions must be \[\]/);
    else assert.match(text, /decisions must be \[\]/, kind);
    if (kind === "planning") assert.doesNotMatch(text, /plan must be null/);
    else assert.match(text, /plan must be null/, kind);
  }
});
