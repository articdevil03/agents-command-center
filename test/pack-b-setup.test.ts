import { api, setup } from "./pack29-first-run.setup.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir, setEnv } from "./temp-root.ts";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { createGateStore, GATE_CATALOG } = api;
const { CREW_UNSUPPORTED } = await import("../server/leader/crew-policy.ts");

function gate(enabled: boolean) {
  createGateStore(api.state.dataRoot).setGlobalDefault("crew-only", enabled,
    enabled ? undefined : { confirmed: true, consequence: GATE_CATALOG.find((item) => item.id === "crew-only")!.offConsequence });
}

test("B4 setup defaults to Ask and saves every chosen mode before workspace publication", async () => {
  for (const mode of [undefined, "ask", "accept", "plan", "bypass"]) {
    const ctx = setup(), expected = mode ?? "ask";
    const previous = (globalThis as any).__p29BeforeWrite;
    let observed = false;
    (globalThis as any).__p29BeforeWrite = () => {
      previous(); observed = true;
      const saved = JSON.parse(readFileSync(api.state.settingsService.path, "utf8"));
      assert.deepEqual(Object.values(saved.permissionModes), [expected], "mode persisted BEFORE project publication");
      assert.deepEqual(Object.values(api.state.settingsService.state.permissionModes), [expected], "mode available BEFORE project publication");
      assert.deepEqual(api.state.workspaces.projects.map((p) => p.id), ["example"]);
    };
    assert.equal((await ctx.dispatch({ permissionMode: mode, confirmBypass: mode === "bypass" }))?.type, "actionResult");
    assert.equal(observed, true, "real workspace publication was observed");
    const tab = api.config.readWorkspaces().projects[0].tabs[0];
    assert.equal(api.state.settingsService.permissionMode(tab.id), expected);
    assert.equal(tab.fixedCrew!.preferences.leader.source, "auto", "setup's automatic Leader stays automatic");
    assert.equal((api.broadcast.stateMessage() as any).projects[0].tabs[0].permissionMode, expected);
    assert.equal(api.state.settingsService.permissionMode("unrelated"), "accept", "other paths keep their default");
  }
});

test("B4 failed mode save and invalid modes publish nothing and keep setup pending", async () => {
  const ctx = setup(), before = ctx.bytes();
  for (const permissionMode of ["full", "ASK", "", null, 1, {}]) {
    const reply = await ctx.dispatch({ permissionMode });
    assert.equal(reply.type, "error"); assert.match(reply.message, /invalid permission mode/);
  }
  mkdirSync(api.state.settingsService.path);
  const reply = await ctx.dispatch({ permissionMode: "ask" });
  assert.equal(reply.type, "error");
  assert.equal(reply.message, "Could not save the starting permission mode. Setup is still pending; no project was created.");
  assert.equal(ctx.calls(), 0, "mode save failure must not publish a workspace");
  assert.deepEqual(ctx.bytes(), before);
  assert.equal(api.first.firstRunMarker()?.status, "pending");
  assert.deepEqual(api.state.settingsService.state.permissionModes, {});
});

test("B4 failure after publication preserves the chosen restrictive mode", async () => {
  const ctx = setup(); ctx.failFinish();
  assert.equal((await ctx.dispatch({ permissionMode: "plan" }))?.type, "actionResult");
  const tabId = api.config.readWorkspaces().projects[0].tabs[0].id;
  assert.equal(api.state.settingsService.permissionMode(tabId), "plan");
  assert.equal(JSON.parse(readFileSync(api.state.settingsService.path, "utf8")).permissionModes[tabId], "plan");
});

test("B4 duplicate Start messages with same or different request ids publish exactly one project", async () => {
  for (const same of [true, false]) {
    const ctx = setup();
    const replies = await Promise.all([ctx.dispatch({ requestId: "same" }), ctx.dispatch({ requestId: same ? "same" : "different" })]);
    assert.equal(ctx.calls(), 1);
    assert.equal(api.config.readWorkspaces().projects.length, 1);
    assert.equal(ctx.replies.filter((r) => r.type === "actionResult").length, 1);
    assert.ok(ctx.replies.some((r) => r.type === "error" && /already finished/.test(r.message)));
    void replies;
  }
});

test("B4 Codex and ACP require explicit Crew-only OFF; ACP still requires Full access consent", async () => {
  for (const cli of ["codex", "acp:fake-basic"]) {
    const ctx = setup(); gate(true);
    const bin = scratchDir(); writeFileSync(join(bin, "fake-acp.cmd"), "@echo off\r\n");
    const restore = setEnv({ PATH: bin });
    api.state.setAcpClis([{ id: "fake-basic", name: "Fake basic", program: "fake-acp", args: [] }]);
    try {
      const before = ctx.bytes();
      const refused = await ctx.dispatch({ cli, acpConsent: true });
      assert.equal(refused.type, "error"); assert.equal(refused.message, CREW_UNSUPPORTED);
      assert.deepEqual(ctx.bytes(), before); assert.equal(ctx.calls(), 0);
      const facts = api.broadcast.stateMessage() as any;
      const setupFacts = cli === "codex" ? facts.settings.tools.codex.setup : facts.acpClis[0].setup;
      assert.equal(setupFacts.enforcedLeader, false); assert.equal(setupFacts.reason, refused.message);
      assert.equal(setupFacts.requiredGateOff, "crew-only");
      assert.equal(createGateStore(api.state.dataRoot).read().policy.gates["crew-only"], true);
      gate(false);
      if (cli.startsWith("acp:")) {
        assert.equal(setupFacts.requiresFullAccessConsent, true);
        assert.match((await ctx.dispatch({ cli }))?.message, /Choose Full access/);
      }
      assert.equal((await ctx.dispatch({ cli, acpConsent: true }))?.type, "actionResult");
    } finally { restore(); }
  }
});

test("B4 Claude and OpenCode may lead with Crew-only ON in every starting mode", async () => {
  for (const cli of ["claude", "opencode"] as const) for (const permissionMode of ["ask", "accept", "plan", "bypass"]) {
    const ctx = setup(); gate(true);
    Object.assign(api.state.settingsService.state.tools[cli], { installed: true, signedIn: true });
    Object.assign(api.state.settingsService.state.catalogTools.opencode, { signedIn: true });
    api.config.applyOpenCodeModels([{ value: "opencode-go/glm-5.2", providerID: "opencode-go", modelID: "glm-5.2", displayName: "Fixture model", variants: ["max"] }], {});
    assert.equal((api.broadcast.stateMessage() as any).settings.tools[cli].setup.enforcedLeader, true);
    assert.equal((await ctx.dispatch({ cli, permissionMode, confirmBypass: permissionMode === "bypass" }))?.type, "actionResult");
    assert.equal(api.state.settingsService.permissionMode(api.state.selectedTabId), permissionMode);
  }
});

test("B4 Start revalidates a deleted folder and a tool that became not ready", async () => {
  for (const scenario of ["folder", "tool"]) {
    const ctx = setup(), ws = [...api.state.clients][0];
    await api.messages.handleMessage(ws, JSON.stringify({ type: "validateFirstRunFolder", requestId: "early", folder: ctx.work }));
    assert.equal(ctx.replies.at(-1).ok, true);
    if (scenario === "folder") rmdirSync(ctx.work);
    else api.state.settingsService.state.tools.codex.signedIn = false;
    const before = ctx.bytes(), reply = await ctx.dispatch();
    assert.equal(reply.type, "error"); assert.match(reply.message, scenario === "folder" ? /does not exist/ : /not signed in/);
    assert.deepEqual(ctx.bytes(), before); assert.equal(ctx.calls(), 0);
  }
});

test("B4 Start rechecks write access after a successful early validation", async () => {
  const ctx = setup(), ws = [...api.state.clients][0];
  await api.messages.handleMessage(ws, JSON.stringify({ type: "validateFirstRunFolder", requestId: "early-access", folder: ctx.work }));
  assert.equal(ctx.replies.at(-1).ok, true);
  const access = fs.accessSync;
  fs.accessSync = ((folder: any, mode: number) => {
    if (folder === ctx.work && mode === fs.constants.W_OK) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    return access(folder, mode);
  }) as typeof fs.accessSync;
  syncBuiltinESMExports();
  try {
    const reply = await ctx.dispatch();
    assert.equal(reply?.type, "error", "Start must recheck the folder write permission");
    assert.equal(reply.message, "Command Center cannot write to this project folder.");
    assert.equal(ctx.calls(), 0); assert.equal(api.first.firstRunMarker()?.status, "pending");
  } finally { fs.accessSync = access; syncBuiltinESMExports(); }
});

test("B4 bypass requires a boolean explicit confirmation and publishes nothing without it", async () => {
  for (const confirmBypass of [undefined, false, "true", 1]) {
    const ctx = setup(), before = ctx.bytes();
    const reply = await ctx.dispatch({ permissionMode: "bypass", confirmBypass });
    assert.equal(reply.type, "error");
    assert.match(reply.message, typeof confirmBypass === "string" || typeof confirmBypass === "number" ? /confirmBypass must be true or false/ : /bypass mode confirmation is required/);
    assert.equal(ctx.calls(), 0); assert.deepEqual(ctx.bytes(), before);
    assert.deepEqual(api.state.settingsService.state.permissionModes, {});
  }
  const ctx = setup(); assert.equal((await ctx.dispatch({ permissionMode: "bypass", confirmBypass: true })).type, "actionResult");
});

test("B4 failed workspace publication rolls the saved starting mode back", async () => {
  const ctx = setup(), before = ctx.bytes(); ctx.failWrite();
  const reply = await ctx.dispatch({ permissionMode: "bypass", confirmBypass: true });
  assert.equal(reply.type, "error"); assert.match(reply.message, /workspace write failure/);
  assert.deepEqual(ctx.bytes(), before);
  assert.deepEqual(api.state.settingsService.state.permissionModes, {});
  assert.deepEqual(JSON.parse(readFileSync(api.state.settingsService.path, "utf8")).permissionModes, {});
});

test("B4 a watcher failure after workspace persistence retains the restrictive saved mode", async () => {
  const ctx = setup();
  api.state.setFolderActivity({ watchFolders() { throw new Error("forced watcher failure"); } } as any);
  const reply = await ctx.dispatch({ permissionMode: "plan" });
  assert.equal(reply.type, "error"); assert.match(reply.message, /watcher failure/);
  const tabId = api.config.readWorkspaces().projects[0].tabs[0].id;
  assert.equal(api.state.settingsService.permissionMode(tabId), "plan");
  assert.equal(JSON.parse(readFileSync(api.state.settingsService.path, "utf8")).permissionModes[tabId], "plan");
});
