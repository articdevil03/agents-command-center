import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, setValue, J, press, sentOf } from "./pack18-editor-harness.ts";

const rule = '[data-wr-row]';
test("Pack B settings: real server defaults, add, edit, delete, reset, scope, drafts and honest switches", async () => {
  await withPage(async ({ ev, waitFor, fixed, secondFixed, page }) => {
    await ev("openSettings(undefined,'workrules');true");
    await waitFor("document.querySelectorAll('#s-workrules [data-wr-row]').length===6", "FOUND six default rule rows");
    const defaults = await ev("[...document.querySelectorAll('[data-wr-row] b')].map(e=>e.textContent)");
    assert.deepEqual(defaults, ["Risk", "Plan flags", "Review", "Independent review", "File size", "Findings"], `FOUND default rules: ${defaults.join(', ')}`);
    await click(ev, '[data-wr="add"]');
    await setValue(ev, '[data-wr-field="title"]', 'Test rule');
    await setValue(ev, '[data-wr-field="text"]', '\u754c'.repeat(667));
    assert.match(await ev("document.querySelector('[data-wr-count=text]').textContent"), /2,001 of 2,000 bytes/);
    assert.equal(await ev("document.querySelector('[data-wr=save]').disabled"), true, "over-limit rule cannot save");
    const before = (await sentOf(ev, 'addWorkRule')).length;
    await click(ev, '[data-wr="save"]');
    assert.equal((await sentOf(ev, 'addWorkRule')).length, before, "disabled Save sent nothing");
    await setValue(ev, '[data-wr-field="text"]', 'A draft that must survive.');
    await click(ev, '[data-wr-scope="tab"]');
    await waitFor("Boolean(document.querySelector('[data-wr=add]'))", "FOUND tab rule list");
    await click(ev, '[data-wr-scope="global"]');
    assert.ok(await ev("Boolean(document.querySelector('[data-wr-field=text]'))"), "FOUND global draft text after scope switch");
    assert.equal(await ev("document.querySelector('[data-wr-field=text]').value"), 'A draft that must survive.', "global draft survives scope switch");
    await press(page, 'Escape'); await press(page, 'Escape');
    await click(ev, `#tabs [data-tab-id="${secondFixed!.id}"]`);
    await waitFor(`currentTab()?.id===${J(secondFixed!.id)}`, "FOUND selected second tab");
    await click(ev, `#tabs [data-tab-id="${fixed.id}"]`);
    await waitFor(`currentTab()?.id===${J(fixed.id)}`, "FOUND original selected tab");
    await ev("openSettings(undefined,'workrules');true");
    if (!(await ev("Boolean(document.querySelector('[data-wr-form]'))"))) await click(ev, '[data-wr="add"]');
    assert.equal(await ev("document.querySelector('[data-wr-field=text]').value"), 'A draft that must survive.', "unsaved text survives actual tab switch");
    await click(ev, '[data-wr="save"]');
    await waitFor("document.querySelectorAll('[data-wr-row]').length===7", "FOUND added rule from server answer");
    const id = await ev("[...document.querySelectorAll('[data-wr-row]')].find(e=>e.querySelector('b').textContent==='Test rule').dataset.wrRow");
    assert.ok(id, "FOUND added rule ID");
    const row = `${rule}[data-wr-row="${id}"]`;
    await click(ev, `${row} [data-wr="edit"]`);
    await setValue(ev, '[data-wr-field="text"]', 'Edited rule text.');
    await click(ev, '[data-wr="save"]');
    await waitFor(`document.querySelector(${J(row+' .wr-excerpt')})?.textContent==='Edited rule text.'`, "FOUND edited text from server");
    for (const enabled of [false, true]) {
      await click(ev, `${row} [data-wr="toggle"]`);
      await waitFor(`document.querySelector(${J(row+' [role=switch]')})?.getAttribute('aria-checked')===${J(String(enabled))}`, `FOUND switch ${enabled}`);
      assert.equal(await ev(`Boolean(document.querySelector(${J(row+' .wr-off')}))`), !enabled, "OFF badge matches persisted switch");
    }
    await click(ev, '[data-wr-scope="tab"]');
    await waitFor("Boolean(document.querySelector('[data-wr=add]'))", "FOUND tab list");
    await click(ev, '[data-wr="add"]');
    await setValue(ev, '[data-wr-field="title"]', 'Tab only');
    await setValue(ev, '[data-wr-field="text"]', 'Only this tab follows this.');
    await press(page, 'Escape'); await press(page, 'Escape');
    await click(ev, `#tabs [data-tab-id="${secondFixed!.id}"]`);
    await waitFor(`currentTab()?.id===${J(secondFixed!.id)}`, "FOUND second tab while first tab has an unsaved rule");
    await click(ev, `#tabs [data-tab-id="${fixed.id}"]`);
    await waitFor(`currentTab()?.id===${J(fixed.id)}`, "FOUND first tab again");
    await ev("openSettings(undefined,'workrules');true");
    await click(ev, '[data-wr="add"]');
    assert.ok(await ev("Boolean(document.querySelector('[data-wr-field=text]'))"), "FOUND tab draft after actual tab switch");
    assert.equal(await ev("document.querySelector('[data-wr-field=text]').value"), 'Only this tab follows this.', "this tab's unsaved text survives a tab switch");
    await click(ev, '[data-wr="save"]');
    await waitFor("document.querySelectorAll('[data-wr-row]').length===8", "FOUND independent tab rule");
    const writes = await sentOf(ev, 'addWorkRule');
    assert.deepEqual(writes.map(m=>[m.scope,m.tabId??null]), [['global',null],['tab',fixed.id]], "editor writes the chosen scope only");
    await click(ev, '[data-wr-scope="global"]');
    assert.equal(await ev("document.querySelectorAll('[data-wr-row]').length"), 7, "global list excludes tab rule");
    await click(ev, `${row} [data-wr="delete"]`); await click(ev, '#confirmOk');
    await waitFor("document.querySelectorAll('[data-wr-row]').length===6", "FOUND list after confirmed deletion");
    await click(ev, '[data-wr="reset"]'); await click(ev, '#confirmOk');
    await waitFor("document.querySelector('.wr-status').textContent.includes('default rules are back')", "FOUND reset reply");
    assert.deepEqual(await ev("[...document.querySelectorAll('[data-wr-row] b')].map(e=>e.textContent)"), defaults, "reset restores exact default titles");
    // The reset dialog counts the rules in plain words: "6 rules", "1 rule", never "1 rules".
    const resetBody = async () => { await click(ev, '[data-wr="reset"]'); const body = await ev("document.querySelector('#confirmBody').textContent"); await click(ev, '#confirmCancel'); return body; };
    assert.match(await resetBody(), /replaces all 6 rules for all projects/);
    for (let left = 6; left > 1; left -= 1) {
      await click(ev, `${rule} [data-wr="delete"]`); await click(ev, '#confirmOk');
      await waitFor(`document.querySelectorAll('[data-wr-row]').length===${left - 1}`, `FOUND ${left - 1} rules after a deletion`);
    }
    const one = await resetBody();
    assert.match(one, /replaces all 1 rule for all projects/, one);
    assert.doesNotMatch(one, /1 rules/);
  }, { realSocket: true, fixture: 'fixed2' });
});
