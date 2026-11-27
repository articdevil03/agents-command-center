import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, setValue, deliverState, deliver, sentOf, J, delay } from "./pack18-editor-harness.ts";
import { attach } from "./pack12-page-helpers.ts";

test('Pack B chat: Save follows server eligibility and shows the three-part receipt',async()=>{
  await withPage(async({ev,discovered,fixed})=>{
    await deliver(ev,{type:'chatHistory',tabId:fixed.id,messages:[],revision:2,savedRevision:1});
    for(const eligible of [false,true]) {
      await deliverState(ev,discovered,`state.projects[0].tabs[0].save={eligible:${eligible},state:${J(eligible?'ready':'read-first')},reason:'Read first'};`);
      assert.equal(await ev("document.querySelector('#saveBtn').disabled"),!eligible,"FOUND Save matches server eligibility");
      if(!eligible) assert.match(await ev("document.querySelector('#saveLine').textContent"),/leader must read the saved handover/);
    }
    await deliver(ev,{type:'chatHistory',tabId:fixed.id,messages:[],revision:2,savedRevision:2});
    await deliverState(ev,discovered,"state.projects[0].tabs[0].save={eligible:false,state:'nothing-new'};state.projects[0].tabs[0].saveReceipt={local:{status:'saved'},vault:{status:'failed',reason:'Vault unavailable'}};");
    assert.deepEqual(await ev("[...document.querySelectorAll('#saveLine>span')].map(e=>e.textContent)"),['Saved in this project','Vault copy needs attention: Vault unavailable','Daily note link not added'],"FOUND three separate receipt outcomes");
  });
});

test('Pack B chat: Stop belongs to the replying tab and empty stops have an outcome',async()=>{
  await withPage(async({ev,discovered,fixed,secondFixed})=>{
    await deliverState(ev,discovered);
    assert.equal(await ev("document.querySelector('#stopReplyBtn').hidden"),true,"idle reply has no Stop");
    await deliverState(ev,discovered,"state.projects[0].tabs[0].derived.leaderTurnActive=true;");
    assert.equal(await ev("document.querySelector('#stopReplyBtn').hidden"),false,"running reply has Stop");
    await click(ev,'#stopReplyBtn');
    assert.deepEqual(await sentOf(ev,'stopSeat'),[{type:'stopSeat',tabId:fixed.id,slot:'leader'}],"Stop targets this tab only");
    await deliver(ev,{type:'chatError',tabId:fixed.id,message:'leader turn stopped'});
    assert.match(await ev("document.querySelector('#view').textContent"),/Stopped before the first reply/);
    await click(ev,`#tabs [data-tab-id="${secondFixed!.id}"]`);
    assert.doesNotMatch(await ev("document.querySelector('#view').textContent"),/Stopped before the first reply/,"other tab has no stopped note");
  },{fixture:'fixed2'});
});

test('Pack B chat: attachment names survive send; undecodable images never upload',async()=>{
  await withPage(async({ev,waitFor,discovered,fixed})=>{
    await deliverState(ev,discovered);
    await attach(ev,'Meeting notes.txt','text/plain');
    await waitFor("document.querySelector('#atts .att-file')&&!document.querySelector('#atts small')","FOUND uploaded named attachment");
    assert.match(await ev("document.querySelector('#atts').textContent"),/Meeting notes.txt/);
    await setValue(ev,'#ci','Read this'); await click(ev,'#sendBtn');
    await waitFor("__sent.some(m=>m.type==='chat')","FOUND chat request");
    const [message]=await sentOf(ev,'chat'); assert.deepEqual(message.fileNames,['Meeting notes.txt']);
    await deliver(ev,{...message,type:'chatMessage',role:'user',at:Date.now(),revision:2});
    assert.equal(await ev("document.querySelector('#view .file-chip .fnm').textContent"),'Meeting notes.txt',"sent message uses original name");
    await ev("window.__imagePosts=0;const original=fetch;window.fetch=(url,opts)=>{if(String(url).includes('/api/paste-image')&&opts?.method==='POST'){__imagePosts++;return Promise.resolve(new Response(JSON.stringify({path:'fake.png'}),{status:200}))}return original(url,opts)};addImageAttachment(new File(['broken'],'Broken.png',{type:'image/png'}));true");
    await waitFor("Boolean(document.querySelector('#atts .att.err'))","FOUND refused broken-image chip");
    assert.match(await ev("document.querySelector('#atts .att.err').textContent"),/damaged or is not a picture/);
    assert.equal(await ev('__imagePosts'),0,"browser refused undecodable bytes before upload");
  });
});

test('Pack B review: saved partial stops have no empty note; notes stay beside their message and disappear with it', async () => {
  await withPage(async ({ ev, fixed, discovered }) => {
    await deliverState(ev, discovered);
    await deliver(ev, { type: 'chatHistory', tabId: fixed.id, messages: [{ role: 'user', text: 'First', revision: 1 }] });
    await deliver(ev, { type: 'chatDelta', tabId: fixed.id, text: 'Partial reply' });
    await deliver(ev, { type: 'chatMessage', tabId: fixed.id, role: 'assistant', text: 'Partial reply\n\n(Stopped before it finished.)', revision: 2 });
    await deliver(ev, { type: 'chatError', tabId: fixed.id, message: 'leader turn stopped' });
    assert.doesNotMatch(await ev("document.querySelector('#view').textContent"), /Nothing from this reply is in the chat/, 'saved partial reply has no false empty-stop note');
    await deliver(ev, { type: 'chatMessage', tabId: fixed.id, role: 'user', text: 'Second', revision: 3 });
    await deliver(ev, { type: 'chatError', tabId: fixed.id, message: 'leader turn stopped' });
    assert.match(await ev("document.querySelector('#view').textContent"), /Stopped before the first reply/, 'next empty stop is still explained');
    await deliver(ev, { type: 'chatMessage', tabId: fixed.id, role: 'assistant', text: 'Later reply', revision: 4 });
    assert.equal(await ev("document.querySelectorAll('#view .page-note').length"), 1, 'the page note is rendered once at its saved position');
    assert.equal(await ev("document.querySelector('#view .page-note').previousElementSibling.dataset.messageId"), '3', 'page note stays immediately after its original message');
    assert.equal(await ev("document.querySelector('#view .page-note').nextElementSibling.dataset.messageId"), '4', 'later reply follows the old note');
    await deliver(ev, { type: 'chatHistory', tabId: fixed.id, messages: [{ role: 'user', text: 'First', revision: 1 }] });
    assert.equal(await ev("document.querySelectorAll('#view .page-note').length"), 0, 'a removed revision removes its page note');
    await deliver(ev, { type: 'chatError', tabId: fixed.id, message: 'leader turn stopped' });
    await deliver(ev, { type: 'chatCleared', tabId: fixed.id, messages: [], noUndo: true });
    assert.equal(await ev("document.querySelectorAll('#view .page-note').length"), 0, 'Clear removes page notes');
  });
});

test('Pack B review: a 130-character PDF name uploads intact with a bounded display name', async () => {
  await withPage(async ({ ev, waitFor, discovered }) => {
    await deliverState(ev, discovered);
    const name = 'a'.repeat(126) + '.pdf';
    await attach(ev, name, 'application/pdf');
    await waitFor("attachmentList(currentTab().id)[0]?.status!=='loading'", 'long PDF upload settles');
    assert.equal(await ev("attachmentList(currentTab().id)[0].status"), 'ready', 'long PDF is accepted by the real upload endpoint');
    await setValue(ev, '#ci', 'Read PDF'); await click(ev, '#sendBtn');
    await waitFor("__sent.some(m=>m.type==='chat')", 'chat with PDF sent');
    assert.deepEqual((await sentOf(ev, 'chat'))[0].fileNames, [name.slice(0, 120)], 'display metadata stays bounded');
  });
});

test('Pack B upload removes direction controls before the real PDF request', async () => {
  await withPage(async ({ ev, waitFor, discovered }) => {
    await deliverState(ev, discovered);
    await attach(ev, 'report\u200e.pdf', 'application/pdf');
    await waitFor("attachmentList(currentTab().id)[0]?.status!=='loading'", 'cleaned PDF settles');
    assert.equal(await ev("attachmentList(currentTab().id)[0].status"), 'ready', 'direction controls are removed before uploading');
    assert.equal(await ev("attachmentList(currentTab().id)[0].name"), 'report.pdf');
  });
});

test('Pack B chat: phrase status and UTF-8 extras gate their real buttons',async()=>{
  await withPage(async({ev,discovered})=>{
    await deliverState(ev,discovered,"state.launchSafety={blocked:['removed.coder']};"); await click(ev,'#inboxBtn');
    const field='[data-confirm-unblock="removed.coder"]';
    assert.equal(await ev("document.querySelector('[data-unblock]').disabled"),true,"empty phrase blocks Allow");
    await setValue(ev,field,'wrong');
    assert.equal(await ev("document.querySelector('.phrase-state').textContent"),'Does not match yet');
    assert.equal(await ev("document.querySelector('[data-unblock]').disabled"),true,"wrong phrase blocks Allow");
    const phrase=await ev(`document.querySelector(${J(field)}).dataset.phrase`); assert.ok(phrase,"FOUND confirmation phrase");
    await setValue(ev,field,phrase);
    assert.equal(await ev("document.querySelector('.phrase-state').textContent"),'Matches');
    assert.equal(await ev("document.querySelector('[data-unblock]').disabled"),false,"matching phrase enables Allow");
    await click(ev,'[data-unblock]'); assert.equal((await sentOf(ev,'unblockSeat'))[0].confirm,phrase);
    await ev("closePopovers();openSettings(undefined,'crew');true"); await click(ev,'[data-fc-toggle="leader"]');
    await setValue(ev,'[data-fc-extra="leader"]','\u754c'.repeat(2731));
    assert.match(await ev("document.querySelector('[data-fc-row=leader] .fc-bytes').textContent"),/1 bytes too long \(8,193 of 8,192\)/);
    assert.equal(await ev("document.querySelector('[data-fc-save=leader]').disabled"),true,"UTF-8 byte limit disables Save");
    await ev("const b=document.querySelector('[data-fc-save=leader]');b.disabled=false;b.click();true");
    assert.equal((await sentOf(ev,'setCrewRoleExtra')).length,0,"call-site guard refuses forced over-limit Save");
    await setValue(ev,'[data-fc-extra="leader"]','Within limit');
    assert.equal(await ev("document.querySelector('[data-fc-save=leader]').disabled"),false,"valid draft enables Save");
  });
});

test('Pack B chat: proposals show exact before/after, stale state and Allow/Deny payloads; Plan refusal is visible',async()=>{
  await withPage(async({ev,discovered,fixed,waitFor})=>{
    const before=[{title:'Original',text:'Before words',enabled:true,positions:['leader']}],after=[{...before[0],title:'Revised',text:'After words'}];
    const summary=`Work rule change: edit\nScope: Global defaults\nBefore:\n${JSON.stringify(before,null,2)}\n\nAfter:\n${JSON.stringify(after,null,2)}`;
    for(const allow of [true,false]) {
      const id=allow?'proposal-allow':'proposal-deny';
      await deliverState(ev,discovered,`state.projects[0].tabs[0].pendingApprovals=[{approvalId:${J(id)},tool:'work-rule-change',summary:${J(summary)},createdAt:1}];`);
      await waitFor("Boolean(document.querySelector('[data-wr-proposal]:not([hidden])'))","FOUND proposal card");
      assert.equal(await ev("document.querySelector('[data-side=before] p').textContent"),'Before words');
      assert.equal(await ev("document.querySelector('[data-side=after] p').textContent"),'After words',"proposal preview matches intended change");
      const read=(await sentOf(ev,'getWorkRules')).at(-1); assert.ok(read,"FOUND proposal freshness read");
      await deliver(ev,{type:'workRules',requestId:read.requestId,available:true,revision:2,global:[]});
      assert.match(await ev("document.querySelector('[data-wr-proposal]').textContent"),/rules changed after the Leader asked/);
      await delay(450); await click(ev,allow?'#approvalAllow':'#approvalDeny');
      const answer=(await sentOf(ev,'answerApproval')).at(-1);
      assert.deepEqual([answer.tabId,answer.approvalId,answer.allow],[fixed.id,id,allow],"proposal button posts exact answer");
      await deliver(ev,{type:'actionResult',action:'answerApproval',requestId:answer.requestId});
    }
    await deliverState(ev,discovered,"state.projects[0].tabs[0].permissionMode='plan';state.projects[0].tabs[0].pendingApprovals=[{approvalId:'plan-action',tool:'fixed-action',summary:'Start coder',createdAt:1}];");
    await delay(450); await click(ev,'#approvalAllow');
    const answer=(await sentOf(ev,'answerApproval')).at(-1); assert.equal(answer.approvalId,'plan-action');
    await deliver(ev,{type:'actionResult',action:'answerApproval',requestId:answer.requestId});
    assert.match(await ev("document.querySelector('#view').textContent"),/Plan only is on, so this crew work was not started/,"Plan refusal reason is visible beside chat");
  });
});
