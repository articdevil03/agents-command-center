import test from "node:test";
import assert from "node:assert/strict";
import { setup, state, approvalMessages } from "./pack-a-fix8-fixture.ts";

for (const cause of ["plan", "assignment"]) test(`R2 ${cause} approval refusal explains the actual cause`, async (t) => {
  const f = await setup(t); f.approve();
  f.tab.fixedCrew!.preferences.coder.assignment = { ...f.seats.coder! };
  await state.settingsService.setPermissionMode("tab1", "r2-ask", "ask", undefined, async () => true, () => false);
  const count = f.get().executions.length;
  const action = f.tool("request_task_action", { expected: f.expected(), kind: "build", brief: "Build approved work" })
    .then(() => "unexpected launch", (error: Error) => error.message);
  for (let n = 0; n < 200 && !state.pendingApprovals.size; n++) await new Promise<void>((done) => setImmediate(done));
  const card = [...state.pendingApprovals.values()][0]; assert.ok(card, `real fixed-work approval card FOUND: ${card ? "pending" : await action}`);
  if (cause === "plan") await state.settingsService.setPermissionMode("tab1", "r2-plan", "plan", undefined, async () => true, () => false);
  else f.tab.fixedCrew!.preferences.coder.assignment = { ...f.tab.fixedCrew!.preferences.coder.assignment!, effort: "high" };
  new Map(approvalMessages()).get("answerApproval")!(f.ws,
    { type: "answerApproval", requestId: "r2-allow", tabId: "tab1", approvalId: card.approvalId, allow: true });
  const refused = await action;
  assert.match(refused, /The assignment or permission changed while approving\./);
  if (cause === "plan") assert.equal(refused,
    "The assignment or permission changed while approving. Plan only is on, so nothing was started. Switch the tab out of Plan only, then ask again.",
    "Plan-only refusal must explain the mode and recovery");
  else assert.equal(refused, "The assignment or permission changed while approving.", "an assignment change keeps the original message");
  assert.equal(f.get().executions.length, count, "refusal creates no reservation or process");
  assert.equal(state.pendingApprovals.size, 0);
});
