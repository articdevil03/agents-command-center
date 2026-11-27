import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { runner, makeRun, FakeProc, captureCallbacks, spawnReturning, runArtifact } from "./runner-helpers.ts";
import { readWorkerReport } from "../server/fixed-crew/task-reports.ts";

for (const conflicting of [false, true]) test(`A6 real runner preserves split stdout reports with interleaved stderr; conflict=${conflicting}`, () => {
  const child = new FakeProc(), capture = captureCallbacks(), run = makeRun({ runId: `a6-stream-${conflicting}` });
  const started = runner.runSeat(run, "Return the worker report", capture.callbacks, spawnReturning(child));
  assert.equal(started.ok, true); if (!started.ok) return;
  const report = { version: 1, runId: run.runId, taskId: null, planVersion: 0, evidence: ["owned.txt"], plan: null,
    findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [] };
  const block = (value: unknown) => `CC_REPORT_BEGIN\n${JSON.stringify(value)}\nCC_REPORT_END\n`;
  const first = block(report), split = first.indexOf('"evidence"') + 8;
  child.stdout.emit("data", Buffer.from(first.slice(0, split)));
  child.stderr.emit("data", Buffer.from("stray stderr line\nCC_REPORT_BEGIN\nnot a report\nCC_REPORT_END\n"));
  assert.match(capture.outputs.map(({ text }) => text).join(""), /stray stderr line/, "stderr remains visible before exit");
  child.stdout.emit("data", Buffer.from(first.slice(split)));
  child.stdout.emit("data", Buffer.from(block(conflicting ? { ...report, evidence: [] } : report)));
  child.emit("close", 0);
  const logPath = runArtifact(run, started.timestamp, "log");
  const execution: any = { id: run.runId, taskId: null, planVersion: 0, status: "done", processEnded: true, logPath };
  const read = () => readWorkerReport(execution, { status: "done", logPath });
  console.log("A6 stream log matched:", readFileSync(logPath, "utf8"));
  if (conflicting) assert.throws(read, /Worker report blocks differ/);
  else {
    let accepted;
    assert.doesNotThrow(() => { accepted = read(); }, "split stdout reports are accepted despite interleaved stderr");
    assert.deepEqual(accepted, report);
  }
  assert.equal(existsSync(`${logPath}.stderr`), false, "owned stderr spool removed");
  assert.equal(runner.isRunning(run.runId), false);
});
