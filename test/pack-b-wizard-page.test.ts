import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, deliver, sentOf, J, delay } from "./pack18-editor-harness.ts";
import { showFirstRun, stepOf, footer, pickFolderAs } from "./pack29-onboarding-page.setup.ts";

const tools = { claude: [true, true], codex: [false, null], opencode: [false, null] } as const;
for (const mode of ['ask', 'accept', 'plan', 'bypass']) test(`Pack B wizard: five steps, ${mode} payload, confirmed Bypass and one Start`, async () => {
  await withPage(async ({ ev, seed, waitFor, page }) => {
    await showFirstRun(ev, seed, tools);
    const steps = ['welcome','folder','tools','rules','ready'];
    assert.deepEqual(await ev("[...document.querySelectorAll('#first [data-step]')].map(e=>e.dataset.step)"), steps, "FOUND exactly five steps in order");
    for (let i=0;i<steps.length;i++) {
      assert.equal(await stepOf(ev), steps[i], `FOUND step ${i+1}: ${steps[i]}`);
      assert.match((await footer(ev)).count, new RegExp(`^Step ${i+1} of 5:`), "step count matches real order");
      if (i===1) {
        await ev("__folderAuto=false;true");
        await pickFolderAs(ev, 'C:\\work\\Wizard'); await click(ev, '#frunBrowse');
        const check = (await sentOf(ev, 'validateFirstRunFolder')).at(-1); assert.ok(check, "FOUND folder validation request");
        await deliver(ev, { type:'firstRunFolderValidation', requestId:check.requestId, ok:false, reason:'Folder is read only' });
        assert.equal(await ev("document.querySelector('#frunNext').disabled"), true, "folder refusal blocks Next");
        assert.match(await ev("document.querySelector('#frunFolderMsg').textContent"), /Folder is read only/);
        await ev("document.querySelector('#frunNext').disabled=false;document.querySelector('#frunNext').click();true");
        assert.equal(await stepOf(ev), 'folder', "forced Next cannot escape folder refusal");
        await ev("__folderAuto=true;true"); await click(ev, '#frunBrowse');
        await waitFor("!document.querySelector('#frunNext').disabled", "FOUND valid folder answer");
      }
      if(i<4) await click(ev, '#frunNext');
    }
    await click(ev, `input[name="frunMode"][value="${mode}"]`);
    if(mode==='ask') {
      // Keep setup required on the first state after reload, as a real unfinished install does.
      const state = await ev('__ccSeed');
      await page('Page.addScriptToEvaluateOnNewDocument', { source:`Object.defineProperty(window,'__ccSeed',{configurable:true,get(){return this.__savedSeed},set(v){this.__savedSeed=${J(state)}}});` });
      await page('Page.reload', { ignoreCache:true });
      await waitFor("document.querySelector('#first:not([hidden]) [data-step=ready]:not([hidden])')", "FOUND saved Ready draft after reload");
      await waitFor("!document.querySelector('#frunStart').disabled", "FOUND revalidated draft folder");
      assert.equal(await ev("document.querySelector('#frunName').value"), 'Wizard', "draft project name survives reload");
    }
    await click(ev, '#frunStart'); await click(ev, '#frunStart');
    if(mode==='bypass') {
      assert.equal((await sentOf(ev,'completeFirstRun')).length,0,"Bypass sends nothing before owner confirms");
      assert.equal(await ev("document.querySelector('#confirmTitle').textContent"),'Start in Bypass?');
      await click(ev,'#confirmCancel');
      assert.equal((await sentOf(ev,'completeFirstRun')).length,0,"Bypass cancellation sends nothing");
      await delay(450); await click(ev,'#frunStart'); await click(ev,'#confirmOk');
    }
    const sent=await sentOf(ev,'completeFirstRun');
    assert.equal(sent.length,1,"double Start sends exactly once");
    assert.equal(sent[0].permissionMode,mode,"selected permission mode reaches server payload");
    assert.equal(Object.hasOwn(sent[0],'confirmBypass'),mode==='bypass',"confirmBypass exists only for confirmed Bypass");
    if(mode==='bypass') assert.equal(sent[0].confirmBypass,true);
  });
});
