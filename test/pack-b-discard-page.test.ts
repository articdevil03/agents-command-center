import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, deliver, deliverState, sentOf, taskFixture, J } from "./pack18-editor-harness.ts";
const offer = { tabId: "example-development", repository: true, branch: "main", commit: true, push: true, defaults: ["commit"], digest: "a".repeat(64), destination: { displayUrl: "../remote.git", remote: "origin", localBranch: "main", destinationBranch: "main" } };

// F-157: "Discard this plan" exists only on a plan card still awaiting its FIRST approval, behind the app's confirm step.
test("PDP1 the control appears only on a first-approval plan card, asks to confirm, sends one exact message, and fits 700x800 in light and dark", async () => {
  await withPage(async ({ ev, page, waitFor, discovered, work, fixed }) => {
    const serve = async (task: any, planningPending = false) => {
      const from = await ev("__sent.length");
      await deliverState(ev, discovered, "state.projects[0].tabs[0].fixedTask=" + J({ taskId: task.id, planVersion: task.planVersion, detailRevision: task.recordRevision, stage: task.stage, planningPending }));
      await waitFor("__sent.slice(" + from + ").some(m=>m.type===\"getFixedTask\")", "FOUND new task request");
      const req = await ev("__sent.slice(" + from + ").find(m=>m.type===\"getFixedTask\")");
      await deliver(ev, { type: "fixedTask", requestId: req.requestId, tabId: fixed.id, task, shippingOffer: offer });
    };
    const discard = '[data-fct-discard=plan]';
    const task = taskFixture(work, fixed.id, "planned"); task.discardable = true;
    await serve(task);
    assert.equal(await ev(`document.querySelector('${discard}')?.textContent`), "Discard this plan");
    assert.equal(await ev(`document.querySelector('${discard}').disabled`), false);
    // Fits 700x800, light and dark.
    await page("Emulation.setDeviceMetricsOverride", { width: 700, height: 800, deviceScaleFactor: 1, mobile: false });
    for (const theme of ["light", "dark"]) {
      await ev("setTheme(" + J(theme) + ");true");
      assert.equal(await ev(`document.documentElement.scrollWidth<=innerWidth && (()=>{const r=document.querySelector('${discard}').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.width>0})()`), true, "control fits 700x800 in " + theme);
    }
    // The confirm step comes first: nothing is sent until it is accepted.
    await click(ev, discard);
    assert.equal(await ev("document.querySelector('#confirmModal').hidden"), false, "the usual confirm dialog opened");
    assert.equal(await ev("document.querySelector('#confirmTitle').textContent"), "Discard this plan?");
    assert.equal((await sentOf(ev, "discardFixedPlan")).length, 0, "nothing sent before the confirm");
    await ev("document.querySelector('#confirmOk').click();true");
    await waitFor("window.__sent.some(m=>m.type==='discardFixedPlan')", "FOUND the discard message");
    const sent = (await sentOf(ev, "discardFixedPlan"));
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(sent[0]).sort(), ["planVersion", "recordRevision", "requestId", "tabId", "taskId", "type"]);
    assert.equal(sent[0].taskId, task.id); assert.equal(sent[0].planVersion, task.planVersion); assert.equal(sent[0].recordRevision, task.recordRevision);
    // A refusal is shown on the card and the control is usable again.
    await deliver(ev, { type: "error", requestId: sent[0].requestId, tabId: fixed.id, action: "discardFixedPlan", message: "A plan is being written. Wait for it to end, then discard." });
    await waitFor(`/Not discarded: A plan is being written/.test(document.querySelector('[data-fct-card=plan]').textContent)`, "FOUND the refusal on the card");
    assert.equal(await ev(`document.querySelector('${discard}').disabled`), false);
    // While a newer plan is being written the control is disabled and says so.
    task.recordRevision++; await serve(task, true);
    assert.equal(await ev(`document.querySelector('${discard}').disabled`), true);
    assert.match(await ev("document.querySelector('[data-fct-card=plan]').textContent"), /Discard is available once the new plan is written/);
    // Not on a revised plan after an approval (server says not discardable), and not on an approved task.
    task.recordRevision++; task.discardable = false; await serve(task);
    assert.equal(await ev(`document.querySelectorAll('${discard}').length`), 0, "no control when the server does not allow it");
    // Round 10: when the journal blocks the archive the card shows the server's real reason instead of a Discard that cannot work.
    task.recordRevision++; task.discardBlocked = "This plan cannot be discarded yet: Journal has unfinished work. Recover or abandon the interrupted Planner run first, then discard."; await serve(task);
    assert.equal(await ev(`document.querySelectorAll('${discard}').length`), 0, "still no dead Discard button");
    assert.match(await ev("document.querySelector('[data-fct-card=plan]').textContent"), /cannot be discarded yet: Journal has unfinished work\. Recover or abandon/);
    const approved = taskFixture(work, fixed.id, "approved"); approved.discardable = false;
    await serve(approved);
    assert.equal(await ev(`document.querySelectorAll('${discard}').length`), 0, "no control on an approved task");
  });
});

// Round 11 X1: recovery changes only the journal, so the summary's discardState (same task, plan and revision) is what makes the card read the detail again.
test("PDP2 a changed discardState alone makes the page ask for the detail again: the blocked reason turns into the Discard button with no reload", async () => {
  await withPage(async ({ ev, waitFor, discovered, work, fixed }) => {
    const reason = "This plan cannot be discarded yet: Journal has unfinished work. Recover or abandon the interrupted Planner run first, then discard.";
    const task = taskFixture(work, fixed.id, "planned");
    const serve = async (discardState: string, detail: any) => {
      const from = await ev("__sent.length");
      await deliverState(ev, discovered, "state.projects[0].tabs[0].fixedTask=" + J({ taskId: task.id, planVersion: task.planVersion, detailRevision: task.recordRevision, stage: task.stage, planningPending: false, discardState }));
      await waitFor("__sent.slice(" + from + ").some(m=>m.type===\"getFixedTask\")", "FOUND a task request for " + discardState.slice(0, 12));
      const req = await ev("__sent.slice(" + from + ").find(m=>m.type===\"getFixedTask\")");
      await deliver(ev, { type: "fixedTask", requestId: req.requestId, tabId: fixed.id, task: { ...task, ...detail }, shippingOffer: offer });
    };
    const discard = '[data-fct-discard=plan]';
    await serve(reason, { discardable: false, discardBlocked: reason });
    assert.equal(await ev(`document.querySelectorAll('${discard}').length`), 0, "blocked: no Discard button");
    assert.match(await ev("document.querySelector('[data-fct-card=plan]').textContent"), /cannot be discarded yet/);
    // The run is abandoned: the revision is the same, only discardState moved.
    await serve("ok", { discardable: true, discardBlocked: null });
    assert.equal(await ev(`document.querySelector('${discard}')?.textContent`), "Discard this plan", "the button appears without a reload");
    assert.doesNotMatch(await ev("document.querySelector('[data-fct-card=plan]').textContent"), /cannot be discarded yet/);
  });
});
