import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, deliver, deliverState, sentOf, taskFixture, J } from "./pack18-editor-harness.ts";
import { serveTask } from "./fixed-crew-task-archives-helpers.ts";

test("Pack B historical PASS gate explains its exemption and has no live switch", async () => {
  await withPage(async ({ ev, discovered }) => {
    await deliverState(ev, discovered, "state.projects[0].tabs[0].workflowGates.historicalPassAudit=true;");
    await ev("openSettings(undefined,'gates');true");
    assert.match(await ev("document.querySelector('[data-gate-row=pass-audit]').textContent"), /Not used by this task \(started before this gate existed\)/);
    assert.equal(await ev("document.querySelectorAll('[data-gate-row=pass-audit] [role=switch]').length"), 0, "historical row has no false ON switch");
    await deliverState(ev, discovered, "state.projects[0].tabs[0].workflowGates.historicalPassAudit=false;");
    assert.equal(await ev("document.querySelector('[data-gate-tab=pass-audit]').getAttribute('aria-checked')"), "true", "new task still defaults ON");
  });
});

for (const fix of [true, false]) test(`Pack B PASS card: ${fix ? 'Fix this one' : 'Keep all'} sends once and waits for server answer`, async () => {
  await withPage(async ({ ev, waitFor, discovered, work, fixed }) => {
    const task = taskFixture(work, fixed.id, 'fixOpen');
    await serveTask(ev, waitFor, discovered, task);
    await waitFor("__sent.some(m=>m.type==='getPassAudit')", "FOUND PASS audit read");
    const [read] = await sentOf(ev, 'getPassAudit'); assert.ok(read, "FOUND getPassAudit request");
    const list = [{ findingId: 'finding1', finding: 'src/panel.js:12 Needs attention', reason: 'Harmless wording' },
      { findingId: 'finding2', finding: 'src/panel.js:22 A comment', reason: 'Comment only' }];
    const audit = { type: 'passAudit', requestId: read.requestId, tabId: fixed.id, taskId: task.id, planVersion: 1, recordRevision: task.recordRevision, digest: 'd'.repeat(64), state: 'pending', list };
    await deliver(ev, audit);
    await waitFor("Boolean(document.querySelector('[data-fct-pass-audit=pending]'))", "FOUND pending audit card");
    assert.deepEqual(await ev("[...document.querySelectorAll('[data-fct-pass-fix]')].map(e=>e.dataset.fctPassFix)"), list.map(f=>f.findingId), "FOUND every audit finding exactly once");
    assert.equal(await ev("document.querySelectorAll('.wr-ptext .fct-chip').length"), 0, "a finding's file location stays in its text; no second chip is built");
    assert.equal(await ev("document.querySelector('[data-fct-pass=fix]').disabled"), true, "no selection refuses Fix");
    if (fix) {
      await click(ev, '[data-fct-pass-fix="finding2"]');
      assert.deepEqual(await ev("[...document.querySelectorAll('[data-fct-pass-fix]:checked')].map(e=>e.dataset.fctPassFix)"), ['finding2'], "Fix this one selects exactly that item");
    }
    const selector = `[data-fct-pass="${fix?'fix':'keep'}"]`;
    await click(ev, selector); await click(ev, selector);
    const sent = await sentOf(ev, 'submitPassAudit');
    assert.equal(sent.length, 1, "double submit sends exactly once");
    assert.deepEqual(sent[0].fixIds, fix ? ['finding2'] : [], "wire payload carries only owner selection");
    assert.equal(await ev("document.querySelector('[data-fct-pass-audit]').dataset.fctPassAudit"), 'pending', "card stays pending before reply");
    await deliver(ev, { ...audit, requestId: sent[0].requestId, state: 'answered', receipt: { decisions: list.map(f=>({ findingId:f.findingId, decision:fix&&f.findingId==='finding2'?'fix':'keep' })) } });
    await waitFor("Boolean(document.querySelector('[data-fct-pass-audit=answered]'))", "FOUND answered audit card");
    assert.match(await ev("document.querySelector('[data-fct-pass-audit]').textContent"), fix ? /1 of 2 chosen to fix/ : /Kept all 2 as passed/);
    assert.equal(await ev(`document.querySelectorAll(${J(selector)}).length`), 0, "answer controls removed after server answer");
  });
});
