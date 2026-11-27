export const packAFix9Mutations = [
  ["ccpa-fix9-rough-stage", "server/fixed-crew/task-gates.ts", '["discussion", "planned", "rough", "inspected"].includes(task.stage)\n    && (!task.roughRevision', 'true\n    && (!task.roughRevision'],
  ["ccpa-fix9-refusal-message", "server/main/messages/approvals.ts", 'approvalId: message.approvalId, message: reason', 'approvalId: message.approvalId'],
  ["ccpa-fix9-plan-multiedit", "server/leader-common/plan-tools.ts", '"Edit", "MultiEdit", "Write"', '"Edit", "Write"'],
  ["ccpa-fix9-decision-budget", "server/main/task-tool-output.ts", '  const decisions = sizedFields(view,', '  throw new Error("Task decision fields exceed the output budget.");\n  const decisions = sizedFields(view,'],
  ["ccpa-fix9-unicode-pages", "server/main/task-tool-output.ts", 'const end = pageEnd(text, offset, Math.min(offset + READ_PAGE, text.length));', 'const end = Math.min(offset + READ_PAGE, text.length);'],
];

// The live-mode tool class now shares the saved Plan class. Keep existing guard targets current.
export function packAFix9Repoint(row) {
  if (row[1] !== "server/leader/claude-options.ts") return row;
  const update = (text) => text.replaceAll('["Edit", "MultiEdit", "Write", "NotebookEdit", "Bash", "PowerShell"].includes(event.tool_name)', 'planRefusesTool(event.tool_name)');
  return [row[0], row[1], update(row[2]), update(row[3])];
}
