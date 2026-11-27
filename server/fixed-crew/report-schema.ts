import type { WorkerReport } from "./task-reports.ts";
import type { FixedExecution } from "./task-execution.ts";

// Keep successful-but-unverified results available for reconciliation. The
// unchanged list is informational outside reviews and is ignored by the caller.
export function assertReportContext(execution: FixedExecution, report: WorkerReport): void {
  if (!["review", "final"].includes(execution.kind)
    && (report.findings.length || report.resolved.length || report.baseFinal !== null)) {
    throw new Error(`Only reviews can supply findings or coverage. The ${execution.kind} report cannot supply review findings or coverage. Set findings and resolved to []; set baseFinal to null. Put observations in the summary or ask for a review run.`);
  }
}
