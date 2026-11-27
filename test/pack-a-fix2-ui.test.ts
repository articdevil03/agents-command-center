import test from "node:test";
import assert from "node:assert/strict";
import { editorTestMs, J, withPage, skipped, click, deliver, deliverState } from "./pack18-editor-harness.ts";

const REFUSAL = "Wait for the running work before changing gates.";
const ROW = '#s-gates [data-gate-row="checkpoint"]';

// F4 (round 2): a refusal stays while the facts behind it are the same (selected tab, that tab's gate revision, running work); a changed fact clears it.
for (const [name, change, restore] of [
  ["a refusal stays across a state message that changes none of the facts", "", ""],
  ["clears when the selected tab changes", "state.selectedTabId=state.projects[0].tabs[1].id", "state.selectedTabId=state.projects[0].tabs[0].id"],
  ["clears when the gate settings revision changes", "state.projects[0].tabs[0].workflowGates.revision=8", ""],
  ["clears when the running work ends", "state.projects[0].tabs[0].derived.leaderTurnActive=false", ""],
] as const) test("F4 gate refusal " + name, { timeout: editorTestMs(90000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered, waitFor }) => {
    await deliverState(ev, discovered, `state.projects[0].tabs[0].workflowGates.overrides={checkpoint:true};state.projects[0].tabs[0].workflowGates.revision=7;state.projects[0].tabs[0].derived.leaderTurnActive=true`);
    await click(ev, "#setBtn");
    await waitFor(`Boolean(document.querySelector(${J(ROW)}))`, "checkpoint row");
    await click(ev, `${ROW} [data-gate-tab]`);
    await click(ev, "#confirmOk");
    const sent = await ev(`window.__sent.filter((m)=>m.type==="setTabGateOverride").at(-1)`);
    assert.ok(sent?.requestId, "tab gate request FOUND");
    await deliver(ev, { type: "error", action: sent.type, requestId: sent.requestId, message: REFUSAL });
    const failed = () => ev(`document.querySelector(${J(ROW)})?.querySelectorAll('[data-gate-status="failed"]').length ?? 0`);
    assert.equal(await failed(), 1, "the refusal is shown");
    const same = `state.projects[0].tabs[0].workflowGates.overrides={checkpoint:true};state.projects[0].tabs[0].workflowGates.revision=7;state.projects[0].tabs[0].derived.leaderTurnActive=true`;
    await deliverState(ev, discovered, `${same};${change}`);
    if (!change) { assert.equal(await failed(), 1, "no fact changed: the refusal is still there"); return; }
    if (restore) await deliverState(ev, discovered, `${same};${restore}`);
    assert.equal(await failed(), 0, "a changed fact cleared the refusal");
  }, { fixture: "fixed2" });
});
