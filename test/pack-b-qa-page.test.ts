import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {taskNextStep} from "../server/fixed-crew/task-gates.ts";
import {withPage,deliverState,deliver,J,click,taskFixture,sentOf} from "./pack18-editor-harness.ts";
test("QA rail shows every position even without a model",async()=>{
 await withPage(async({ev,fixed,discovered})=>{
  await deliverState(ev,discovered,"const tab=state.projects[0].tabs[0];tab.crew=tab.crew.filter(s=>s.slot!=='helper');tab.fixedCrew.preferences.helper={assignment:null,source:'user'};tab.fixedCrew.readiness.helper={ready:false,reason:'No model assigned'};");
  const expected=await ev("serverState.fixedCrewDefinitions.length");
  assert.equal(await ev("document.querySelectorAll('#crew [data-seat-id]').length"),expected,"all real roster positions remain in the rail");
  assert.match(await ev("document.querySelector('#crew [data-seat-id=helper]').textContent"),/Not ready.*No model assigned.*Choose a model/s);
  await deliverState(ev,discovered,"const tab=state.projects[0].tabs[0];tab.crew=[];for(const def of state.fixedCrewDefinitions){tab.fixedCrew.preferences[def.slot]={assignment:null,source:'user'};tab.fixedCrew.readiness[def.slot]={ready:false,reason:'No model assigned'};}");
  assert.equal(await ev("document.querySelectorAll('#crew [data-seat-id]').length"),expected,"every empty roster position is drawn");
  for(const [slot,label] of [['reviewer1','Reviewer · odd rounds'],['reviewer2','Reviewer · even rounds'],['fixer1','Fixer · odd rounds'],['fixer2','Fixer · even rounds']]) {
   assert.ok((await ev("document.querySelector('#crew [data-seat-id="+slot+"]').textContent")).includes(label),"empty "+slot+" has its Settings label");
  }
  await click(ev,'#railBtn');
  assert.equal(await ev("Boolean(document.querySelector('#crew [data-seat-id=helper] .av')?.getClientRects().length)"),true,"missing position stays visible in the collapsed rail");
  await click(ev,'#crew [data-seat-id=helper] button');
  assert.equal(await ev("document.querySelector('#setModal').hidden"),false,"missing position opens Settings");
 });
});
test("QA empty stop is shown once before and after replay of history",async()=>{
 await withPage(async({ev,fixed,discovered})=>{
  await deliverState(ev,discovered);
  const messages=[{role:'user',text:'Question',revision:1}];
  await deliver(ev,{type:'chatHistory',tabId:fixed.id,messages});
  for(let i=0;i<2;i++) await deliver(ev,{type:'chatError',tabId:fixed.id,message:'leader turn stopped'});
  assert.equal(await ev("document.querySelectorAll('#view .page-note').length"),1,"two stop callbacks yield one note");
  messages.push({role:'notice',text:'Stopped before the first reply. Nothing from this reply is in the chat.',revision:2});
  await ev("pageNotes.clear();true");
  await deliver(ev,{type:'chatHistory',tabId:fixed.id,messages});
  await deliver(ev,{type:'chatError',tabId:fixed.id,message:'leader turn stopped'});
  assert.equal(await ev("document.querySelector('#view').textContent.split('Stopped before the first reply.').length-1"),1,"reload of saved notice plus late stop has one note");
 });
});
test("QA visual check done explains Leader inspection then shows Approve rough",async()=>{
 await withPage(async({ev,fixed,discovered,waitFor})=>{
  const task=taskFixture(fixed.folder,fixed.id,'inspected'); task.stage='rough'; task.executions=task.executions.filter(run=>run.kind!=='inspect');
  assert.match(taskNextStep(task),/The Leader still has to inspect the rough/);
  const serve=async()=>{
   await deliverState(ev,discovered, 'state.projects[0].tabs[0].fixedTask='+J({taskId:task.id,planVersion:task.planVersion,detailRevision:task.recordRevision,stage:task.stage})+';');
   await waitFor("__sent.some(m=>m.type==='getFixedTask')","task detail requested");
   const request=(await sentOf(ev,'getFixedTask')).at(-1);
   await deliver(ev,{type:'fixedTask',tabId:fixed.id,requestId:request.requestId,task});
  };
  await serve();
  assert.match(await ev("document.querySelector('#fixedView').textContent"),/The Leader still has to inspect the rough/);
  assert.equal(await ev("!!document.querySelector('[data-fct-approve=rough]')"),false);
  task.stage='inspected';task.recordRevision++; await serve();
  assert.doesNotMatch(await ev("document.querySelector('#fixedView').textContent"),/The Leader still has to inspect/);
  assert.equal(await ev("!!document.querySelector('[data-fct-approve=rough]')"),true);
 });
});

test("QA steered empty stop has exactly one note in every notice and error order",async()=>{
 await withPage(async({ev,fixed,discovered})=>{
  await deliverState(ev,discovered);
  const stop={type:"chatMessage",tabId:fixed.id,role:"notice",text:"Stopped before the first reply. Nothing from this reply is in the chat.",revision:3};
  const steer={type:"chatMessage",tabId:fixed.id,role:"notice",text:"Your steered message was not answered.",revision:4};
  const error={type:"chatError",tabId:fixed.id,message:"leader turn stopped"};
  for(const order of [[stop,steer,error],[steer,stop,error],[error,stop,steer],[error,steer,stop],[stop,error,steer],[steer,error,stop],[stop,error],[error,stop]]){
   await ev("pageNotes.clear();savedStoppedReplies.clear();true");
   await deliver(ev,{type:"chatHistory",tabId:fixed.id,messages:[{role:"user",text:"Question",revision:1},{role:"user",text:"Steered question",revision:2}]});
   for(const message of order)await deliver(ev,message);
   assert.equal(await ev("document.querySelector('#view').textContent.split('Stopped before the first reply.').length-1"),1,"steered stop deduplicates order "+order.map(m=>m===stop?"stop":m===steer?"steer":"error"));
   assert.equal((await ev("document.querySelector('#view').textContent")).includes(steer.text),order.includes(steer),"steer notice remains only when delivered");
  }
  await ev("pageNotes.clear();savedStoppedReplies.clear();true");
  await deliver(ev,{type:"chatHistory",tabId:fixed.id,messages:[{role:"user",text:"Question",revision:1}]});
  await deliver(ev,{type:"chatDelta",tabId:fixed.id,text:"Partial reply"});
  await deliver(ev,{type:"chatMessage",tabId:fixed.id,role:"assistant",text:"Partial reply\n\n(Stopped before it finished.)",revision:2});
  await deliver(ev,error);
  assert.doesNotMatch(await ev("document.querySelector('#view').textContent"),/Stopped before the first reply/,"partial reply has no empty-stop note");
 });
});
