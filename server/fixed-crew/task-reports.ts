import { FIXED_CREW } from "./roster.ts";
import { SHIPPING_GUIDANCE } from "./task-shipping.ts";
import { openFixFindings } from "./task-gates.ts";
import { object, id, text, unique, path, type Plan, type Finding, type Task } from "./task-types.ts";
import type { FixedExecution } from "./task-execution.ts";
import { assertExecutionEnded } from "./task-execution.ts";
import { scanWorkerReport } from "./task-report-scan.ts";
import { examplePlan, planInstructions } from "./plan-schema.ts";
import { admitNewPlan } from "./task-plan.ts";
import { SCRATCH_FOLDERS, validateScratchEvidence } from "./task-scratch.ts";

export type WorkerReport = {
  version: 1; runId: string; taskId: string | null; planVersion: number;
  evidence: string[]; plan: Plan | null;
  findings: Finding[]; resolved: string[]; baseFinal: string | null; unchanged: string[];
  decisions: { findingId: string; outcome: "FIX" | "PASS"; reason: string }[];
};
const reportKeys = ["version", "runId", "taskId", "planVersion", "evidence", "plan", "findings", "resolved", "baseFinal", "unchanged", "decisions"];
function reportObject(value: any, keys: string[], label: string, allowExtra = false): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid task object keys. ${label} must be an object.`);
  const missing = keys.filter((key) => !Object.hasOwn(value, key));
  const extra = Object.keys(value).filter((key) => !keys.includes(key));
  if (missing.length) throw new Error(`Invalid task object keys. ${label} is missing required key: ${missing.join(", ")}. Required keys: ${keys.join(", ")}.`);
  if (!allowExtra && extra.length) throw new Error(`Invalid task object keys. ${label} has unknown key: ${extra.join(", ")}.`);
  if (!allowExtra) object(value, keys);
  // Unknown top-level report keys are ignored. Rebuild from known keys so extras are never stored or passed on; nested objects stay strict.
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}
function reportPath(value: unknown): void {
  try { path(value); }
  catch {
    const offending = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
    throw new Error(`Unsafe task path. Offending value: ${JSON.stringify(offending.slice(0, 80))}. evidence and unchanged must be nonempty strings of at most 512 characters, naming relative paths inside the project written with forward slashes: no empty, . or .. segments, no drive letters or colons, no backslashes, none of < > " | ? * or control characters U+0000-U+001F, no segment ending in a dot or space, no Windows reserved names (con, prn, aux, nul, com0-9, lpt0-9, case-insensitive, even with extensions).`);
  }
}
export function readWorkerReport(execution: FixedExecution, record: { status: string; logPath: string | null }, scratchDataRoot?: string): WorkerReport {
  if (execution.status !== "done") throw new Error("This run did not finish successfully.");
  assertExecutionEnded(execution);
  if (record.status !== "done" || !record.logPath || record.logPath !== execution.logPath) throw new Error("Missing server-bound successful run record.");
  // The whole server-bound log is scanned as a stream: only a report block's own bytes are bounded, never the transcript around it.
  const scanned = scanWorkerReport(record.logPath);
  if (!scanned) throw new Error("Expected exactly one bounded structured worker report.");
  const decoded = scanned.toString("utf8");
  if (!Buffer.from(decoded, "utf8").equals(scanned)) throw new Error("Worker report is not valid UTF-8.");
  const report = reportObject(JSON.parse(decoded), reportKeys, "Worker report", true);
  if (report.version !== 1) throw new Error("Unsupported worker report version.");
  if (report.runId !== execution.id) throw new Error(`Report belongs to another run. runId must be ${execution.id}. Copy this run's server-bound id.`);
  if (report.taskId !== execution.taskId || report.planVersion !== execution.planVersion) throw new Error(`Report belongs to another task version. taskId must be ${JSON.stringify(execution.taskId)} and planVersion must be ${execution.planVersion}. Copy both values from this run's context.`);
  unique(report.evidence, reportPath); unique(report.resolved, id); unique(report.unchanged, reportPath);
  if (report.evidence.some((name: string) => name.toLowerCase().startsWith(".command-center-scratch/"))) {
    if (!scratchDataRoot) throw new Error("Scratch evidence requires server storage context.");
    validateScratchEvidence(scratchDataRoot, execution.tabId, execution.id, report.evidence);
  }
  if (report.baseFinal !== null) id(report.baseFinal);
  if (report.plan !== null) admitNewPlan(report.plan);
  if (!Array.isArray(report.findings) || report.findings.length > 500 || !Array.isArray(report.decisions) || report.decisions.length > 500) throw new Error("Invalid worker report lists.");
  if (execution.kind === "triage" && report.findings.length) throw new Error(`Triage findings must be []; finding ${report.findings[0]?.id ?? "unknown"} must be referenced by decisions[].findingId, not copied or rewritten in findings.`);
  for (const [index, f] of report.findings.entries()) {
    reportObject(f, ["id", "executionId", "text", "real", "minimal"], `Worker report findings[${index}]`); id(f.id); text(f.text);
    if (f.executionId !== execution.id || typeof f.real !== "boolean" || typeof f.minimal !== "boolean") throw new Error(`Wrong finding provenance. findings[${f.id}].executionId must be ${execution.id}; real and minimal must be booleans.`);
  }
  for (const [index, d] of report.decisions.entries()) {
    reportObject(d, ["findingId", "outcome", "reason"], `Worker report decisions[${index}]`); id(d.findingId); text(d.reason);
    if (!["FIX", "PASS"].includes(d.outcome)) throw new Error("Invalid Planner decision.");
  }
  return report as WorkerReport;
}
export function reportInstructions(execution: FixedExecution, task?: Task | null): string {
  const instructions = `Return one JSON object between separate CC_REPORT_BEGIN and CC_REPORT_END lines. Do not repeat these delimiters elsewhere. Schema: version (1), runId (${JSON.stringify(execution.id)}), taskId (${JSON.stringify(execution.taskId)}), planVersion (${execution.planVersion}), evidence (relative paths), plan (the required Plan below for planning, otherwise null), findings (id, executionId, text, real, minimal), resolved (finding ids), baseFinal (run id or null), unchanged (relative paths), decisions (findingId, outcome FIX or PASS, reason). Empty lists are []. evidence and unchanged must be nonempty strings of at most 512 characters, naming relative paths inside the project written with forward slashes: no empty, . or .. segments, no drive letters or colons, no backslashes, none of < > " | ? * or control characters U+0000-U+001F, no segment ending in a dot or space, no Windows reserved names (con, prn, aux, nul, com0-9, lpt0-9, case-insensitive, even with extensions). extra top-level keys are ignored. Your report does not approve or launch anything. The evidence list must not contain .command-center-scratch/ paths of any other run. To refer to an earlier screenshot, describe it in a finding or summary text and name its run id, but do not list its path in evidence. ${!FIXED_CREW.find((seat) => seat.slot === execution.role)?.canWrite && !["check", "visualCheck"].includes(execution.kind) ? "Read-only roles must not create files or screenshots. Cite existing evidence only." : `Store generated evidence in the managed scratch evidence folder assigned in this run's prompt, and report its project-relative prefix. Browser profiles and scratch copies use the assigned ${SCRATCH_FOLDERS.browser}/ and ${SCRATCH_FOLDERS.temp}/ folders.`}`;
  const coverage = ["review", "final", "planning", "triage"].includes(execution.kind)
    ? "" : " Coverage is only for review and final runs. unchanged must be []; list changed or checked files in evidence only. findings and resolved must be []; baseFinal must be null.";
  const decisions = execution.kind === "triage" ? "" : " decisions must be []; only Planner triage may supply decisions.";
  let requirements = "";
  if (execution.kind === "check") requirements = ` In evidence, name every covered check exactly as written in plan.checks, as a separate path token (for example .command-center-scratch/${execution.tabId ?? "tab"}/${execution.id}/evidence/unit.log for unit). The Leader supplies checkName for one check or checkNames for several to verify_task_evidence; these are tool arguments, not report fields. Planned checks: ${JSON.stringify(task?.plan.checks ?? [])}.`;
  if (["review", "final"].includes(execution.kind)) requirements = ` Every findings[].executionId must be this run's own id ${JSON.stringify(execution.id)}, never an invented id such as review-1. List in resolved every open FIX finding id this review verified as fixed. Resolution requires a verified fix batch containing that id at the current revision and this run's selected reviewer role. A clean report with resolved [] leaves FIX findings open. Saved FIX findings: ${JSON.stringify(task ? openFixFindings(task) : [])}.`;
  if (execution.kind === "triage") requirements = ` findings and resolved must be []; baseFinal must be null; unchanged must be []. Refer to saved findings only through decisions[].findingId with outcome and reason. Do not copy or rewrite saved finding text in findings: the server accepts decisions, not replacement findings. Each findingId must identify a real saved finding not already triaged. Saved untriaged findings: ${JSON.stringify(task?.findings.filter((f) => f.real && !task.triage[f.id]) ?? [])}.`;
  if (execution.kind !== "planning") return instructions + coverage + decisions + requirements + " plan must be null.";
  const example: WorkerReport = { version: 1, runId: execution.id, taskId: execution.taskId, planVersion: execution.planVersion,
    evidence: [], plan: examplePlan(), findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [] };
  return `${instructions}${decisions}\n${SHIPPING_GUIDANCE}\nInitial planning uses taskId null and planVersion 0. Existing-task planning must copy the saved taskId and positive planVersion above exactly.\n${planInstructions()}\nValid report example (replace the example scope and paths with the actual work):\n${JSON.stringify(example, null, 2)}`;
}
