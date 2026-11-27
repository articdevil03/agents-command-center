import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { reported } from "./pack-b-report-fixture.ts";
import { state } from "./pack-a-fix8-fixture.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { allocateTaskScratch } from "../server/fixed-crew/task-scratch.ts";

test("F-134: exact eight extra fields survive the real rough report tool", async (t) => {
  const f = await reported(t, "rough");
  for (const key of ["result", "filesWrittenBytes", "checks", "mutationOutput", "mismatches", "scope", "limitations", "background"]) f.report[key] = { ignored: true };
  f.save(); assert.equal(Object.keys(f.read()).length, 11);
  assert.equal((await f.verifyReport()).executions.at(-1).verified, true);
});

test("F-125: inspection findings explain the exact field repair before recording success", async (t) => {
  const f = await reported(t, "inspect");
  f.report.findings = [{ id: "I1", executionId: f.id, text: "Inspection observation", real: true, minimal: false }]; f.save();
  await assert.rejects(f.verifyReport, /inspect.*findings.*\[\].*review/i);
  assert.equal(f.get().executions.at(-1)!.verified, false);
  f.report.findings = []; f.save(); assert.equal((await f.verifyReport()).stage, "inspected");
});

test("F-125: report identity and provenance cannot be invented", async (t) => {
  const f = await reported(t, "review");
  for (const [field, wrong, reason] of [["runId", "invented", /another run.*runId must be/], ["taskId", "invented", /another task version.*taskId must be.*planVersion must be/], ["planVersion", 99, /another task version.*taskId must be.*planVersion must be/]] as const) {
    const original = f.report[field]; f.report[field] = wrong; f.save();
    await assert.rejects(f.verifyReport, reason); f.report[field] = original;
  }
  f.report.findings = [{ id: "F1", executionId: "review-1", text: "Issue", real: true, minimal: false }]; f.save();
  assert.throws(f.read, new RegExp(`executionId must be ${f.id}`), "raw report parsing must preserve finding provenance");
  await assert.rejects(f.verifyReport, new RegExp(`executionId must be ${f.id}`));
  f.report.findings = []; f.report.resolved = ["does-not-exist"]; f.save();
  await assert.rejects(f.verifyReport, /Finding does-not-exist.*no verified fix batch/);
});

test("F-125: nonexistent or non-real triage targets refuse through the Planner tool", async (t) => {
  const f = await reported(t, "review");
  f.report.findings = [{ id: "N2", executionId: f.id, text: "Not real", real: false, minimal: false }]; f.save(); await f.verifyReport();
  const record: any = { ...f.record, id: "b9-triage", role: "planner", kind: "triage", logPath: join(f.root, "triage.log") };
  const journal = executionJournal(f.root, f.tab.id); journal.executions.push(record); saveJournal(f.root, f.tab.id, journal);
  state.runRecords.set(record.id, { ...f.bound, seatKey: `${f.tab.id}.planner`, logPath: record.logPath });
  state.fixedRunBindings.set(record.id, { root: f.root, tabId: f.tab.id, instance: f.actor.instance, policyRevision: f.get().policySnapshot!.revision });
  t.after(() => state.fixedRunBindings.delete(record.id));
  for (const target of ["does-not-exist", "N2"]) {
    const report = { ...f.report, runId: record.id, findings: [], decisions: [{ findingId: target, outcome: "FIX", reason: "Fix" }] };
    writeFileSync(record.logPath, `CC_REPORT_BEGIN\n${JSON.stringify(report)}\nCC_REPORT_END\n`);
    await assert.rejects(() => f.tool("accept_planner_report", { expected: f.expected(), runId: record.id }), new RegExp(`findingId ${target} must name a real saved finding`));
  }
});

test("F-125: invented scratch evidence and malformed reports name a repair", async (t) => {
  const f = await reported(t);
  f.report.evidence = [`.command-center-scratch/${f.tab.id}/invented/evidence/unit.log`]; f.save();
  await assert.rejects(f.verifyReport, /belongs to another run or is outside its evidence directory/);
  f.report.evidence = ["../outside.txt"]; f.save();
  await assert.rejects(f.verifyReport, /relative paths inside the project.*no empty, \. or \.\. segments/);
  delete f.report.evidence; f.save();
  await assert.rejects(f.verifyReport, /missing required key: evidence.*reconcile_task_execution.*no user action is needed/);
  const scratch = await allocateTaskScratch(f.root, f.project, f.tab.id, f.id, f.get().id);
  f.report.evidence = [scratch.evidencePrefix + "invented.log"]; f.save();
  await assert.rejects(f.verifyReport, /Evidence file.*invented.log is missing/);
  writeFileSync(join(scratch.evidence, "unit.log"), "Real fixture evidence");
  f.report.evidence = [scratch.evidencePrefix + "unit.log"]; f.save();
  assert.equal((await f.verifyReport()).executions.at(-1).verified, true);
});
