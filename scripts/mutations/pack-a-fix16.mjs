export const packAFix16Mutations = [
  ["ccpa-fix16-report-shape", "server/fixed-crew/task-reports.ts",
    'const report = reportObject(JSON.parse(decoded), reportKeys, "Worker report", true);',
    'const report = JSON.parse(decoded); object(report, reportKeys);'],
  ["ccpa-fix16-report-recovery", "server/main/fixed-task-tools.ts",
    'boundReport(actor, runId, task)',
    'boundReport(actor, runId)'],
];
