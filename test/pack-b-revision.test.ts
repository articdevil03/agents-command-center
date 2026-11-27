import "./pack-b-isolation.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, state, fixedTaskMessages, approvalMessages } from "./pack-a-fix8-fixture.ts";
import { shippingOffer } from "../server/fixed-crew/task-shipping.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { createTaskStore } from "../server/fixed-crew/task-store.ts";
import { commitSubject } from "../server/main/commit-subject.ts";
import { executeFixedGit } from "../server/main/fixed-task-actions.ts";
import { verifyFixedEvidence } from "../server/main/fixed-task-tools.ts";
import { taskTitle } from "../server/fixed-crew/task-title.ts";
import { workRulesPrompt } from "../server/work-rules/prompt-context.ts";
import { listTaskArchives } from "../server/fixed-crew/task-archive-files.ts";
import { createWorkRulesStore } from "../server/work-rules/store.ts";
import { setEnv } from "./temp-root.ts";
import { setGitProcessBoundaryForTests } from "../server/fixed-crew/git-process.ts";
import { applyPolicyChange } from "../server/fixed-crew/task-policy-events.ts";
import { revisePlan } from "../server/fixed-crew/task-plan.ts";
import { selectInitialShipping } from "../server/fixed-crew/task-shipping.ts";
const restore = setEnv({ CC_TEST_FAKE_CLI: "1" });
setGitProcessBoundaryForTests({ spawn, watch: () => ({ sweep: async () => 0, failed: 0 }) as any });
after(() => { setGitProcessBoundaryForTests(); restore(); });
const handler = (type: string) => new Map(fixedTaskMessages()).get(type)!;
test("S1 historical approvals stay recorded when a policy revision clears consent", async t => {
 const f=await setup(t);f.approve();const historical=f.get();delete historical.scopeWasApproved;
 const next=applyPolicyChange(historical,{type:"policyChange",policy:{...historical.policySnapshot,revision:historical.policySnapshot.revision+1},confirmations:{}},f.actors.owner);
 assert.equal(next.ownerScopeApproval,null);
 assert.equal(next.scopeWasApproved,true,"a historical task must not regain first-approval shipping controls after its policy changes");
});
function git(folder: string, ...args: string[]) {
 const r = spawnSync("git", ["-C", folder, ...args], { encoding: "utf8", windowsHide: true });
 assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
}
test("S1 revised first approval binds selected push once; post-approval revisions keep saved shipping", async t => {
 const f = await setup(t, { shipping: [] });
 state.fixedLeaderSettings.delete(f.tab.id); // Owner notification stays idle in this storage-focused test.
 git(f.project,"init","-b","main"); git(f.project,"config","user.name","Test"); git(f.project,"config","user.email","test@example.com");
 git(f.project,"add","a.txt"); git(f.project,"commit","-m","Initial");
 const remote=join(f.root,"remote.git"); mkdirSync(remote); git(remote,"init","--bare"); git(f.project,"remote","add","origin",remote);git(f.project,"push","-u","origin","main");
 f.apply({type:"plan",plan:{...f.get().plan,scope:"Proposed plan revision 2 preserves the original request verbatim: Add a footer."}},f.actors.planner);
 const offer=await shippingOffer(f.tab.id,f.project);
 await assert.doesNotReject(async()=>handler("approveFixedPlan")(f.ws,{type:"approveFixedPlan",...f.expected(),shipping:["commit","push"],offerDigest:offer.digest}),"v2 first approval must accept the owner's push selection");
 assert.deepEqual(f.get().plan.shipping,["commit","push"]); assert.equal(f.get().ownerScopeApproval.planVersion,2);
 assert.equal(f.get().ownerScopeApproval.digest,f.get().planDigest);
 for(const [slot,assignment]of Object.entries(f.seats))f.tab.fixedCrew.preferences[slot].assignment=assignment;
 writeFileSync(join(f.project,"a.txt"),"Approved revision work");f.run("build");f.run("check",{checkName:"unit"});f.run("review");
 for(const kind of ["commit","push"] as const){
  const result=await executeFixedGit(f.actor,f.get(),{kind,route:"normal",change:"none"},(_folder,args)=>execFileSync("git",args,{cwd:f.project,encoding:"utf8",windowsHide:true,stdio:["ignore","pipe","pipe"]}));
  verifyFixedEvidence(f.actor,f.expected(),result.runId,null);
 }
 assert.equal(git(remote,"rev-parse","main"),git(f.project,"rev-parse","HEAD"),"one v2 approval ships the owner push selection to the approved remote");
 f.apply({type:"plan",plan:{...f.get().plan,scope:"Third plan"}},f.actors.planner);
 assert.deepEqual(f.get().plan.shipping,["commit","push"],"post-approval revision retains shipping");
 await assert.rejects(async()=>handler("approveFixedPlan")(f.ws,{type:"approveFixedPlan",...f.expected(),shipping:[],offerDigest:offer.digest}),/untouched first plan/);
 f.approve(); assert.deepEqual(f.get().plan.shipping,["commit","push"]);
});
test("S2 task creation stores the first plan scope across v2 and v3; archive and commit use it", async t => {
 const f=await setup(t), policy=structuredClone(f.get().policySnapshot); for(const gate of Object.keys(policy.gates))policy.gates[gate]=false;
 const request='Add a footer with the current year. Keep history.';
 const store=createTaskStore(f.root,()=>f.project), planner=store.actor("planner","new-planner");
 let task=store.create("request-tab",{...f.plan,scope:request,shipping:[]},f.seats,planner,policy);
 for(const version of [2,3]){
  store.apply({tabId:task.tabId,taskId:task.id,planVersion:task.planVersion,recordRevision:task.recordRevision,requestId:"revise-"+version},{type:"plan",plan:{...task.plan,scope:'Proposed plan revision '+version+' preserves the original request verbatim: "Unrelated plan phrasing."'}},planner);
  task=store.get(task.tabId)!;
  assert.equal(task.firstScope,request,"stored first plan scope survives plan revision");
  assert.equal(commitSubject(task.plan.scope,"commit",task.firstScope),"Add a footer with the current year.","subject uses the first plan scope");
 }
 task.coordinatorSessions=[];
 // Finish a separately stored, non-Planner record with all gates explicitly OFF.
 const { writeFileSync }=await import("node:fs"); writeFileSync(join(f.root,"tasks",task.tabId+".json"),JSON.stringify(task));
 const reloaded=createTaskStore(f.root,()=>f.project);
 reloaded.finish({tabId:task.tabId,taskId:task.id,planVersion:task.planVersion,recordRevision:task.recordRevision},"Finished",reloaded.actor("leader"),{version:1,activeExecutionId:null,executions:[]});
 assert.equal(listTaskArchives(f.root,task.tabId,"task").items[0].scope,"Add a footer with the current year.","Finished title uses the first plan scope");
 assert.equal(commitSubject('Fallback scope. More text.',"commit"),"Fallback scope.");
 for(const lead of ['Proposed plan revision 2 preserves the original request verbatim:', 'Plan revision 3 keeps the owner request verbatim:'])
  assert.equal(taskTitle(lead+' "Add a footer." Extra prose.'),"Add a footer.","historical revision lead-in is stripped");
});
test("S3 task payload and Leader rule notice use snapshot; Allowed means saved for new tasks", async t => {
 const f=await setup(t), before=f.get().rulesSnapshot, rules=createWorkRulesStore(f.root);
 rules.setEnabled(1,"default-risk",false);
 await handler("getFixedTask")(f.ws,{type:"getFixedTask",tabId:f.tab.id,requestId:"snapshot-read"});
 const payload=f.replies.findLast(r=>r.requestId==="snapshot-read");
 assert.equal(payload.rulesFollowed,undefined,"no second copy of the rules rides on the payload");
 assert.deepEqual(payload.task.rulesSnapshot.rules.filter((r:any)=>r.enabled),before.rules.filter(r=>r.enabled),"the task in the payload carries the snapshot texts the page reads");
 assert.equal(payload.task.rulesSnapshot.revision,before.revision,"payload task carries the snapshot revision");
 const sentence='This task follows the rules it started with (revision '+before.revision+'). Rule changes allowed now are saved and apply to NEW tasks, not to this one. Never apply a newly allowed rule to this task, and never write it into the plan or the briefs, unless the owner asks for exactly that in the chat. Never say the owner approved something they did not. You may tell the owner the rule applies to new tasks and that they can ask for it to be applied to this task.';
 for(const must of ['Never apply a newly allowed rule to this task','unless the owner asks for exactly that in the chat','Never say the owner approved something they did not'])assert.ok(sentence.includes(must)&&workRulesPrompt(before,'leader',true).includes(must),'running-task notice says: '+must);
 assert.equal(workRulesPrompt(before,'leader',true).includes('write it into the plan and briefs'),false,'the old invitation to bind the task is gone');
 assert.equal(workRulesPrompt(before,'leader',false).includes('Never apply a newly allowed rule'),false,'no task running: the do-not-apply sentence is absent');
 assert.ok(workRulesPrompt(before,"leader",true).includes(sentence),"Leader prompt explains immutable task rules");
 const next=workRulesPrompt(before,"leader",false);
 assert.equal(next.includes("not to this one"),false,"no task running: no 'not to this one' sentence");
 assert.ok(next.includes("applies to the next task"),"no task running: a change applies to the next task");
 const read=await f.tool("propose_work_rule_change"); assert.equal(read.notice,sentence);
 const call=f.tool("propose_work_rule_change",{change:{action:"enabled",scope:"global",revision:2,ruleId:"default-risk",enabled:true}});
 await new Promise(r=>setImmediate(r)); const card=[...state.pendingApprovals.values()][0];assert.ok(card);
 approvalMessages().find(([name])=>name==="answerApproval")![1](f.ws,{requestId:"allow-rule",tabId:f.tab.id,approvalId:card.approvalId,allow:true});
 assert.equal((await call).notice,"saved; applies to new tasks");
 assert.deepEqual(f.get().rulesSnapshot,before,"the task's Rules this task follows list stays the starting snapshot after the rule is allowed");
});
test("S5 real approval handler refuses a plan while its replacement is reserved or running, never after the run ended", async t=>{
 const f=await setup(t), before=f.get();
 const run:any={id:"replacement-planner",tabId:f.tab.id,taskId:before.id,planVersion:before.planVersion,role:"planner",selectedSlot:"planner",selectionReason:"Plan revision",assignment:f.seats.planner,kind:"planning",status:"reserved",processEnded:false,consumed:false,logPath:null};
 for(const status of ["reserved","running"]){
  run.status=status;run.processEnded=false;
  saveJournal(f.root,f.tab.id,{version:1,activeExecutionId:run.id,executions:[run]});
  assert.throws(()=>handler("approveFixedPlan")(f.ws,{type:"approveFixedPlan",...f.expected()}),/newer plan is being written/,"server refuses superseded approval during "+status);
  assert.equal(f.store.summary(f.tab.id).planningPending,true,"summary blocks old card during "+status);
  assert.deepEqual(f.get(),before,"refused approval writes nothing");
 }
 // A run that ended with its report refused or never accepted (done, not consumed), failed or interrupted never locks the owner out.
 for(const status of ["done","failed","interrupted"]){
  run.status=status;run.processEnded=true;saveJournal(f.root,f.tab.id,{version:1,activeExecutionId:null,executions:[run]});
  assert.equal(f.store.summary(f.tab.id).planningPending,false,"no block after a "+status+" planning run");
 }
 run.status="done";saveJournal(f.root,f.tab.id,{version:1,activeExecutionId:null,executions:[run]});
 f.approve(); assert.ok(f.get().ownerScopeApproval);
});
test("S1 an approved legacy task (no scopeWasApproved) that gets a plan revision is never offered the first-approval shipping choice again",async t=>{
 const f=await setup(t);f.approve();const legacy=f.get();delete legacy.scopeWasApproved;
 const next=revisePlan(legacy,{...legacy.plan,scope:"Revised after the owner approved"});
 assert.equal(next.planVersion,legacy.planVersion+1,"the revision is a real new plan");
 assert.equal(next.ownerScopeApproval,null,"the revision asks for approval again");
 assert.equal(next.scopeWasApproved,true,"the revision records that the scope was approved before");
 const offer:any={tabId:next.tabId,digest:"d".repeat(64),commit:true,push:false};
 assert.throws(()=>selectInitialShipping(next,["commit"],offer.digest,offer),/untouched first plan/,"the shipping choice stays closed");
});
