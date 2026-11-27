export const packAFix10Mutations = [
  ["ccpa-fix10-approved-rough", "server/fixed-crew/task-gates.ts", 'task.plan.visibleWork && !(approvalCurrent(task, task.ownerRoughApproval) && task.ownerRoughApproval?.revision === task.roughRevision)\n    && ["discussion"', 'task.plan.visibleWork && ["discussion"'],
  ["ccpa-fix10-stored-index", "server/main/task-tool-output.ts", 'String(indexes[Number(fieldPath[keys.length])])', 'String(Number(fieldPath[keys.length]))'],
];

export function packAFix10Repoint(row) {
  return row[0] === "ccpa-fix8-output-guard" ? [row[0], row[1], "  fitOutput(view, full, storedIndexes);", row[3]] : row;
}
