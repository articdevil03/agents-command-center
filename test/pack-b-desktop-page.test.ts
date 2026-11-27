import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, deliver, deliverState, J, press, delay } from "./pack18-editor-harness.ts";
import { showFirstRun, pickFolderAs, stepOf } from "./pack29-onboarding-page.setup.ts";

for(const [width,height] of [[1440,900],[1280,800],[900,700],[700,800]]) test(`Pack B desktop ${width}x${height}: pages and controls fit, floating Details closes with Escape`,async()=>{
  await withPage(async({ev,page,waitFor,discovered,fixed})=>{
    await page('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await deliverState(ev,discovered);
    const fits=async(selector:string,vertical=false)=>{
      const box=await ev(`(()=>{const e=document.querySelector(${J(selector)});if(!e||!e.checkVisibility())return null;const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,scroll:e.scrollWidth,client:e.clientWidth,page:document.documentElement.scrollWidth,window:innerWidth}})()`);
      assert.ok(box,`FOUND visible ${selector} at ${width}x${height}`);
      assert.ok(box.left>=-1&&box.right<=width+1,`${selector} inside horizontal window: ${JSON.stringify(box)}`);
      assert.ok(box.scroll<=box.client+1&&box.page<=width,`${selector} no horizontal page scroll: ${JSON.stringify(box)}`);
      if(vertical)assert.ok(box.top>=-1&&box.bottom<=height+1,`${selector} inside vertical window: ${JSON.stringify(box)}`);
    };
    await fits('#stage');
    await deliver(ev,{type:'chatHistory',tabId:fixed.id,messages:[],revision:2,savedRevision:2});
    await deliverState(ev,discovered,"state.projects[0].tabs[0].save={eligible:false,state:'nothing-new'};state.projects[0].tabs[0].saveReceipt={local:{status:'saved'},vault:{status:'failed',reason:'The vault copy needs attention'}};");
    await fits('#saveLine',true);
    await ev("setSideOpen(true);true");
    assert.equal(await ev("document.querySelector('#side').hidden"),false,"FOUND Details panel");
    if(width<=900){await ev("document.querySelector('#ci').focus();true");await press(page,'Escape');assert.equal(await ev("document.querySelector('#side').hidden"),true,"Escape outside floating Details closes it");}
    else await ev("setSideOpen(false);true");
    await ev("openSettings(undefined,'workrules');true");
    await waitFor("document.querySelectorAll('#s-workrules [data-wr-row]').length===6","FOUND six Settings rule rows");
    await fits('#setModal',true); await fits('#s-workrules');
    await click(ev,'[data-settings-section="crew"]'); await fits('#s-crew');
    await press(page,'Escape');
    await click(ev,'#addtab'); await fits('#modal',true); await fits('#createTab',true); await fits('#modal [data-close]',true);
    await press(page,'Escape');
    const before=[{title:'Original rule',text:'Original instructions '.repeat(50),enabled:true,positions:['leader']}];
    const after=[{...before[0],text:'Changed instructions '.repeat(50)}];
    const summary=`Work rule change: edit\nScope: Global defaults\nBefore:\n${JSON.stringify(before,null,2)}\n\nAfter:\n${JSON.stringify(after,null,2)}`;
    await deliverState(ev,discovered,`state.projects[0].tabs[0].pendingApprovals=[{approvalId:'desktop-proposal',tool:'work-rule-change',summary:${J(summary)},createdAt:1}];`);
    await fits('#approvalPanel',true); await fits('[data-wr-proposal]',true); await fits('#approvalAllow',true); await fits('#approvalDeny',true);
    await showFirstRun(ev,discovered,{claude:[true,true],codex:[false,null],opencode:[false,null]});
    for(const id of ['welcome','folder','tools','rules','ready']){
      assert.equal(await stepOf(ev),id,`FOUND wizard ${id}`); await fits('#first',true); await fits('.frun-foot',true);
      if(id==='folder'){await pickFolderAs(ev,'C:\\work\\Desktop');await click(ev,'#frunBrowse');}
      if(id!=='ready')await click(ev,'#frunNext');
    }
    await fits('#frunStart',true);
  });
});
