import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, state } from "./pack-a-fix8-fixture.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { readWorkerReport, reportInstructions } from "../server/fixed-crew/task-reports.ts";

async function reported(t: any) {
  const f = await setup(t); f.approve();
  const id = f.action("build"); f.apply({ type: "start", executionId: id });
  const record = f.journalRun(id), log = join(f.root, `${id}.log`);
  const report: any = { version: 1, runId: id, taskId: f.get().id, planVersion: 1, evidence: ["a.txt"],
    plan: null, findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [] };
  const save = () => writeFileSync(log, `CC_REPORT_BEGIN\n${JSON.stringify(report)}\nCC_REPORT_END\n`);
  save(); record.logPath = log;
  const journal = executionJournal(f.root, f.tab.id);
  Object.assign(journal.executions.find((run) => run.id === id)!, record); saveJournal(f.root, f.tab.id, journal);
  const bound = { tabId: f.tab.id, seatKey: `${f.tab.id}.${record.role}`, status: "done", logPath: log } as any;
  state.runRecords.set(id, bound);
  return { ...f, id, report, record, save, read: () => readWorkerReport(record, bound),
    verifyReport: () => f.tool("verify_task_evidence", { expected: f.expected(), runId: id, checkName: null }) };
}

test("extra top-level report fields are ignored and never returned or stored", async (t) => {
  const f = await reported(t), keys = Object.keys(f.report);
  for (const key of ["result", "filesWrittenBytes", "checks", "mutationOutput", "mismatches", "scope", "limitations", "background"]) f.report[key] = { ignored: true };
  f.save();
  let parsed: any;
  assert.doesNotThrow(() => { parsed = f.read(); }, "eight extra report keys must be accepted");
  assert.deepEqual(Object.keys(parsed), keys);
  assert.equal(Object.keys(parsed).length, 11);
  const task = await f.verifyReport();
  assert.equal(task.executions.at(-1).verified, true);
  for (const key of ["filesWrittenBytes", "mutationOutput", "background"]) assert.equal(JSON.stringify(task).includes(key), false);
});

test("missing top-level key names the key and all required keys", async (t) => {
  const f = await reported(t); delete f.report.evidence; f.save();
  assert.throws(f.read, /^Error: Invalid task object keys\. Worker report is missing required key: evidence\. Required keys: version, runId, taskId, planVersion, evidence, plan, findings, resolved, baseFinal, unchanged, decisions\./);
});

test("nested findings and decisions stay strict and name index and unknown or missing keys", async (t) => {
  const f = await reported(t);
  for (const [list, valid, missing] of [
    ["findings", { id: "F1", executionId: f.id, text: "Issue", real: true, minimal: false }, "real"],
    ["decisions", { findingId: "F1", outcome: "FIX", reason: "Fix it" }, "reason"],
  ] as const) {
    f.report[list] = [{ ...valid, surprise: true }]; f.save();
    assert.throws(f.read, new RegExp(`Invalid task object keys\\. Worker report ${list}\\[0\\] has unknown key: surprise`));
    f.report[list] = [{ ...valid }]; delete f.report[list][0][missing]; f.save();
    assert.throws(f.read, new RegExp(`Worker report ${list}\\[0\\] is missing required key: ${missing}`));
    f.report[list] = [];
  }
});

test("unsafe evidence and unchanged paths name bounded offending values and rule", async (t) => {
  const f = await reported(t);
  for (const field of ["evidence", "unchanged"]) {
    for (const value of ["../outside.txt", "checks/../unit.log", "C:/file", "src\\a.ts", "../" + "x".repeat(100)]) {
      f.report[field] = [value]; f.save();
      assert.throws(f.read, (error: Error) => {
        assert.ok(error.message.startsWith("Unsafe task path"));
        assert.ok(error.message.includes(JSON.stringify(value.slice(0, 80))));
        assert.match(error.message, /evidence and unchanged must be nonempty strings.*relative paths inside the project.*forward slashes.*no backslashes/);
        if (value.length > 80) assert.equal(error.message.includes(value.slice(0, 81)), false);
        return true;
      });
    }
    for (const value of [null, { toString: null }, []]) {
      f.report[field] = [value]; f.save();
      assert.throws(f.read, /Unsafe task path\. Offending value:/);
    }
    f.report[field] = [];
  }
});

test("refused report gives usable reconcile advice and reconciliation marks only the run failed", async (t) => {
  const f = await reported(t); delete f.report.evidence; f.save();
  await assert.rejects(f.verifyReport, /Invalid task object keys\..*The run's report was refused, not the run\..*reconcile_task_execution with a reason \(it marks the run failed\).*no user action is needed/);
  const result = await f.tool("reconcile_task_execution", { expected: f.expected(), runId: f.id, reason: "Report cannot be corrected" });
  assert.equal(result.reconciled, true);
  assert.equal(f.get().executions.at(-1)!.status, "failed");
});

test("unchanged valid report verifies and instructions describe accepted paths and ignored extras", async (t) => {
  const f = await reported(t);
  assert.equal((await f.verifyReport()).executions.at(-1).verified, true);
  assert.match(reportInstructions(f.record, f.get()), /evidence and unchanged must be nonempty strings.*forward slashes.*no backslashes.*extra top-level keys are ignored/);
});
