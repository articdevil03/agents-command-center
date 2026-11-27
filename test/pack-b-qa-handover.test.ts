import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir, importWithTempDataRoot } from "./temp-root.ts";
const { modules: { loadFixed, connect, tick } } = await importWithTempDataRoot(() => import("./round2-helpers.ts"));

async function fixture(t: any, mode = "accept", vault = false, overrides = {}) {
  const f = await loadFixed({ skipHealth: true, hangSave: true, ...overrides });
  const ws = connect(f), tabId = "alpha-dev";
  const vaultRoot = vault ? scratchDir("cc-b5-vault-") : null;
  f.settingsService.state.vault.path = vaultRoot;
  f.settingsService.state.permissionModes[tabId] = mode;
  ws.message({ type: "chat", tabId, text: "current work" }); await tick(30);
  t.after(async () => { for (const id of [...f.leaders.keys()]) f.stopLeaderSession(id, true); await f.flush(); });
  const tab = () => f.stateMessage().projects[0].tabs[0];
  const local = join(tab().folder, ".command-center", tabId, "RESUME.md");
  const start = async (targetTab = tabId) => {
    ws.message({ type: "save", tabId: targetTab }); await tick(2);
    const prompt = f.chats.at(-1).text;
    const requestId = prompt.match(/with requestId ([a-f0-9-]+)\./)?.[1];
    assert.ok(requestId, `FOUND Save request ID: ${prompt}`);
    const spec = f.fixedLeaderSpecs(targetTab, f.leaderInstances.get(targetTab)).find((s: any) => s.name === "submit_handover");
    assert.ok(spec, "FOUND registered submit_handover");
    return { requestId, submit: (content = "new handover") => spec.handler({ requestId, content }) };
  };
  const finish = async (targetTab = tabId) => {
    const index = f.leaderCreates.findLastIndex((leader: any) => leader.folder === f.tabLocation(targetTab)?.tab.folder);
    f.leaderHandles[index].callbacks.onDone(); await f.flush();
  };
  return { f, ws, tabId, tab, local, vaultRoot, start, finish };
}

for (const owner of ['projectId: "alpha"\ntabId: "alpha-', 'projectId: "alpha"\ntabId:', 'projectId: "alpha"', 'projectId: "alpha"\ntabId: "alpha-dev"\n[truncated]']) test("QA truncated vault owner uses alternate destination: " + JSON.stringify(owner),async(t)=>{
 const x=await fixture(t,"accept",true);
 const first=JSON.parse((await(await x.start()).submit()).content[0].text); await x.finish();
 assert.equal(first.vault.status,"saved");
 const truncated='---\ntype: command-center-handover\n'+owner+(owner.endsWith('[truncated]')?'':'\n---\nKEEP');
 writeFileSync(first.vault.path,truncated);
 x.f.chatStore.appendMessage(x.tabId,"user","more");
 const second=JSON.parse((await(await x.start()).submit()).content[0].text); await x.finish();
 assert.equal(second.vault.status,"saved","unparsable owner is foreign, never a JSON failure");
 assert.notEqual(second.vault.path,first.vault.path); assert.equal(readFileSync(first.vault.path,"utf8"),truncated);
});
