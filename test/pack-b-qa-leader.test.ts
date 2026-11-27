import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {importWithTempDataRoot} from "./temp-root.ts";
const {modules:{fixedServer}}=await importWithTempDataRoot(()=>import("./fixed-crew-execution-helpers.ts"));
const {createWorkRulesStore}=await import("../server/work-rules/store.ts");
test("QA Leader turn and proposal read keep active task standing rules",async()=>{
 const f=await fixedServer();
 try{
 const store=createWorkRulesStore(f.server.data); const first=store.requireSnapshot("fixed");
 store.add(first.revision,{title:"Snapshot",text:"SNAPSHOT_STANDING_TEXT",enabled:true,positions:["leader"]});
 await f.planning();
 const snapshot=store.requireSnapshot("fixed"), rule=snapshot.rules.at(-1); const {id,...input}=rule;
 store.edit(snapshot.revision,id,{...input,text:"NEW_OWNER_EDIT_TEXT"});
 const read=await f.tool("propose_work_rule_change",{change:null}); assert.equal(read.ok,true,read.text);
 assert.match(read.text,/SNAPSHOT_STANDING_TEXT/); assert.doesNotMatch(read.text,/NEW_OWNER_EDIT_TEXT/,"rule read in a real Leader turn must not leak live standing rules");
 const adding=f.tool("propose_work_rule_change",{change:{action:"add",scope:"global",revision:store.requireSnapshot("fixed").revision,rule:{...input,title:"Proposed",text:"NEW_PROPOSED_TEXT"}}});
 const card=await f.c.wait(()=>f.c.tab("fixed").pendingApprovals?.find(a=>a.tool==='work-rule-change'),"proposal card");
 await f.c.request({type:"answerApproval",tabId:"fixed",approvalId:card.approvalId,allow:true});
 assert.equal((await adding).ok,true);
 const again=await f.tool("propose_work_rule_change",{change:null});
 assert.match(again.text,/SNAPSHOT_STANDING_TEXT/); assert.doesNotMatch(again.text,/NEW_OWNER_EDIT_TEXT|NEW_PROPOSED_TEXT/);
 const start=readFileSync(join(f.server.temp,"fake-leader.log"),"utf8").length;
 await f.c.chat("fixed","Continue the active task");
 const delivered=readFileSync(join(f.server.temp,"fake-leader.log"),"utf8").slice(start);
 assert.match(delivered,/SNAPSHOT_STANDING_TEXT/);assert.doesNotMatch(delivered,/NEW_OWNER_EDIT_TEXT|NEW_PROPOSED_TEXT/);
 }finally{await f.close();}
});
