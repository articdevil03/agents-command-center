import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, press, deliver, deliverState, sentOf, taskFixture, J } from "./pack18-editor-harness.ts";
import { serveTask, openList, listReply, detailReply, read as requestRead, count } from "./fixed-crew-task-archives-helpers.ts";
import { archiveFixture } from "./pack18-editor-task-fixture.ts";
const offer={tabId:"example-development",repository:true,branch:"main",commit:true,push:true,defaults:["commit"],digest:"a".repeat(64),destination:{displayUrl:"../remote.git",remote:"origin",localBranch:"main",destinationBranch:"main"}};

test("S1/S5 revised first plan keeps owner push choice and blocks the superseded card",async()=>{
 await withPage(async({ev,waitFor,discovered,work,fixed})=>{
  const serve=async(task:any,planningPending=false)=>{
   const from=await ev("__sent.length");
   await deliverState(ev,discovered,'state.projects[0].tabs[0].fixedTask='+J({taskId:task.id,planVersion:task.planVersion,detailRevision:task.recordRevision,stage:task.stage,planningPending}));
   await waitFor('__sent.slice('+from+').some(m=>m.type==="getFixedTask")',"FOUND new task request");
   const req=await ev('__sent.slice('+from+').find(m=>m.type==="getFixedTask")');
   await deliver(ev,{type:"fixedTask",requestId:req.requestId,tabId:fixed.id,task,shippingOffer:offer});
  };
  const task=taskFixture(work,fixed.id,"planned");await serve(task);
  await click(ev,'[data-fct-shipping][value=push]');
  task.recordRevision++;await serve(task,true);
  assert.equal(await ev('document.querySelector("[data-fct-approve=plan]").disabled'),true,"old plan cannot be approved while replacement is queued");
  assert.match(await ev('document.querySelector("[data-fct-card=plan]").textContent'),/A newer plan is being written/);
  const from=await ev('__sent.length');await click(ev,'[data-fct-approve=plan]');assert.equal((await ev('__sent.slice('+from+').filter(m=>m.type==="approveFixedPlan")')).length,0);
  task.planVersion=2;task.recordRevision++;await serve(task);
  assert.deepEqual(await ev('[...document.querySelectorAll("[data-fct-shipping]")].map(e=>[e.value,e.checked])'),[["local",false],["commit",false],["push",true]],"v2 card retains the owner push pick and all choices");
  await click(ev,'[data-fct-approve=plan]');const sent=(await sentOf(ev,"approveFixedPlan")).at(-1);assert.deepEqual(sent.shipping,["commit","push"]);assert.equal(sent.planVersion,2);
 });
});
test("S3/S6 current and finished tasks show snapshot rules; body follows final and pushed stages",async()=>{
 await withPage(async({ev,page,waitFor,discovered,work,fixed})=>{
  const checkRulesFit=async()=>{
   await page("Emulation.setDeviceMetricsOverride",{width:700,height:800,deviceScaleFactor:1,mobile:false});
   for(const theme of ["light","dark"]){
    await ev("setTheme("+J(theme)+");true");
    assert.equal(await ev('document.documentElement.scrollWidth<=innerWidth && document.querySelector("[data-fct-rules]").scrollWidth<=document.querySelector("[data-fct-rules]").clientWidth'),true,"snapshot rules fit 700x800 in "+theme);
   }
  };
  const task=taskFixture(work,fixed.id,"roughApproved");
  task.rulesSnapshot={revision:4,rules:[{id:"saved",title:"Saved rule",text:"Keep this task on its original rules",enabled:true,positions:["leader"]}]};
  for(const [kind,title] of [["final","Final review done"],["push","Pushed"]]){
   task.recordRevision++;task.stage=kind==="push"?"shipping":"final";
   task.executions.push({...task.executions[0],id:kind,kind,role:"leader"});
   await serveTask(ev,waitFor,discovered,task);
   assert.equal(await ev('document.querySelector("[data-fct-card=progress] .h")?.textContent'),title,"body shows current stage");
   assert.equal(await ev('document.querySelectorAll("[data-fct-card=rough-approved]").length'),0,"no stale rough body after rough stage");
  }
  assert.match(await ev('document.querySelector("[data-fct-rules] summary").textContent'),/Rules this task follows: revision 4, 1 rule \(changes apply to new tasks\)/);
  await click(ev,'[data-fct-rules] summary');assert.match(await ev('document.querySelector("[data-fct-rules]").innerText'),/Keep this task on its original rules/);
  await checkRulesFit();
  const req=await openList(ev,waitFor);await deliver(ev,listReply(req,[{id:"finished-001",kind:"task",scope:"Saved task",completedAt:"2026-11-25T00:00:00Z"}],null));
  const start=await count(ev);await click(ev,'[data-fct-arch=row]');const read=await requestRead(ev,waitFor,start,"getFixedTaskArchive");
  const archive=archiveFixture(work,fixed.id,"finished-001");archive.task.rulesSnapshot=task.rulesSnapshot;
  await deliver(ev,detailReply(read,archive));
  assert.match(await ev('document.querySelector("[data-fct-rules] summary").textContent'),/revision 4, 1 rule/);
  await click(ev,'[data-fct-rules] summary');await checkRulesFit();
 });
});
test("S4 real finished-task page groups eight skip attempts and preserves input records",async()=>{
 await withPage(async({ev,waitFor,discovered,work,fixed})=>{
  await serveTask(ev,waitFor,discovered,taskFixture(work,fixed.id,"approved"));
  const req=await openList(ev,waitFor);await deliver(ev,listReply(req,[{id:"finished-001",kind:"task",scope:"Gate off",completedAt:"2026-11-25T00:00:00Z"}],null));
  const start=await count(ev);await click(ev,'[data-fct-arch=row]');const read=await requestRead(ev,waitFor,start,"getFixedTaskArchive");
  const archive=archiveFixture(work,fixed.id,"finished-001");
  archive.task.finishedWithGatesOff=true;archive.task.gateSkips=Array.from({length:8},(_,i)=>({gateId:"ordinary-review",what:i<4?"Run the ordinary review before final.":i<6?"A fresh review of this revision is required.":"A fresh accepted ordinary review is required.",operation:i<4?"final":i<6?"commit":"push",time:"2026-11-25T00:00:00Z"}));
  const before=JSON.stringify(archive.task.gateSkips);await deliver(ev,detailReply(read,archive));
  assert.equal(await ev('document.querySelectorAll("[data-gate-skip=ordinary-review]").length'),1,"eight attempts display as one gate line");
  assert.match(await ev('document.querySelector("[data-gate-skip]").textContent'),/Skipped 8 times: final, commit, push/);
  const reasons=await ev('[...document.querySelectorAll("[data-gate-skip=ordinary-review] .fct-ftext")].map(e=>e.textContent)');
  assert.deepEqual(reasons,["Skipped check: Run the ordinary review before final.","Skipped check: A fresh review of this revision is required.","Skipped check: A fresh accepted ordinary review is required."],"one block lists each distinct saved reason once");
  assert.equal(await ev('document.querySelectorAll("[data-gate-skip]").length'),1,"different saved texts still make one block per gate");
  assert.equal(JSON.stringify(archive.task.gateSkips),before,"stored records remain unchanged");
 });
});
test("S5 a replacement plan being written blocks only the plan card, never the rough card, and never after a failed run",async()=>{
 await withPage(async({ev,waitFor,discovered,work,fixed})=>{
  const serve=async(task:any,planningPending:boolean)=>{
   const from=await ev("__sent.length");
   await deliverState(ev,discovered,'state.projects[0].tabs[0].fixedTask='+J({taskId:task.id,planVersion:task.planVersion,detailRevision:task.recordRevision,stage:task.stage,planningPending}));
   await waitFor('__sent.slice('+from+').some(m=>m.type==="getFixedTask")',"FOUND new task request");
   const req=await ev('__sent.slice('+from+').find(m=>m.type==="getFixedTask")');
   await deliver(ev,{type:"fixedTask",requestId:req.requestId,tabId:fixed.id,task,shippingOffer:offer});
  };
  const planned=taskFixture(work,fixed.id,"planned");
  await serve(planned,true);
  assert.equal(await ev('document.querySelector("[data-fct-approve=plan]").disabled'),true,"a reserved or running replacement blocks the plan card");
  const chip=()=>ev('document.querySelector("#statusBtn .pill")?.textContent');
  assert.equal(await chip(),"A newer plan is being written","the status chip does not ask the owner to approve while a newer plan is pending");
  planned.recordRevision++;await serve(planned,false);
  assert.equal(await ev('document.querySelector("[data-fct-approve=plan]").disabled'),false,"an ended replacement run (refused report) never locks the owner out");
  assert.doesNotMatch(await ev('document.querySelector("[data-fct-card=plan]").textContent'),/A newer plan is being written/);
  assert.equal(await chip(),"Waiting on you: approve this plan","with nothing pending the chip asks for the approval again");
  const rough=taskFixture(work,fixed.id,"inspected");
  await serve(rough,true);
  assert.equal(await ev('document.querySelectorAll("[data-fct-card=plan]").length'),0,"a mid-task revision does not replace the rough card with the plan card");
  assert.equal(await ev('document.querySelector("[data-fct-approve=rough]")?.disabled'),false,"Approve rough stays available during a mid-task revision");
 });
});
test("S6 with the inspection gate off the approval confirmation stays until a later kind of run starts",async()=>{
 await withPage(async({ev,waitFor,discovered,work,fixed})=>{
  const task=taskFixture(work,fixed.id,"roughApproved");
  task.policySnapshot={...task.policySnapshot,gates:{...(task.policySnapshot?.gates??{}),"leader-inspection":false}};
  task.executions=task.executions.filter((run:any)=>run.kind!=="inspect");task.stage="rough";
  await serveTask(ev,waitFor,discovered,task);
  assert.equal(await ev('document.querySelector("[data-fct-card=rough-approved] .h")?.textContent'),"Rough approved","approval confirmation shown right after Approve rough");
  assert.equal(await ev('document.querySelectorAll("[data-fct-card=progress]").length'),0,"no 'Visual check done' card replaces it");
  task.recordRevision++;task.executions.push({...task.executions[0],id:"polish1",kind:"polish",role:"coder"});task.stage="polish";
  await serveTask(ev,waitFor,discovered,task);
  assert.equal(await ev('document.querySelector("[data-fct-card=progress] .h")?.textContent'),"Polish done","after a later run starts the stage follows");
 });
});
test("S7 F-158/F-161 the reopened Finished task shows Original request only when the server extracted one; otherwise the first plan is labelled First plan; old tasks show nothing extra",async()=>{
 await withPage(async({ev,waitFor,discovered,work,fixed})=>{
  await serveTask(ev,waitFor,discovered,taskFixture(work,fixed.id,"approved"));
  const req=await openList(ev,waitFor);await deliver(ev,listReply(req,[{id:"finished-001",kind:"task",scope:"First",completedAt:"2026-11-25T00:00:00Z"},{id:"finished-002",kind:"task",scope:"Second",completedAt:"2026-11-24T00:00:00Z"},{id:"finished-003",kind:"task",scope:"Old",completedAt:"2026-11-23T00:00:00Z"}],null));
  const open=async(row:number,id:string,change:(task:any)=>void,originalRequest?:any)=>{
   const start=await count(ev);await ev('document.querySelectorAll("[data-fct-arch=row]")['+row+'].click();true');const read=await requestRead(ev,waitFor,start,"getFixedTaskArchive");
   const archive:any=archiveFixture(work,fixed.id,id);change(archive.task);if(originalRequest!==undefined)archive.originalRequest=originalRequest;await deliver(ev,detailReply(read,archive));
   return ev('[...document.querySelectorAll("#fixedView .fct-atop [data-fct-row]")].map(e=>[e.dataset.fctRow,e.querySelector("dd").textContent])');
  };
  const back=async(n:number)=>{await ev('document.querySelector("[data-fct-key=arch-back-list]")?.click();true');await waitFor('document.querySelectorAll("[data-fct-arch=row]").length>='+n,"FOUND the list again");};
  const revisionNote='Prepare revision 3 of the unapproved plan, preserving the version-2 requirements.';
  const plannerParagraph='Owner request: "Add a footer line" Add the footer only to index.html. server defaults do not establish the current owner pick.';
  const rows=await open(0,"finished-001",task=>{task.plan.scope=revisionNote;task.firstScope=plannerParagraph;},'Add a footer <b>line</b> and change the page title to My Demo');
  assert.deepEqual(rows.slice(0,2),[["Original request",'Add a footer <b>line</b> and change the page title to My Demo'],["Scope",revisionNote]],"the server's extracted request above the unchanged stored scope, as plain text");
  assert.equal(rows.some((r:any)=>r[0]==="First plan"),false,"no First plan row when an Original request is shown");
  assert.equal(await ev('document.querySelectorAll("#fixedView .fct-atop b").length'),0,"the text is escaped, never markup");
  await back(3);
  const honest=await open(1,"finished-002",task=>{task.plan.scope=revisionNote;task.firstScope=plannerParagraph;},null);
  assert.deepEqual(honest.slice(0,2),[["First plan",plannerParagraph],["Scope",revisionNote]],"no extracted request: the Planner's text is labelled First plan, never Original request");
  assert.equal(honest.some((r:any)=>r[0]==="Original request"),false,"the label never claims the owner typed the Planner's paragraph");
  await back(3);
  const old=await open(2,"finished-003",task=>{delete task.firstScope;delete task.ownerRequest;});
  assert.deepEqual(old.map((r:any)=>r[0]),["Scope","Finished","Reason"],"an old task without a first scope shows no extra row");
 });
});
test("S7 F-162 a discarded plan's list row carries a Discarded mark with the saved reason on hover; a finished row does not",async()=>{
 await withPage(async({ev,waitFor,discovered,work,fixed})=>{
  await serveTask(ev,waitFor,discovered,taskFixture(work,fixed.id,"approved"));
  const req=await openList(ev,waitFor);
  await deliver(ev,listReply(req,[{id:"finished-001",kind:"task",scope:"Dropped plan",completedAt:"2026-11-25T00:00:00Z",discarded:true,discardReason:"Plan discarded by the owner"},{id:"finished-002",kind:"task",scope:"Shipped",completedAt:"2026-11-24T00:00:00Z",discarded:false},{id:"finished-003",kind:"task",scope:"Older archive",completedAt:"2026-11-23T00:00:00Z"}],null));
  const marks=await ev('[...document.querySelectorAll("[data-fct-arch=row]")].map(r=>{const m=r.querySelector("[data-fct-arch-discarded]");return m?[m.textContent,m.title]:null})');
  assert.deepEqual(marks,[["Discarded","Plan discarded by the owner"],null,null],"only the discarded row is marked; an older list entry without the flag still renders");
 });
});
