import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, J, editorTestMs } from "./pack18-editor-harness.ts";

test("update page: supported-only controls, ready notice, Later, busy plain text, hostile metadata, switch and teardown", { timeout: editorTestMs(90000) }, async () => {
  await withPage(async ({ ev, page, reload, waitFor }) => {
    await ev("openSettings();true");
    assert.equal(await ev("document.querySelector('#s-updates')"), null, "browser bridge has no update controls");
    await page("Page.addScriptToEvaluateOnNewDocument", { source: `
      window.__updateState={supported:false,version:'1.0.0',automatic:true,status:'idle',readyVersion:null,dismissed:false};
      window.__updateCalls=[];window.__updateUnsub=0;let bridge;
      Object.defineProperty(window,'cc',{configurable:true,get(){return bridge},set(value){bridge=Object.assign(value,{
        updateStatus:async()=>window.__updateState,
        onUpdateStatus(fn){window.__updateEmit=(s)=>{window.__updateState=s;fn(s)};return ()=>{window.__updateUnsub++}},
        checkForUpdates:async()=>{window.__updateCalls.push('check');return window.__updateState},
        setAutomaticUpdates:async(value)=>{window.__updateCalls.push(value);return {...window.__updateState,automatic:value}},
        updateNow:async()=>({ok:false,message:window.__busyText||'Your work is still running. The update will wait.'}),
        updateLater:async()=>{window.__updateCalls.push('later');return {...window.__updateState,dismissed:true}}
      })}});` });
    await reload();
    await ev("openSettings();true");
    assert.equal(await ev("document.querySelector('#s-updates')"), null, "explicit unsupported status stays hidden");
    await ev("window.__updateEmit({...window.__updateState,supported:true});true");
    await waitFor("Boolean(document.querySelector('#s-updates'))", "FOUND supported Settings section");
    assert.match(await ev("document.querySelector('#s-updates').textContent"), /Command Center 1.0.0/);
    await click(ev, "#s-updates .btn");
    await waitFor("window.__updateCalls.includes('check')", "manual check called bridge");
    await ev("document.querySelector('[data-settings-section=updates]').click();document.querySelector('#s-updates [role=switch]').focus();true");
    await click(ev, '#s-updates [role=switch]');
    await waitFor("document.querySelector('#s-updates [role=switch]').getAttribute('aria-checked')==='false'", "switch waits for saved value");
    assert.equal(await ev("window.__updateCalls.includes(false)"), true);
    assert.equal(await ev("document.activeElement?.dataset.focusKey"), "update-setAutomaticUpdates", "pending completion retains focus");
    await ev("renderSettings();true");
    assert.equal(await ev("document.activeElement?.dataset.focusKey"), "update-setAutomaticUpdates", "parent rerender retains focus");
    await ev("window.__updateEmit({...window.__updateState,automatic:false,status:'checking'});true");
    assert.equal(await ev("document.activeElement?.dataset.focusKey"), "update-setAutomaticUpdates", "status push retains focus");
    await ev("document.querySelector('[data-settings-section]').focus();window.__updateEmit({...window.__updateState,status:'idle'});true");
    assert.equal(await ev("document.activeElement?.dataset.focusKey?.startsWith('settings-nav-')"), true, "push leaves intentionally moved focus alone");
    await click(ev, '#s-updates [role=switch]');
    await waitFor("document.querySelector('#s-updates [role=switch]').getAttribute('aria-checked')==='true'", "switch on");
    assert.equal(await ev("window.__updateCalls.includes(true)"), true);
    await ev("window.__updateEmit({...window.__updateState,readyVersion:'1.1.0',status:'ready'});true");
    assert.equal(await ev("document.querySelector('.update-notice span').textContent"), "Command Center 1.1.0 is ready.");
    assert.deepEqual(await ev(`(()=>{const n=document.querySelector('.update-notice'),s=getComputedStyle(n);return [s.position,s.top,s.right,s.zIndex]})()`), ["fixed", "64px", "24px", "25"]);
    assert.deepEqual(await ev(`(()=>{const nodes=[...document.querySelectorAll('#s-updates .update-row .d small')];return nodes.map(n=>{const s=getComputedStyle(n);return [s.whiteSpace,s.overflow,s.textOverflow]})})()`), [["normal", "visible", "clip"], ["normal", "visible", "clip"]]);
    assert.equal(await ev("[...document.querySelectorAll('#s-updates .settings-help')].some(n=>n.textContent==='Choose Update now to restart Command Center.')"), true);
    await click(ev, ".update-notice button");
    await waitFor("document.querySelector('.update-notice').textContent.includes('Your work is still running. The update will wait.')", "busy server message");
    assert.equal(await ev("document.querySelector('.update-notice').textContent.includes('Close anyway')"), false);
    assert.match(await ev("document.querySelector('.update-notice p').textContent"), /^Last request:/);
    await ev("window.__updateEmit({...window.__updateState,status:'checking'});true");
    assert.equal(await ev("document.querySelector('.update-notice p')"), null, "changed state clears last refusal");
    await click(ev, ".update-notice button:last-of-type");
    await waitFor("document.querySelector('.update-notice').hidden", "Later dismisses notice");
    assert.equal(await ev("getComputedStyle(document.querySelector('.update-notice')).display"), "none");
    await ev("renderSettings();true");
    assert.match(await ev("document.querySelector('#s-updates').textContent"), /Command Center 1.1.0 is ready.*Update now/s);
    assert.equal(await ev("document.querySelector('.update-notice').hidden"), true);
    const hostile = '<img src=x onerror="window.__injected=true">';
    await ev(`window.__updateEmit({...window.__updateState,version:${J(hostile)},readyVersion:${J(hostile)},dismissed:false});true`);
    assert.equal(await ev("document.querySelector('.update-notice span').textContent"), `Command Center ${hostile} is ready.`);
    assert.equal(await ev("document.querySelectorAll('#s-updates img,.update-notice img').length"), 0);
    await ev(`window.__busyText=${J(hostile)};true`);
    await click(ev, ".update-notice button");
    await waitFor(`document.querySelector('.update-notice p')?.textContent===${J('Last request: ' + hostile)}`, "plain server error");
    assert.equal(await ev("Boolean(window.__injected)"), false);
    await ev("window.__updateEmit({...window.__updateState,status:'stopped',readyVersion:null});true");
    assert.equal(await ev("document.querySelector('.update-notice').hidden"), true);
    assert.match(await ev("document.querySelector('#s-updates').textContent"), /Updates are stopped.*open Command Center again/);
    assert.equal(await ev("[...document.querySelectorAll('#s-updates button')].some(b=>b.textContent==='Update now')"), false);
    await ev("window.dispatchEvent(new Event('pagehide'));true");
    assert.equal(await ev("window.__updateUnsub"), 1);
    assert.equal(await ev("document.querySelector('.update-notice')"), null);
  });
});
