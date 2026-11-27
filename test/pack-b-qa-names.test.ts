import { api, setup } from "./pack29-first-run.setup.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
async function send(ctx, message) {
  const start = ctx.replies.length;
  await api.messages.handleMessage([...api.state.clients][0], JSON.stringify(message));
  return ctx.replies.slice(start).filter(r => r.type !== "state");
}
for (const type of ["renameTab", "addTab", "renameProject", "addProject"]) test("QA inner whitespace duplicate: " + type, async () => {
  const ctx = setup(), project = api.state.workspaces.projects[0];
  project.name = "Notes A"; project.tabs[0].name = "Notes A";
  if (type === "renameTab") project.tabs.push({...structuredClone(project.tabs[0]),id:"other-tab",name:"Other"});
  if (type === "renameProject") api.state.workspaces.projects.push({...structuredClone(project),id:"other-project",name:"Other",tabs:[{...structuredClone(project.tabs[0]),id:"other-project-tab"}]});
  const [reply] = await send(ctx, { type, requestId: "spaces", name: "Notes  A", ...(type === "renameTab" ? {tabId:"other-tab"} : type === "addTab" || type === "renameProject" ? {projectId:type === "renameProject" ? "other-project" : project.id} : {id:"new-project"}),
    ...(type.startsWith("add") ? {folder:ctx.work, fixedCrewVersion:1, autoAssign:false} : {}) });
  assert.equal(reply?.type, "error", type + " must refuse visually identical names");
  assert.match(reply.message, /already exists/);
});
test("QA first-run collapses inner spaces", async () => {
  const ctx = setup(), result = await ctx.dispatch({ name: "Notes  A" });
  assert.equal(result.type, "actionResult");
  assert.equal(api.state.workspaces.projects[0].name, "Notes A");
});
test("QA execution-logs is an internal data directory", async () => {
  const ctx = setup(), folder = join(api.state.dataRoot, "execution-logs"); mkdirSync(folder, {recursive:true});
  const [reply] = await send(ctx, { type: "addProject", requestId: "execution-logs", id:"other", name:"Other", folder, fixedCrewVersion:1, autoAssign:false });
  assert.equal(reply?.type,"error","execution-logs must be refused as a project");
  assert.match(reply.message,/Command Center app-data root/);
});

test("QA addProject stores collapsed name and writes that name into rules", async () => {
  const ctx = setup();
  const replies = await send(ctx, {type:"addProject",requestId:"stored-name",id:"collapsed",name:"Notes  A",folder:ctx.work,fixedCrewVersion:1,autoAssign:false,projectOnly:true});
  assert.equal(replies.some(r=>r.type==="error"),false,JSON.stringify(replies));
  assert.equal(api.state.workspaces.projects.find(p=>p.id==="collapsed")?.name,"Notes A","addProject persists collapsed name");
  const rules = readFileSync(join(ctx.work,"AGENTS.md"),"utf8");
  assert.ok(rules.includes("Notes A"),"rules file uses stored collapsed project name");
  assert.equal(rules.includes("Notes  A"),false);
});

for (const name of ["Example project", "example  project"]) test("QA first-run replaces seeded example: " + name, async () => {
  const ctx = setup(), reply = await ctx.dispatch({ name, projectOnly: true });
  assert.equal(reply.type, "actionResult", JSON.stringify(reply));
  const projects = api.config.readWorkspaces().projects;
  assert.equal(projects.length, 1, "untouched seeded example removed");
  assert.equal(projects[0].name, name.replace(/\s+/gu, " "), "stored name collapsed");
  assert.ok(readFileSync(join(ctx.work, "AGENTS.md"), "utf8").includes(projects[0].name), "rules use collapsed stored name");
});
test("QA prepared draft still refuses a real duplicate", async () => {
  const ctx = setup(), seeded = api.state.workspaces.projects[0];
  seeded.name = "Real project";
  const replies = await send(ctx, {type:"addProject",requestId:"real-duplicate",id:"new-real",name:"real  project",folder:ctx.work,fixedCrewVersion:1,autoAssign:false});
  assert.equal(replies[0]?.type, "error");
  assert.match(replies[0].message, /already exists/);
  assert.equal(api.state.workspaces.projects.length, 1);
});
