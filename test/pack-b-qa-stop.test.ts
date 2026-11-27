import test from "node:test";
import assert from "node:assert/strict";
import {importWithTempDataRoot} from "./temp-root.ts";
import {join} from "node:path";
const {modules:{loadFixed,connect,tick}}=await importWithTempDataRoot(()=>import("./round2-helpers.ts"));
const {ChatStore}=await import("../server/chat-store.ts");
test("QA stopping before first word saves exactly one notice for reload",async()=>{
 const f=await loadFixed({skipHealth:true,leaderDelayMs:1000}),ws=connect(f);
 try{
 ws.message({type:"chat",tabId:"alpha-dev",text:"Question",requestId:"empty-stop"});await tick(2);
 f.stopLeaderSession("alpha-dev");await f.flush();
 const messages=new ChatStore(join(f.testRoot,"chats")).snapshot("alpha-dev").messages;
 assert.equal(messages.filter(m=>m.role==='notice'&&m.text==='Stopped before the first reply. Nothing from this reply is in the chat.').length,1,"empty stop has one durable notice after reload");
 }finally{f.stopLeaderSession("alpha-dev",true);await f.flush();}
});
