import test from "node:test";
import assert from "node:assert/strict";
import { editorTestMs, J, withPage, skipped } from "./pack18-editor-harness.ts";

test("gate page guards selection, disabled switches, confirmation identity and reply identity; state clears refusals", { timeout: editorTestMs(90000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered, fixed, secondFixed }) => {
    await ev(`(()=>{
      window.fx={tabs:${J(discovered.projects[0].tabs)},sent:[],dialogs:[],n:0,current:${J(fixed.id)}};
      const box=document.createElement('div');box.id='fixGateBox';document.body.append(box);
      fx.page={state:{selectedTabId:fx.current},currentTab:()=>fx.tabs.find(t=>t.id===fx.current),connected:()=>true,
        esc:s=>String(s),tabLabel:id=>id,$:()=>box,newRequestId:()=> 'fx-'+ ++fx.n,
        send:m=>{fx.sent.push(m);return true},confirmAction:(o,done)=>fx.dialogs.push({o,done}),renderSettings:()=>{box.innerHTML=fx.settings.section(fx.page.currentTab())}};
      fx.settings=CC_GATES.createSettings(fx.page);fx.page.renderSettings();return true;
    })()`);
    const select = '[data-gate-tab="ordinary-review"]';
    await ev(`(()=>{const b=document.querySelector('#fixGateBox ${select}');b.disabled=true;b.dispatchEvent(new MouseEvent('click',{bubbles:true}));return true})()`);
    assert.equal(await ev('fx.dialogs.length'), 0, "disabled switch opens no confirmation");
    await ev(`fx.page.state.selectedTabId=${J(secondFixed!.id)};fx.page.renderSettings();document.querySelector('#fixGateBox ${select}').disabled=false;document.querySelector('#fixGateBox ${select}').click();true`);
    assert.equal(await ev('fx.dialogs.length'), 0, "unselected tab opens no confirmation");
    await ev(`fx.page.state.selectedTabId=fx.current;fx.page.renderSettings();document.querySelector('#fixGateBox ${select}').click();true`);
    assert.equal(await ev('fx.dialogs.length'), 1, "control: selected unlocked switch opens confirmation");
    await ev(`fx.current=${J(secondFixed!.id)};fx.page.state.selectedTabId=fx.current;fx.dialogs[0].done();true`);
    assert.equal(await ev('fx.sent.length'), 0, "tab identity at submit is checked");
    await ev(`fx.page.renderSettings();document.querySelector('#fixGateBox ${select}').click();fx.dialogs.at(-1).done();true`);
    assert.equal(await ev('fx.sent.length'), 1, "control: valid confirmation sent");
    const sent = await ev('fx.sent[0]');
    assert.equal(await ev(`fx.settings.onMessage({type:'workflowGates',requestId:${J(sent.requestId)},tabId:${J(fixed.id)}})`), false, "foreign reply cannot consume pending request");
    assert.equal(await ev(`fx.settings.onMessage({type:'error',action:'setTabGateOverride',requestId:${J(sent.requestId)},tabId:${J(secondFixed!.id)},message:'Stale gate settings revision'})`), true, "request stayed pending");
    await ev('fx.page.renderSettings();true');
    assert.match(await ev("document.querySelector('#fixGateBox').textContent"), /Not changed: Stale gate settings revision/);
    await ev('fx.settings.onMessage({type:"state"});fx.page.renderSettings();true');
    assert.doesNotMatch(await ev("document.querySelector('#fixGateBox').textContent"), /Not changed:/);
    await ev("document.querySelector('#fixGateBox').remove();true");
  }, { fixture: "fixed2" });
});

test("recovery and Continue real page controllers refuse unselected tabs and nonwaiting delivery", { timeout: editorTestMs(90000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered, fixed, secondFixed }) => {
    await ev(`(()=>{
      const tab=${J(discovered.projects[0].tabs.find((tab: any) => tab.id === fixed.id))};
      tab.fixedTask=null;tab.derived.leaderTurnActive=false;
      tab.recoveryRuns=[{runId:'guard-run',taskId:null,planVersion:0,role:'planner',status:'interrupted',stuck:true,processEnded:false}];
      tab.leaderContinuations=[{runId:'guard-continue',tabId:tab.id,taskId:null,planVersion:0,role:'planner',status:'done',delivery:'waiting',leaderInstanceId:'instance'}];
      window.fx={tab,sent:[],n:0};fx.page={state:{selectedTabId:${J(secondFixed!.id)}},connected:()=>true,findTab:()=>tab,newRequestId:()=> 'fx-'+ ++fx.n,send:m=>{fx.sent.push(m);return true}};
      fx.recovery=CC_FIXED_CREW.createProcessRecovery(fx.page);fx.continue=CC_FIXED_CREW.createTaskContinuation(fx.page);
      fx.kit={node:(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;el.textContent=text??'';return el},card:()=>document.createElement('div'),labelOf:s=>s,
        button:(text,cls,data)=>{const el=document.createElement('button');el.textContent=text;el.className=cls;Object.assign(el.dataset,data);return el}};
      return true;
    })()`);
    assert.equal(await ev("fx.recovery.render(fx.tab,fx.kit).querySelector('[data-fct-recover=\"recheck\"]').disabled"), true, "unselected recovery is disabled");
    await ev("fx.recovery.act(fx.tab,'recheck','guard-run',null,()=>{});true");
    assert.equal(await ev('fx.sent.length'), 0, "unselected recovery cannot send");
    assert.equal(await ev("fx.continue.render(fx.tab,fx.kit).querySelector('button').disabled"), true, "unselected Continue is disabled");
    assert.equal(await ev("fx.continue.press(fx.tab,'guard-continue')"), false);
    await ev('fx.page.state.selectedTabId=fx.tab.id;true');
    for (const delivery of ["delivered", "in-flight", "no-leader"]) {
      await ev(`fx.tab.leaderContinuations[0].delivery=${J(delivery)};true`);
      assert.equal(await ev("fx.continue.render(fx.tab,fx.kit).querySelector('button').disabled"), true, delivery);
      assert.equal(await ev("fx.continue.press(fx.tab,'guard-continue')"), false, delivery);
    }
    await ev("fx.tab.leaderContinuations[0].delivery='waiting';true");
    assert.equal(await ev("fx.continue.press(fx.tab,'guard-continue')"), true, "control: selected and waiting sends");
    assert.equal(await ev('fx.sent.length'), 1);
    await ev("fx.tab.offGates=['interrupted-work-hold'];fx.tab.recoveryRuns[0].ownerReleased=true;true");
    assert.equal(await ev("Boolean(fx.recovery.render(fx.tab,fx.kit).querySelector('[data-fct-recover=\"release\"]'))"), false, "a current release is already authorized");
    await ev("fx.tab.recoveryRuns[0].ownerReleased=false;fx.page.confirmAction=(options,done)=>{fx.releaseConfirmation=options;done(options.phrase)};true");
    assert.equal(await ev("fx.recovery.render(fx.tab,fx.kit).querySelector('[data-fct-recover=\"release\"]').disabled"), false, "an invalidated release is offered again under the current OFF policy");
    await ev("fx.recovery.act(fx.tab,'release','guard-run',null,()=>{});true");
    const release = await ev('fx.sent[1]');
    assert.equal(release.type, "releaseUnknownTaskExecution"); assert.equal(release.runId, "guard-run");
    assert.equal(release.confirm, "release may leave a process running and editing files");
  }, { fixture: "fixed2" });
});

test("empty key shows launch-link instruction and no socket; valid hash connects", { timeout: editorTestMs(90000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, waitFor }) => {
    await ev("window.__socket.close();clearTimeout(reconnectTimer);forgetAppKey();delete window.cc.appKey;sessionStorage.removeItem('cc-app-key');location.hash='';window.__socketCount=0;const OriginalSocket=WebSocket;window.WebSocket=class extends OriginalSocket{constructor(...args){super(...args);window.__socketCount++}};connect();true");
    await ev("new Promise(resolve=>setTimeout(resolve,30))");
    assert.equal(await ev("document.querySelector('#conn').dataset.conn"), "key-refused", "missing-key instruction");
    assert.match(await ev("document.querySelector('#conn').textContent"), /Reopen the current local launch link/);
    assert.equal(await ev('window.__socketCount'), 0);
    assert.equal(await ev("Boolean(document.querySelector('#conn .spin'))"), false);
    assert.equal(await ev('reconnectTimer'), 0);
    await ev("location.hash='key=abc123';true");
    await waitFor("document.querySelector('#conn').hidden", "valid hash connects");
    assert.equal(await ev('window.__socketCount'), 1);
    assert.equal(await ev('location.hash'), '');
  }, { fixture: "fixed" });
});
