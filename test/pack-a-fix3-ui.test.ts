import test from "node:test";
import assert from "node:assert/strict";
import { editorTestMs, J, withPage, skipped, click, deliver, deliverState } from "./pack18-editor-harness.ts";

const ROW = '#s-gates [data-gate-row="checkpoint"]';
const REFUSAL = "Wait for the running work before changing gates.";
const IDLE = `for(const tab of state.projects.flatMap(p=>p.tabs)){tab.derived.busy=false;tab.derived.leaderTurnActive=false;tab.derived.workingSeats=[];tab.pendingApprovals=[]}`;
const SAME = `${IDLE};state.projects[0].tabs[0].workflowGates.revision=7`;
const failed = (ev: (expression: string) => Promise<any>) => ev(`document.querySelector(${J(ROW)})?.querySelectorAll('[data-gate-status="failed"]').length ?? -1`);

test("G1 not-sent switch clears and reconnect state is drawn", { timeout: editorTestMs(90000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered }) => {
    await deliverState(ev, discovered, SAME);
    await click(ev, "#setBtn");
    await click(ev, `${ROW} [data-gate-tab]`);
    // The transport can close before its close event updates connState and disables the switch.
    await ev("window.__socket.readyState=3;true");
    await click(ev, "#confirmOk");
    assert.match(await ev(`document.querySelector(${J(ROW)}).textContent`), /Not sent: Command Center is not connected/);
    await ev("window.__socket.readyState=1;true");
    await assert.doesNotReject(deliverState(ev, discovered, `${SAME};const gates=state.projects[0].tabs[0].workflowGates;gates.defaults.checkpoint=false;gates.overrides={};gates.policy.gates.checkpoint=false`), "reconnect state must be processed without a no-facts crash");
    assert.equal(await failed(ev), 0, "reconnect cleared the no-facts refusal");
    assert.equal(await ev(`document.querySelector(${J(ROW + ' [data-gate-tab]')}).getAttribute('aria-checked')`), "false", "the reconnect state's OFF switch was drawn");
  }, { fixture: "fixed2" });
});

for (const [name, scope, cause, message] of [
  ["global refusal tracks another fixed tab", "global", "state.projects[0].tabs[1].derived.leaderTurnActive=true", REFUSAL],
  ["global other refusal clears when another tab stops", "global", "state.projects[0].tabs[1].derived.leaderTurnActive=true", "Select this tab before changing gates."],
  ["tab refusal counts pending approvals", "tab", "state.projects[0].tabs[0].pendingApprovals=[{approvalId:'g2-approval',tool:'Bash',summary:'wait',createdAt:1}]", REFUSAL],
  ["global refusal counts another tab's pending approvals", "global", "state.projects[0].tabs[1].pendingApprovals=[{approvalId:'g2-global',tool:'Bash',summary:'wait',createdAt:1}]", REFUSAL],
  ["tab scope ignores work in another tab", "tab", "state.projects[0].tabs[1].derived.leaderTurnActive=true", REFUSAL],
  ["late running refusal clears even when captured idle", "tab", "", REFUSAL],
  ["unrelated refusal stays when no facts changed", "tab", "", "Select this tab before changing gates."],
] as const) test("G2 " + name, { timeout: editorTestMs(90000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered }) => {
    await deliverState(ev, discovered, `${SAME};${cause}`);
    await click(ev, "#setBtn");
    await click(ev, `${ROW} [data-gate-${scope}]`);
    await click(ev, "#confirmOk");
    const type = scope === "global" ? "setGlobalGateDefault" : "setTabGateOverride";
    const sent = await ev(`window.__sent.filter(m=>m.type===${J(type)}).at(-1)`);
    assert.ok(sent?.requestId, "gate request FOUND");
    await deliver(ev, { type: "error", action: type, requestId: sent.requestId, message });
    assert.equal(await failed(ev), 1, "the refusal is shown");
    await deliverState(ev, discovered, `${SAME};${cause}`);
    const scopeRunning = Boolean(cause) && name !== "tab scope ignores work in another tab";
    assert.equal(await failed(ev), scopeRunning || message !== REFUSAL ? 1 : 0, "same-state refusal reflects visible work in its scope");
    await deliverState(ev, discovered, SAME);
    assert.equal(await failed(ev), !cause && message !== REFUSAL ? 1 : 0, "idle state clears running-work refusals and work transitions only");
  }, { fixture: "fixed2" });
});
