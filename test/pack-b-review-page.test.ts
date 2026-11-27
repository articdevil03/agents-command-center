import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, setValue, J, deliver, sentOf } from "./pack18-editor-harness.ts";
import { defaultWorkRules } from "../server/work-rules/defaults.ts";
import { showFirstRun, stepOf, pickFolderAs, auditScrolled } from "./pack29-onboarding-page.setup.ts";
import { AUDIT_JS } from "./overlap-audit-js.ts";
import { MIN_WIDTH, MIN_HEIGHT } from "../electron/window-state.js";

test("Pack B review: wizard drafts explain disabled Next, saved rules have an honest summary at the real minimum window", async () => {
  assert.deepEqual([MIN_WIDTH, MIN_HEIGHT], [900, 600], "exercise the app's real minimum window");
  await withPage(async ({ ev, page, seed, waitFor }) => {
    await page("Emulation.setDeviceMetricsOverride", { width: MIN_WIDTH, height: MIN_HEIGHT, deviceScaleFactor: 1, mobile: false });
    await showFirstRun(ev, seed, { claude: [true, true], codex: [false, null], opencode: [false, null] });
    const read = (await sentOf(ev, 'getWorkRules')).at(-1);
    assert.ok(read, "wizard requested the rules");
    const rules = defaultWorkRules();
    await deliver(ev, { type: 'workRules', requestId: read.requestId, available: true, revision: 0, global: rules, changedFromIncluded: false });
    await ev(`${AUDIT_JS};true`);
    for (const step of ["welcome", "folder", "tools", "rules", "ready"]) {
      assert.equal(await stepOf(ev), step, `FOUND ${step}`);
      await auditScrolled(ev, `minimum ${step}`, 2);
      if (step === "folder") {
        await pickFolderAs(ev, "C:\\work\\Review"); await click(ev, "#frunBrowse");
        await waitFor("!document.querySelector('#frunNext').disabled", "folder validated");
      }
      if (step === "rules") {
        await waitFor("document.querySelectorAll('#frunRules .frun-rule').length===6", "six included rules");
        await click(ev, '[name="frunRulesChoice"][value="customize"]');
        await click(ev, '#frunRules [data-wr="add"]');
        assert.equal(await ev("document.querySelector('#frunNext').disabled"), true, "opening a blank rule blocks Next");
        await setValue(ev, '#frunRules [data-wr-field="title"]', 'Draft');
        assert.equal(await ev("document.querySelector('#frunWhy').textContent"), "Save or cancel the rule you are writing first.", "draft change refreshes footer reason");
        await click(ev, '#frunRules [data-wr="cancel"]');
        assert.equal(await ev("document.querySelector('#frunNext').disabled"), false, "Cancel releases Next");
        const id = await ev("document.querySelector('#frunRules [data-wr-row]').dataset.wrRow");
        await click(ev, `#frunRules [data-wr-row="${id}"] [data-wr="toggle"]`);
        const toggle = (await sentOf(ev, 'setWorkRuleEnabled')).at(-1);
        assert.ok(toggle, "toggle sent to server"); rules[0].enabled = false;
        await deliver(ev, { type: 'workRules', requestId: toggle.requestId, available: true, revision: 1, global: rules, changedFromIncluded: true });
        await waitFor(`document.querySelector('#frunRules [data-wr-row="${id}"] [role=switch]').getAttribute('aria-checked')==='false'`, "saved OFF rule");
        await click(ev, '[name="frunRulesChoice"][value="keep"]');
      }
      if (step !== "ready") await click(ev, "#frunNext");
    }
    assert.equal(await ev("document.querySelector('.frun-rsum').textContent"), "Rules: 6, 5 ON, changed from the included set", "Keep these never claims edited defaults are unchanged");
    await ev("document.querySelector('#frunStart').scrollIntoView({block:'nearest'});true");
    assert.equal(await ev("(()=>{const r=document.querySelector('#frunStart').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()"), true, "Start reachable at minimum size");
    assert.equal(await ev("document.documentElement.scrollWidth<=innerWidth"), true, "no horizontal page scroll");
  });
});

test("Pack B review: rules restore keyboard focus and expose state once; byte warnings announce only transitions", async () => {
  await withPage(async ({ ev, waitFor }) => {
    await ev("openSettings(undefined,'workrules');true");
    await waitFor("document.querySelectorAll('#s-workrules [data-wr-row]').length===6", "rules loaded");
    const id = await ev("document.querySelector('[data-wr-row]').dataset.wrRow");
    const row = `[data-wr-row="${id}"]`;
    assert.equal(await ev(`document.querySelector(${J(row + ' [role=switch]')}).getAttribute('aria-label')`), 'Risk', "switch label contains no duplicate ON/OFF state");
    assert.equal(await ev(`document.querySelector(${J(row + ' .wr-chips')}).getAttribute('role')`), 'group', "position chips have a named group");
    await click(ev, row + ' [data-wr="edit"]');
    await setValue(ev, '[data-wr-field="text"]', 'Edited visible rule');
    await click(ev, '[data-wr="save"]');
    await waitFor(`document.activeElement?.dataset.wr==='edit'&&document.activeElement.dataset.wrRule===${J(id)}`, "saved rule returns focus to its Edit button");
    await click(ev, row + ' [data-wr="edit"]'); await click(ev, '[data-wr="cancel"]');
    await waitFor(`document.activeElement?.dataset.wr==='edit'&&document.activeElement.dataset.wrRule===${J(id)}`, "Cancel returns focus to the edited row");
    await click(ev, '[data-wr="add"]'); await click(ev, '[data-wr="cancel"]');
    await waitFor("document.activeElement?.dataset.wr==='add'", "new-rule Cancel returns focus to Add");
    await ev("openSettings(undefined,'crew');true"); await click(ev, '[data-fc-toggle="leader"]');
    assert.equal(await ev("document.querySelector('[data-fc-row=leader] .fc-bytes').hasAttribute('aria-live')"), false, "counter is not live");
    await ev("window.__limits=[];new MutationObserver(()=>__limits.push(document.querySelector('[data-fc-row=leader] .fc-limit-status').textContent)).observe(document.querySelector('[data-fc-row=leader] .fc-limit-status'),{childList:true});true");
    for (const length of [7400, 7401, 8193, 8194]) await setValue(ev, '[data-fc-extra="leader"]', 'x'.repeat(length));
    assert.deepEqual(await ev('__limits'), ['Instructions are near the byte limit.', 'Instructions are over the byte limit.'], "only crossing warning and over-limit announces");
  }, { realSocket: true });
});
