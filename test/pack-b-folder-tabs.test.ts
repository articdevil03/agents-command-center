import { api, setup } from "./pack29-first-run.setup.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, parse } from "node:path";
import { scratchDir } from "./temp-root.ts";
const { canonicalDirectory } = await import("../server/settings/vault.ts");
const { INTERNAL_DATA_ENTRIES } = await import("../server/project-folders.ts");
const { createWorkRulesStore } = await import("../server/work-rules/store.ts");

async function send(ctx: ReturnType<typeof setup>, message: any) {
  const start = ctx.replies.length;
  await api.messages.handleMessage([...api.state.clients][0], JSON.stringify(message));
  return ctx.replies.slice(start).filter((r) => r.type !== "state");
}
const early = (ctx: ReturnType<typeof setup>, folder: unknown, requestId = "folder-request") =>
  send(ctx, { type: "validateFirstRunFolder", requestId, folder });

test("B4 early folder validation answers every id with plain reasons and refuses after setup", async () => {
  const ctx = setup(), file = join(ctx.work, "file"); writeFileSync(file, "owner bytes");
  const entries = [[join(ctx.work, "missing"), /project folder does not exist/], [file, /must be a directory/],
    [parse(ctx.work).root, /system folder/], [process.env.SystemRoot!, /system folder/], ["relative", /absolute directory/]] as const;
  for (const [folder, reason] of entries) {
    const [reply] = await early(ctx, folder, "check-" + entries.indexOf(entries.find((entry) => entry[0] === folder)!));
    assert.equal(reply.type, "firstRunFolderValidation"); assert.equal(reply.ok, false); assert.match(reply.reason, reason);
    assert.match(reply.requestId, /^check-/); assert.doesNotMatch(reply.reason, /folder folder/);
  }
  const [older] = await early(ctx, ctx.work, "older"), [newer] = await early(ctx, ctx.work, "newer");
  assert.equal(older.requestId, "older", "echo permits the wizard to discard stale replies");
  assert.equal(newer.requestId, "newer"); assert.equal(newer.ok, true); assert.equal(newer.folder, fs.realpathSync(ctx.work));
  api.first.finishFirstRun();
  const [reply] = await early(ctx, ctx.work, "finished");
  assert.equal(reply.requestId, "finished"); assert.equal(reply.ok, false); assert.match(reply.reason, /already finished/);
});

test("B4 early validation handles spaces, non-English letters, long paths and refuses junctions", async () => {
  const ctx = setup(), outer = scratchDir();
  let folder = join(ctx.work, "Project spaces \u65e5\u672c\u8a9e"); mkdirSync(folder);
  for (let i = 0; i < 4; i++) { folder = join(folder, "long-name-".repeat(6) + i); mkdirSync(folder); }
  assert.ok(folder.length > 260);
  assert.equal((await early(ctx, folder))[0].ok, true);
  const link = join(outer, "linked-project"); symlinkSync(ctx.work, link, "junction");
  const [refused] = await early(ctx, link);
  assert.equal(refused.ok, false); assert.match(refused.reason, /links or junctions/);
});

test("B4 unreadable and unwritable folders have separate plain refusals at the filesystem boundary", async () => {
  const ctx = setup(), access = fs.accessSync;
  for (const [mode, reason] of [[fs.constants.R_OK, /cannot read/], [fs.constants.W_OK, /cannot write/]] as const) {
    fs.accessSync = ((folder: any, requested: number) => {
      if (folder === ctx.work && requested === mode) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      return access(folder, requested);
    }) as typeof fs.accessSync;
    syncBuiltinESMExports();
    try { const [reply] = await early(ctx, ctx.work); assert.equal(reply.ok, false); assert.match(reply.reason, reason); }
    finally { fs.accessSync = access; syncBuiltinESMExports(); }
  }
});

test("B4 new project and tab names reject blank, controls, formatting, length and case-insensitive duplicates", async () => {
  const ctx = setup();
  const projectId = api.state.workspaces.projects[0].id;
  for (const name of ["", "   ", "\u200c", "\u200d", "\ufe0f", " \u200c\u200d\ufe0f ", "bad\nname", "bad\u200bname", "bad\u2060name", "x".repeat(101)]) {
    for (const type of ["addTab", "renameTab", "addProject", "renameProject"]) {
      const target = type === "addProject" ? { id: "new-project", folder: ctx.work } : type === "renameTab" ? { tabId: "example-development" } : { projectId };
      const [reply] = await send(ctx, { type, requestId: "bad-name", name, ...target,
        ...(type === "addTab" || type === "addProject" ? { fixedCrewVersion: 1, autoAssign: false } : {}) });
      assert.equal(reply?.type, "error", `${type} ${JSON.stringify(name)}`);
      assert.match(reply.message, /name/, `${type} reaches name validation`);
    }
  }
  const before = JSON.stringify(api.state.workspaces);
  const [duplicateTab] = await send(ctx, { type: "addTab", requestId: "duplicate-tab", name: " development ", projectId, fixedCrewVersion: 1, autoAssign: false });
  assert.equal(duplicateTab?.type, "error"); assert.match(duplicateTab.message, /already exists/);
  const [duplicateProject] = await send(ctx, { type: "addProject", requestId: "duplicate-project", id: "second", name: api.state.workspaces.projects[0].name.toUpperCase(), folder: ctx.work, fixedCrewVersion: 1, autoAssign: false });
  assert.equal(duplicateProject.type, "error"); assert.match(duplicateProject.message, /already exists/);
  assert.equal(JSON.stringify(api.state.workspaces), before);
  assert.deepEqual(await send(ctx, { type: "addTab", requestId: "new-tab", name: "  Other tab  ", projectId, fixedCrewVersion: 1, autoAssign: false }), []);
  const added = api.state.workspaces.projects[0].tabs[1]; assert.equal(added.name, "Other tab");
  assert.match((await send(ctx, { type: "renameTab", tabId: added.id, name: "DEVELOPMENT" }))[0].message, /already exists/);
  assert.deepEqual(await send(ctx, { type: "addProject", requestId: "second", id: "second", name: "Second", folder: ctx.work, fixedCrewVersion: 1, autoAssign: false }), []);
  assert.match((await send(ctx, { type: "renameProject", projectId: "second", name: api.state.workspaces.projects[0].name.toUpperCase() }))[0].message, /already exists/);
});

test("B4 visible Persian, Indic and emoji names remain accepted", async () => {
  const ctx = setup(), projectId = api.state.workspaces.projects[0].id;
  for (const name of ["\u0645\u06cc\u200c\u0631\u0648\u0645", "\u0915\u094d\u200d\u0937", "\ud83d\udc69\u200d\ud83d\udcbb", "\u2764\ufe0f"]) {
    assert.deepEqual(await send(ctx, { type: "addTab", requestId: "visible-name", name, projectId, fixedCrewVersion: 1, autoAssign: false }), [], name);
  }
});

test("B4 every workspace folder entry point refuses canonical internal state folders and accepts parents", async () => {
  const ctx = setup(), root = api.state.dataRoot, projectId = api.state.workspaces.projects[0].id;
  const tabId = api.state.workspaces.projects[0].tabs[0].id;
  const child = join(root, "config", "nested-review"); mkdirSync(child, { recursive: true });
  const alias = join(scratchDir(), "data-alias"); symlinkSync(root, alias, "junction");
  api.state.setDataRoot(alias);
  const messages = [
    { type: "addProject", id: "new-review", name: "Review", fixedCrewVersion: 1, autoAssign: false },
    { type: "addTab", projectId, name: "Review", fixedCrewVersion: 1, autoAssign: false },
    { type: "changeFolder", tabId }, { type: "changeProjectFolder", projectId },
  ];
  const before = JSON.stringify(api.state.workspaces);
  for (const name of INTERNAL_DATA_ENTRIES.filter((name) => name !== "settings.json")) mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, "settings.json"), "{}");
  for (const message of messages) for (const folder of [root, child, alias, ...INTERNAL_DATA_ENTRIES.flatMap((name) => [join(root, name), join(alias, name)])]) {
    const [reply] = await send(ctx, { ...message, requestId: "refuse-data", folder });
    assert.equal(reply?.type, "error", `${message.type} refuses ${folder}`);
    assert.match(reply.message, folder.endsWith("settings.json") ? /must be a directory/ : /Command Center app-data root/, message.type);
    assert.equal(JSON.stringify(api.state.workspaces), before, "refusal never publishes workspace changes");
  }
  const [tabFolder] = await send(ctx, { ...messages[0], requestId: "tab-folder", folder: ctx.work, tabFolder: alias });
  assert.match(tabFolder.message, /Command Center app-data root/, "addProject validates the separate first-tab folder");
  for (const message of messages) {
    assert.deepEqual(await send(ctx, { ...message, requestId: "parent-allowed", folder: dirname(root) }), [], `${message.type}: parent stays allowed`);
  }
  api.state.setDataRoot(root);
});

test("B4 saved duplicate names load unchanged and publish only bounded duplicate hints", () => {
  const ctx = setup(), saved = structuredClone(api.state.workspaces);
  const project = saved.projects[0];
  project.tabs.push({ ...structuredClone(project.tabs[0]), id: "other-tab", name: "development" });
  saved.projects.push({ ...structuredClone(project), id: "other-project", name: project.name.toUpperCase(), tabs: [{ ...structuredClone(project.tabs[0]), id: "third-tab" }] });
  const file = join(ctx.work, "saved.json"), bytes = JSON.stringify(saved); writeFileSync(file, bytes);
  assert.deepEqual(api.config.readWorkspaces(file), saved); assert.equal(readFileSync(file, "utf8"), bytes);
  api.state.setWorkspaces(saved);
  const state = api.broadcast.stateMessage() as any;
  assert.ok(state.projects.every((p: any) => p.duplicateName === true));
  assert.ok(state.projects[0].tabs.every((t: any) => t.duplicateName === true));
  assert.equal(state.projects[1].tabs[0].duplicateName, undefined);
  assert.equal(JSON.stringify(api.state.workspaces), bytes, "broadcast never rewrites saved labels");
});

test("B4 Settings default-folder admission refuses the canonical data root and internal state folders", async () => {
  const ctx = setup(), root = api.state.dataRoot, alias = join(scratchDir(), "settings-data-alias");
  symlinkSync(root, alias, "junction");
  api.state.setDataRoot(alias);
  const child = join(root, "config", "default-folder-child"); mkdirSync(child, { recursive: true });
  for (const name of INTERNAL_DATA_ENTRIES.filter((name) => name !== "settings.json")) mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, "settings.json"), "{}");
  let index = 0;
  for (const folder of [root, child, alias, ...INTERNAL_DATA_ENTRIES.flatMap((name) => [join(root, name), join(alias, name)]), dirname(root)]) {
    const requestId = `default-folder-${index++}`, start = ctx.replies.length;
    await api.messages.handleMessage([...api.state.clients][0], JSON.stringify({ type: "setDefaultProjectFolder", requestId, folder }));
    let reply: any;
    for (let tries = 0; tries < 100; tries++) {
      reply = ctx.replies.slice(start).find((item) => item.requestId === requestId && ["error", "actionResult"].includes(item.type));
      if (reply) break;
      await new Promise((done) => setTimeout(done, 10));
    }
    assert.ok(reply, "default-folder admission must settle");
    if (folder === dirname(root)) assert.equal(reply.type, "actionResult", "parent remains allowed as the Settings default");
    else { assert.equal(reply.type, "error"); assert.match(reply.message, folder.endsWith("settings.json") ? /must be a directory/ : /Command Center app-data root/); }
  }
  api.state.setDataRoot(root);
});

test("B4 missing folder wording never doubles folder for the settings sibling labels", async () => {
  for (const label of ["Notes vault", "Default project folder", "folder", "project folder", "tab folder"]) {
    await assert.rejects(canonicalDirectory(join(scratchDir(), "missing"), label), (error: Error) => {
      assert.doesNotMatch(error.message, /folder folder/); assert.match(error.message, /folder does not exist/); return true;
    });
  }
});

test("B4 global Work rules get/add/edit/enable/delete/reset work while setup is pending with no tab", async () => {
  const ctx = setup(); api.state.setWorkspaces({ ...api.state.workspaces, projects: [] }); api.state.setSelectedTabId("");
  const store = createWorkRulesStore(api.state.dataRoot); store.read();
  const get = async () => (await send(ctx, { type: "getWorkRules", requestId: "get" }))[0];
  assert.equal((await get()).available, true);
  assert.equal((await get()).changedFromIncluded, false, "included defaults are identified by the server");
  const rule = { title: "Wizard rule", text: "Do this", enabled: true, positions: ["leader"] };
  let ruleId: string;
  for (const type of ["addWorkRule", "editWorkRule", "setWorkRuleEnabled", "deleteWorkRule", "resetWorkRules"]) {
    const fields = type === "addWorkRule" ? { rule } : type === "editWorkRule" ? { ruleId, rule: { ...rule, text: "Updated" } }
      : type === "setWorkRuleEnabled" ? { ruleId, enabled: false } : type === "deleteWorkRule" ? { ruleId } : {};
    const before = await get();
    const [reply] = await send(ctx, { type, ...fields, requestId: "change", scope: "global", revision: before.revision });
    assert.equal(reply.type, "workRules", JSON.stringify(reply)); assert.equal(reply.available, true); assert.equal(reply.revision, before.revision + 1);
    assert.equal(reply.changedFromIncluded, !["deleteWorkRule", "resetWorkRules"].includes(type), `${type}: summary compares with shipped defaults`);
    if (type === "addWorkRule") ruleId = reply.global.find((r: any) => r.title === rule.title).id;
  }
  assert.equal(api.first.firstRunRequired(api.state.workspaces), true);
});

test("B4 early folder checks remove their probes and cleanup retries never change a valid verdict", async () => {
  const ctx = setup(), before = fs.readdirSync(ctx.work), unlink = fs.unlinkSync;
  assert.equal((await early(ctx, ctx.work))[0].ok, true);
  assert.deepEqual(fs.readdirSync(ctx.work), before, "setup probe must leave no files");
  let attempts = 0;
  fs.unlinkSync = ((file: any) => {
    if (String(file).includes(".command-center-setup-")) {
      attempts++; if (attempts < 3) throw Object.assign(new Error("scanner lock"), { code: "EPERM" });
    }
    return unlink(file);
  }) as typeof unlink; syncBuiltinESMExports();
  try {
    assert.equal((await early(ctx, ctx.work))[0].ok, true);
    assert.equal(attempts, 3); assert.deepEqual(fs.readdirSync(ctx.work), before);
  } finally { fs.unlinkSync = unlink; syncBuiltinESMExports(); }
  const warn = console.warn; let warning = "";
  fs.unlinkSync = (() => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); }) as typeof unlink;
  console.warn = (...args) => { warning = args.join(" "); }; syncBuiltinESMExports();
  try {
    assert.equal((await early(ctx, ctx.work))[0].ok, true, "cleanup failure must not replace the valid verdict");
    const remaining = fs.readdirSync(ctx.work).filter((name) => !before.includes(name));
    assert.equal(remaining.length, 1); assert.match(warning, /setup probe could not be removed/);
    fs.unlinkSync = unlink; syncBuiltinESMExports();
    await new Promise((done) => setTimeout(done, 180));
    assert.deepEqual(fs.readdirSync(ctx.work), before, "deferred cleanup removes a temporarily busy probe");
  } finally { fs.unlinkSync = unlink; console.warn = warn; syncBuiltinESMExports(); }
});

test("B4 internal state folders are refused, ordinary children and a parent are allowed", async () => {
  const ctx = setup(), root = api.state.dataRoot;
  for (const name of ["", ...INTERNAL_DATA_ENTRIES.filter((name) => name !== "settings.json")]) {
    const folder = join(root, name); mkdirSync(folder, { recursive: true });
    const [reply] = await early(ctx, folder);
    assert.equal(reply.ok, false, name || "data root"); assert.match(reply.reason, /Command Center app-data root/);
  }
  writeFileSync(join(root, "settings.json"), "{}");
  const [settings] = await early(ctx, join(root, "settings.json"));
  assert.equal(settings.ok, false); assert.match(settings.reason, /must be a directory/);
  for (const name of ["example-project", "custom/nested"]) {
    const folder = join(root, name); mkdirSync(folder, { recursive: true });
    assert.equal((await early(ctx, folder))[0].ok, true, name + " is a valid project folder");
  }
  assert.equal((await early(ctx, dirname(root)))[0].ok, true, "a parent is a valid project folder");
});

test("B4 seeded Example project can add a tab without supplying a folder", async () => {
  const ctx = setup();
  const result = await send(ctx, { type: "addTab", requestId: "seeded-default", projectId: "example", name: "Another", fixedCrewVersion: 1, autoAssign: false });
  assert.deepEqual(result, [], "the seeded project folder is a valid default");
  const project = api.state.workspaces.projects[0];
  assert.equal(project.tabs.at(-1)?.folder, project.folder);
});

test("B4 real project and tab creation require request ids before publication", async () => {
  const ctx = setup(), before = JSON.stringify(api.state.workspaces);
  for (const type of ["addProject", "addTab"]) {
    const [reply] = await send(ctx, { type, ...(type === "addProject" ? { id: "other" } : { projectId: "example" }), name: "Other", folder: ctx.work, fixedCrewVersion: 1, autoAssign: false });
    assert.equal(reply?.type, "error", type + " requires requestId"); assert.match(reply.message, /requestId/);
    assert.equal(JSON.stringify(api.state.workspaces), before, type + " must not publish without requestId");
  }
});
