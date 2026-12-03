// Instrumentation belongs only to a disposable build. No production switch loads it.
export function bootstrapSource(root, data) {
  return `import { app, BrowserWindow } from 'electron';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { request } from 'node:http';
const root=${JSON.stringify(root)}, data=${JSON.stringify(data)};
app.setPath('userData',data); app.setPath('sessionData',join(data,'session'));
app.setPath('temp',join(root,'temp'));
// A sharing violation (EBUSY) is retried for a bounded time: an uncaught write error here would stop the app behind a blocking error dialog.
const append=(file,text)=>{const end=Date.now()+5000;for(;;){try{appendFileSync(file,text);return;}catch(error){if(!['EBUSY','EPERM','EACCES'].includes(error.code)||Date.now()>end)throw error;}}};
const record=(type,detail={})=>append(join(root,'events.jsonl'),JSON.stringify({type,pid:process.pid,version:app.getVersion(),...detail})+'\\n');
const seed=(pid)=>{const at=Date.now();append(join(root,'seeds'),String(pid)+','+at+'\\n');return at;};
seed(process.pid); record('app-start');
process.on('exit',code=>record('app-exit',{code}));
const originalSpawn=cp.spawn;
cp.spawn=function(...args){const child=originalSpawn(...args);child.once('spawn',()=>{const at=seed(child.pid);record('spawn',{child:child.pid,executable:args[0],seed:at});});child.once('exit',(code,signal)=>record('child-exit',{child:child.pid,code,signal}));return child;};
syncBuiltinESMExports();
app.on('browser-window-created',(_event,win)=>{
  // Suppress visible windows even when production calls show or maximize later.
  win.hide(); win.show=()=>{}; win.showInactive=()=>{}; win.maximize=()=>{}; win.setPosition(1920,30);
});
const module=await import('electron-updater');
const NsisUpdater=module.NsisUpdater??module.default.NsisUpdater;
const check=NsisUpdater.prototype.checkForUpdates;
const observed=new WeakSet();
NsisUpdater.prototype.checkForUpdates=function(...args){
 if(!observed.has(this)){observed.add(this);for(const event of ['checking-for-update','update-available','update-not-available','download-progress','update-downloaded','error'])this.on(event,(info)=>record(event,{expectedVersion:info?.version,downloadedFile:info?.downloadedFile,code:info?.code,transferred:info?.transferred}));}
 return check.apply(this,args);
};
const install=NsisUpdater.prototype.quitAndInstall;
NsisUpdater.prototype.quitAndInstall=function(silent,restart){record('installer-handoff',{silent,restart});return install.call(this,silent,restart);};
await import(${JSON.stringify("./main.js")});
let busy=null, processing=false, ready=false, stopping=false;
const timer=setInterval(async()=>{
 if(processing)return;processing=true;
 try {
 // Diagnostics need no page: they list every window the app still owns (a stuck quit often hides behind a dialog).
 const probe=join(root,'command-'+process.pid+'.json');
 if(existsSync(probe)&&readFileSync(probe,'utf8').includes('"diag"')){const {id}=JSON.parse(readFileSync(probe,'utf8'));unlinkSync(probe);writeFileSync(join(root,'result-'+id+'.json'),JSON.stringify(BrowserWindow.getAllWindows().map(w=>({title:w.getTitle(),visible:w.isVisible(),destroyed:w.isDestroyed(),url:w.webContents.getURL().slice(0,60)}))));return;}
 const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http://127.0.0.1:'));
 if(!win)return;
 const status=await win.webContents.executeJavaScript('window.cc?.updateStatus()');
 if(!status?.supported)return;
 if(!ready){ready=true;record('ready',{origin:new URL(win.webContents.getURL()).origin});}
 if(stopping){
  // Quitting while the app still reports work of its own (a young app refreshing its model lists) shows the real in-page "Close anyway" dialog: record it, then accept it.
  const asked=await win.webContents.executeJavaScript("(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Close anyway');if(!b)return null;const text=(b.closest('[role=dialog],dialog,section,div')?.parentElement?.textContent||'clicked').trim();b.click();return text})()");
  if(asked)record('close-confirmation',{text:String(asked).slice(0,240)});
 }
 const command=join(root,'command-'+process.pid+'.json');
 if(!existsSync(command))return;
 const {id,action}=JSON.parse(readFileSync(command,'utf8'));unlinkSync(command);
 let value;
 if(action==='busy-start'){
  const {appKey}=await import(${JSON.stringify("./server-process.js")});
  const origin=new URL(win.webContents.getURL()).origin;
  busy=request(origin+'/api/paste-file',{method:'POST',headers:{'X-App-Key':appKey,'X-Request-Id':'proof-upload','X-File-Name':'proof.txt','Content-Length':'100000','Content-Type':'text/plain',Origin:origin}});
  busy.on('error',()=>{});busy.write('synthetic upload in flight');
  await new Promise(done=>setTimeout(done,300));value={pending:true};
 }else if(action==='busy-end'){busy?.destroy();busy=null;await new Promise(done=>setTimeout(done,300));value={ended:true};
 }else if(action==='quit-install'){
  const deadline=Date.now()+60000;
  while(await win.webContents.executeJavaScript("Boolean(serverState?.globalWork?.length || allTabs().some(({tab})=>tab.activeWork))")){if(Date.now()>deadline)throw new Error('ordinary Quit idle precondition timed out');await new Promise(done=>setTimeout(done,100));}
  value={quitting:true};setTimeout(()=>app.quit(),100);
 }else if(action==='stop'){await win.webContents.executeJavaScript('window.cc.setAutomaticUpdates(false)');stopping=true;value={stopping:true};setTimeout(()=>app.quit(),100);
 }else{
  const expressions={status:'window.cc.updateStatus()',check:'window.cc.checkForUpdates()',install:'window.cc.updateNow()'};
  if(!Object.hasOwn(expressions,action))throw new Error('unknown proof command');
  value=await win.webContents.executeJavaScript(expressions[action]);
 }
 writeFileSync(join(root,'result-'+id+'.json'),JSON.stringify(value??null));
 }catch(error){record('proof-error',{code:error?.code??'PROOF_ERROR'});}finally{processing=false;}
},50);
app.on('will-quit',()=>{clearInterval(timer);busy?.destroy();});
`;
}
