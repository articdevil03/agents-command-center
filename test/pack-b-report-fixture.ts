import "./pack-b-isolation.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, state } from "./pack-a-fix8-fixture.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { readWorkerReport } from "../server/fixed-crew/task-reports.ts";

export async function reported(t: any, kind = "build") {
  const f = await setup(t, { visibleWork: ["rough", "visualCheck", "inspect"].includes(kind) }); f.approve();
  if (["review", "final"].includes(kind)) { f.run("build"); f.run("check", { checkName: "unit" }); }
  if (kind === "final") f.run("review");
  if (["visualCheck", "inspect"].includes(kind)) f.run("rough");
  if (kind === "inspect") f.run("visualCheck");
  const id = f.action(kind as any); f.apply({ type: "start", executionId: id });
  const record = f.journalRun(id), log = join(f.root, `${id}.log`);
  const report: any = { version: 1, runId: id, taskId: f.get().id, planVersion: 1, evidence: ["a.txt"],
    plan: null, findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [] };
  const save = () => writeFileSync(log, `CC_REPORT_BEGIN\n${JSON.stringify(report)}\nCC_REPORT_END\n`);
  save(); record.logPath = log;
  const journal = executionJournal(f.root, f.tab.id);
  Object.assign(journal.executions.find((run) => run.id === id)!, record); saveJournal(f.root, f.tab.id, journal);
  const bound: any = { tabId: f.tab.id, seatKey: `${f.tab.id}.${record.role}`, status: "done", logPath: log };
  state.runRecords.set(id, bound);
  return { ...f, id, report, record, bound, save, read: () => readWorkerReport(record, bound, f.root),
    verifyReport: () => f.tool("verify_task_evidence", { expected: f.expected(), runId: id, checkName: kind === "check" ? "unit" : null }) };
}
