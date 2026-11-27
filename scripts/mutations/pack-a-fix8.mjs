const roughStep = `function roughNextStep(task: Task): string {
  if (!task.roughRevision || task.roughRevision !== task.revision.digest || !["rough", "inspected", "polish"].includes(task.stage)) return "Run and verify the rough first.";
  if (!roughApprovalReady(task) && gateOn(task.policySnapshot, "leader-inspection")) return task.executions.some((run) => run.kind === "visualCheck" && accepted(task, run.id, task.revision.digest))
    ? "Run and verify the Leader inspection of the rough; the owner's Approve rough button appears after that."
    : "Run the visual check, then the Leader inspection of the rough; the owner's Approve rough button appears after that.";
  return "Approve the rough before polish or review.";
}`;
export const packAFix8Mutations = [
  ["ccpa-fix8-tool-restriction", "server/main/messages/approvals.ts", "&& planRefusesTool(item.tool)", "&& true"],
  ["ccpa-fix8-capability", "server/main/messages/settings.ts", "&& running?.planWhileApprovalPending === true", "&& true"],
  ["ccpa-fix8-rough-step", "server/fixed-crew/task-gates.ts", roughStep, 'function roughNextStep(task: Task): string {\n  return "Run the visual check, then the Leader inspection of the rough.";\n}'],
  ["ccpa-fix8-approval-identity", "server/main/task-continuation.ts", "${revision}:${approval?.policyRevision ?? 0}:${approval?.planVersion ?? 0}", "${revision}"],
  ["ccpa-fix8-output-guard", "server/main/task-tool-output.ts", "  fitOutput(view);", "  // fitOutput removed by mutation"],
  ["ccpa-fix8-output-pages", "server/main/task-tool-output.ts", "const READ_PAGE = 8_000;", "const READ_PAGE = 80_000;"],
  ["ccpa-fix8-plan-guard", "server/main/messages/approvals.ts", "item.settle(message.allow && !planOnly);", "item.settle(message.allow);"],
  ["ccpa-fix8-locked-bypass", "server/main/messages/settings.ts", 'if (leader.modeLocked?.() && !(refusePendingForPlan && leader === running && nextMode === "plan")) throw busy();', 'if (leader.modeLocked?.()) throw busy();'],
];

// Repoint existing hook guards to the shared classification without changing their meaning.
export function packAFix8Repoint(row) {
  if (["ccpa-rough-on", "fct-rough-gate", "ccpa-fix6-rough-next-step"].includes(row[0])) return [row[0], row[1],
    'if (needsRoughApproval(task, action)) requireGate(task, "rough-approval", roughNextStep(task), action.kind, hooks);',
    'if (false) requireGate(task, "rough-approval", roughNextStep(task), action.kind, hooks);'];
  if (row[0] === "guard-approval-deny-on-stop") return [row[0], row[1],
    '  for (const item of [...pendingApprovals.values()]) if (item.tabId === tabId && item.origin.kind === "leader" && (!instance || item.origin.instance === instance)\n    && (!planOnly || planRefusesTool(item.tool))) { item.settle(false); refused = true; }', row[3]];
  if (row[0] === "ccpa-fix6-plan-refuses-card") return [row[0], row[1], row[2].replace("denyLeaderApprovals(tabId)", "denyLeaderApprovals(tabId, undefined, true)"), row[3]];
  if (!["audit-p3-plan-hook-tool-boundary", "guard-approval-hook-registration"].includes(row[0])) return row;
  const update = (text) => text.replace('!["Edit", "MultiEdit", "Write", "NotebookEdit", "Bash", "PowerShell"].includes(event.tool_name)', '!planRefusesTool(event.tool_name)');
  return [row[0], row[1], update(row[2]), update(row[3])];
}
