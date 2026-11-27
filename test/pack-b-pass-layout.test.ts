import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, press, deliver, sentOf, taskFixture, J } from "./pack18-editor-harness.ts";
import { serveTask } from "./fixed-crew-task-archives-helpers.ts";

// Alpha-composite ancestors because card backgrounds are translucent.
const measure = String.raw`(()=>{
 const color=s=>{const a=s.match(/[\d.]+/g).map(Number);return [a[0],a[1],a[2],a[3]??1]};
 const over=(a,b)=>{const alpha=a[3]+b[3]*(1-a[3]);return [...a.slice(0,3).map((v,i)=>(v*a[3]+b[i]*b[3]*(1-a[3]))/alpha),alpha]};
 const bg=e=>{const stack=[];for(let n=e;n;n=n.parentElement)stack.unshift(color(getComputedStyle(n).backgroundColor));return stack.reduce((b,a)=>over(a,b),[255,255,255,1])};
 const lum=c=>c.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
 const ratio=e=>{const s=getComputedStyle(e),base=bg(e),stops=s.backgroundImage.match(/rgba?\([^)]+\)/g);const backgrounds=stops?stops.map(c=>over(color(c),base)):[base];return Math.min(...backgrounds.map(b=>{const f=over(color(s.color),b),x=lum(f),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}))};
 const card=document.querySelector('[data-fct-pass-audit=pending]');
 const text=[...card.querySelectorAll('*')].filter(e=>[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())&&!e.closest('button:disabled'));
 const controls=[...card.querySelectorAll('button,input')];
 return {overflow:document.documentElement.scrollWidth>innerWidth||card.scrollWidth>card.clientWidth,
 text:text.map(e=>({text:e.textContent,ratio:ratio(e)})),buttons:controls.map(e=>{const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {label:e.textContent||e.id,rect:{x:r.x,y:r.y,w:r.width,h:r.height},hit:hit?.outerHTML?.slice(0,180),inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight,covered:!(hit===e||e.contains(hit))}})};
})()`;
test("S7 PASS audit with three findings is readable and keyboard-visible in eight desktop layouts",{timeout:150000},async()=>{
 await withPage(async({ev,page,waitFor,discovered,work,fixed})=>{
  const task=taskFixture(work,fixed.id,"fixOpen");await serveTask(ev,waitFor,discovered,task);
  await waitFor('__sent.some(m=>m.type==="getPassAudit")',"FOUND PASS audit read");const read=(await sentOf(ev,"getPassAudit")).at(-1);
  const list=Array.from({length:3},(_,i)=>({findingId:'finding'+i,finding:'src/panel.js:'+String(10+i)+' Comment names the old panel',reason:'Comment only, no change to behaviour'}));
  await deliver(ev,{type:"passAudit",requestId:read.requestId,tabId:fixed.id,taskId:task.id,planVersion:1,recordRevision:task.recordRevision,digest:'d'.repeat(64),state:"pending",list});
  await waitFor('Boolean(document.querySelector("[data-fct-pass-audit=pending]"))',"FOUND audit card");
  await click(ev,'[data-fct-pass-fix=finding0]');
  for(const theme of ["light","dark"])for(const [width,height]of [[1440,900],[1280,800],[900,700],[700,800]]){
   await page("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
   await ev('setTheme('+J(theme)+');document.querySelector("[data-fct-pass-audit]").scrollIntoView({block:"start",behavior:"instant"});true');
   await ev("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
   await waitFor('!document.querySelector("[data-fct-pass-audit]").getAnimations({subtree:true}).some(a=>a instanceof CSSTransition&&a.playState==="running")',"theme transitions finished");
   assert.equal(await ev('document.body.classList.contains("light")'),theme==="light","actual rendered theme matches requested theme");
   const m=await ev(measure);console.log('PASS layout '+theme+' '+width+'x'+height+' '+JSON.stringify(m));
   assert.equal(m.overflow,false,'no horizontal overflow '+theme+' '+width);
   assert.equal(m.buttons.length,5,'FOUND all 3 choices and 2 buttons');
   for(const b of m.buttons){assert.equal(b.inside,true,'button inside viewport '+b.label+' '+width);assert.equal(b.covered,false,'button uncovered '+b.label+' '+width);}
   assert.ok(m.text.length>=12,'FOUND every card text and choice');
   for(const item of m.text)assert.ok(item.ratio>=4.5,'contrast >=4.5: '+item.text+' measured '+item.ratio+' '+theme);
   await ev('document.querySelector("[data-fct-pass=keep]").focus();true');await press(page,"Tab",true);await press(page,"Tab");
   const focus=await ev('(()=>{const e=document.activeElement,s=getComputedStyle(e);return {selector:e.dataset.fctPass,visible:e.matches(":focus-visible"),width:parseFloat(s.outlineWidth),style:s.outlineStyle}})()');
   console.log('PASS focus '+theme+' '+width+' '+JSON.stringify(focus));assert.equal(focus.selector,'keep');assert.equal(focus.visible,true);assert.ok(focus.width>=2&&focus.style!=="none",'visible focus outline');
  }
 });
});
