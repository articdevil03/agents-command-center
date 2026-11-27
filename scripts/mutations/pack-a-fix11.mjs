export const packAFix11Mutations = [
  ["ccpa-fix11-unchanged", "server/main/fixed-task-tools.ts", 'unchanged: ["review", "final"].includes(run.kind) ? report.unchanged : []', 'unchanged: report.unchanged'],
  ["ccpa-fix11-plan-reason", "server/main/fixed-task-tools.ts", 'The assignment or permission changed while approving. Plan only is on, so nothing was started. Switch the tab out of Plan only, then ask again.', 'The assignment or permission changed while approving.'],
];
