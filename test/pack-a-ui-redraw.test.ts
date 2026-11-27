import test from "node:test";
import assert from "node:assert/strict";
import { editorTestMs, J, withPage, skipped, click, deliverState, delay } from "./pack18-editor-harness.ts";

test("A5e Continue redraws on busy start and end without a tab switch; Release requires the exact phrase", { timeout: editorTestMs(90000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered, fixed }) => {
    const item = { runId: "redraw", tabId: fixed.id, taskId: null, planVersion: 0, role: "planner", status: "done", delivery: "waiting", leaderInstanceId: "leader-redraw" };
    const run = { runId: "release", taskId: null, planVersion: 0, role: "planner", status: "interrupted", processEnded: false, receiptExists: false, stuck: true };
    const state = (busy: boolean) => `const tab=state.projects[0].tabs[0];tab.fixedTask=null;tab.leaderContinuations=${J([item])};tab.derived.leaderTurnActive=${busy};tab.offGates=["interrupted-work-hold"];tab.recoveryRuns=${J([run])};`;
    for (const busy of [false, true, false]) {
      await deliverState(ev, discovered, state(busy));
      const shown = await ev(`(()=>{const card=document.querySelector('[data-fct-card="continue"]');const button=card?.querySelector('[data-fct-continue="redraw"]');return button?{disabled:button.disabled,text:card.textContent}:null})()`);
      console.log("A5e Continue busy", busy, JSON.stringify(shown));
      assert.ok(shown, "Continue card and button FOUND");
      assert.equal(shown.disabled, busy);
      assert.equal(shown.text.includes("The Leader is replying. Wait before continuing."), busy);
    }
    await click(ev, '[data-fct-recover="release"]');
    assert.equal(await ev(`document.querySelector('#confirmOk').disabled`), true, "Release starts disabled with no phrase");
    const phrase = "release may leave a process running and editing files";
    // A trailing space (phone keyboards) still matches; a leading space, a short or a different phrase does not.
    for (const typed of ["", "wrong", phrase.slice(0, -1), " " + phrase, phrase + " ", phrase, ""]) {
      await ev(`(()=>{const input=document.querySelector('#confirmPhrase');input.value=${J(typed)};input.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
      const disabled = await ev(`document.querySelector('#confirmOk').disabled`);
      const matches = typed.trimEnd() === phrase;
      console.log("A5e Release phrase matched:", matches, "disabled:", disabled);
      assert.equal(disabled, !matches);
    }
    await ev(`document.querySelector('#confirmOk').disabled=false;document.querySelector('#confirmOk').click();true`);
    assert.equal(await ev(`window.__sent.filter((m)=>m.type==='releaseUnknownTaskExecution').length`), 0, "forced wrong phrase sends nothing");
    await ev(`(()=>{const input=document.querySelector('#confirmPhrase');input.value=${J(phrase + " ")};input.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
    await click(ev, '#confirmOk');
    assert.equal(await ev(`window.__sent.filter((m)=>m.type==='releaseUnknownTaskExecution').length`), 1, "the phrase with a trailing space sends once");
    const sent = await ev(`JSON.stringify(window.__sent.filter((m)=>m.type==='releaseUnknownTaskExecution')[0])`);
    assert.ok(sent.includes(JSON.stringify(phrase)) && !sent.includes(JSON.stringify(phrase + " ")), "the trimmed phrase is what is sent");
  }, { fixture: "fixed" });
});

test("A5e narrow strip reveals the selected tab on selection, tab changes and reconnect", { timeout: editorTestMs(90000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, page, discovered, secondFixed, waitFor }) => {
    const id = secondFixed!.id;
    await page("Emulation.setDeviceMetricsOverride", { width: 700, height: 800, deviceScaleFactor: 1, mobile: false });
    // Keep a truly narrow strip even when the fixture's crew rail starts collapsed.
    await ev(`document.querySelector('#tabs').style.maxWidth='240px';true`);
    const change = `state.projects[0].tabs.forEach((tab)=>tab.name='A long tab title '+tab.id);`;
    await deliverState(ev, discovered, change);
    await click(ev, `#tabs [data-tab-id="${id}"]`);
    const visible = `(()=>{const strip=document.querySelector('#tabs'),tab=strip.querySelector('[aria-selected="true"]');if(!tab)return false;const b=strip.getBoundingClientRect(),r=tab.getBoundingClientRect();return tab.dataset.tabId===${J(id)}&&r.left>=b.left-1&&r.right<=b.right+1})()`;
    const check = async (label: string) => {
      await waitFor(visible, label);
      console.log("A5e selected tab FOUND and visible:", label, await ev(`document.querySelector('#tabs').scrollLeft`));
    };
    await check("selection");
    await ev(`document.querySelector('#tabs').scrollLeft=0;true`);
    assert.equal(await ev(visible), false, "control: selected tab starts offscreen");
    await deliverState(ev, discovered, change);
    await check("state update");
    await ev(`window.__socket.close();true`);
    await delay(50);
    await click(ev, '#conn [data-reconnect]');
    await waitFor(`document.querySelector('#conn').hidden`, "reconnected");
    await check("reconnect");
    await page("Emulation.setDeviceMetricsOverride", { width: 1440, height: 800, deviceScaleFactor: 1, mobile: false });
    await ev(`(()=>{const strip=document.querySelector('#tabs');strip.style.maxWidth='';strip.scrollLeft=0;return new Promise((ok)=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok(true))))})()`);
    await check("wide control before resize");
    await page("Emulation.setDeviceMetricsOverride", { width: 700, height: 800, deviceScaleFactor: 1, mobile: false });
    await check("resize to 700px");
  }, { fixture: "fixed2" });
});
