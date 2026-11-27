import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { importWithTempDataRoot } from "./temp-root.ts";
import { fixedTab } from "./fixed-server-fixture.ts";
import { createGateStore } from "../server/workflow-gates/store.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";
import { defaultPolicy } from "../server/workflow-gates/policy.ts";
import type { PermissionMode } from "../server/settings.ts";

const { dataDir, modules: api } = await importWithTempDataRoot(async () => ({
  claude: await import("../server/leader.ts"),
  codex: await import("../server/leader-codex.ts"),
  acp: await import("../server/leader-acp.ts"),
  opencode: await import("../server/leader-opencode.ts"),
  rules: await import("../server/leader-opencode/rules.ts"),
  permissions: await import("../server/leader-opencode/permission-handler.ts"),
  crew: await import("../server/leader/crew-policy.ts"),
  turn: await import("../server/main/leader-turn.ts"),
}));
const modes: PermissionMode[] = ["ask", "accept", "plan", "bypass"];
const seat = { model: "test-model", effort: "medium" };
const crewTool = "mcp__tab-crew__get_fixed_task";
const tools = { mcpServers: {}, allowedTools: [crewTool] };
const context = { signal: new AbortController().signal, toolUseID: "t" };
function options(mode: PermissionMode, on = () => true) {
  return api.claude.buildLeaderOptions(seat, dataDir, null, tools, mode, async () => true,
    () => false, () => {}, () => mode === "plan", null, () => mode, on);
}
async function hook(opts: ReturnType<typeof options>, tool: string, mode: string) {
  return await opts.hooks!.PreToolUse![0].hooks[0]({ hook_event_name: "PreToolUse", tool_name: tool,
    tool_input: { file_path: join(dataDir, "file") }, tool_use_id: "t", permission_mode: mode,
    session_id: "s", transcript_path: "unused", cwd: dataDir } as any, "t", context) as any;
}

test("Claude real callbacks deny shell, subagents and unknown tools before every mode shortcut", async () => {
  for (const mode of modes) {
    const opts = options(mode);
    for (const tool of ["Bash", "PowerShell", "Task", "Agent", "Skill", "NotebookExecute", "future_tool", "mcp__other__run"]) {
      assert.equal((await opts.canUseTool!(tool, {}, context)).behavior, "deny", `${mode} callback ${tool}`);
      for (const live of ["plan", "bypassPermissions", "default", "acceptEdits"]) {
        const result = await hook(opts, tool, live);
        assert.equal(result.hookSpecificOutput?.permissionDecision, "deny", `${mode}/${live} hook ${tool}`);
        assert.match(result.hookSpecificOutput.permissionDecisionReason, /crew tools/);
      }
    }
    for (const tool of [crewTool, "Read", "Glob", "Grep", "LS", "WebFetch", "WebSearch"]) {
      assert.equal((await opts.canUseTool!(tool, {}, context)).behavior, "allow", `${mode} allowed ${tool}`);
      assert.notEqual((await hook(opts, tool, "plan")).hookSpecificOutput?.permissionDecision, "deny");
    }
    for (const tool of ["Bash", "PowerShell", "Task", "Agent", "Skill"]) assert.ok(opts.disallowedTools?.includes(tool), tool);
  }
});

test("effective tab gate is re-read OFF and ON on the next real Claude decision", async () => {
  const gates = createGateStore(dataDir), on = () => api.crew.crewOnlyOn(dataDir, "tab");
  const opts = options("bypass", on);
  assert.equal((await opts.canUseTool!("Bash", {}, context)).behavior, "deny");
  const consequence = GATE_CATALOG.find(({ id }) => id === "crew-only")!.offConsequence;
  gates.setTabOverride("tab", "crew-only", false, { confirmed: true, consequence });
  assert.equal((await opts.canUseTool!("Bash", {}, context)).behavior, "allow");
  assert.deepEqual(await hook(opts, "Task", "bypassPermissions"), {});
  assert.equal(options("accept", on).disallowedTools, undefined, "replacement launch reopens shell while OFF");
  gates.setTabOverride("tab", "crew-only", true);
  assert.equal((await opts.canUseTool!("Bash", {}, context)).behavior, "deny");
  assert.equal((await hook(opts, "Task", "bypassPermissions")).hookSpecificOutput.permissionDecision, "deny");
  writeFileSync(join(dataDir, "config", "workflow-gates.json"), "invalid");
  assert.equal(on(), true, "unavailable settings fail closed");
  assert.equal(api.crew.crewOnlyOn("", "tab"), true);
  writeFileSync(join(dataDir, "config", "workflow-gates.json"), JSON.stringify({ version: 1, revision: 1, defaults: {}, tabs: {}, offChoices: [] }));
});

test("Claude startup and actual live mode setter read policy without ending the session", async () => {
  let reads = 0, nativeModes: string[] = [], done: (() => void) | undefined;
  const query: any = () => ({
    async *[Symbol.asyncIterator]() { await new Promise<void>((resolve) => { done = resolve; }); },
    setPermissionMode: async (mode: string) => { nativeModes.push(mode); },
    return: async () => { done?.(); },
  });
  const leader = api.claude.createLeader(seat, dataDir, null,
    { onDelta() {}, onUsage() {}, onDone() {}, onError() {} }, tools, "accept", async () => true,
    query, undefined, null, () => { reads++; return true; });
  assert.ok(reads > 0, "startup policy setter FOUND and called");
  console.log(`Claude startup policy reads: ${reads}`);
  for (const mode of modes) {
    const before = reads;
    assert.equal(await leader.setPermissionMode(mode), true);
    assert.ok(reads > before, `${mode}: mode-change policy setter FOUND and called`);
  }
  assert.equal(nativeModes.length, modes.length);
  console.log(`Claude native mode setter calls: ${nativeModes.join(", ")}`);
  leader.stop(); done?.();
});

test("OpenCode actual permission handler and native rules deny before bypass and subagent allowances", async () => {
  let on = true, asked = 0;
  for (const mode of modes) for (const subagent of [false, true]) {
    const replies: any[] = [], open = new Set<string>();
    const handler = api.permissions.createPermissionHandler(open, () => mode, () => null,
      async () => { asked++; return true; }, async (_method, _path, body) => { replies.push(body); },
      (error) => { throw error; }, () => on);
    for (const permission of ["bash", "powershell", "task", "agent", "future_tool"]) {
      const rules = api.rules.opencodeRules(mode, null, on);
      assert.equal(api.rules.decideByRules(rules, permission, ["*"]), "deny", `${mode}/${subagent} native ${permission}`);
      await handler({ id: permission, permission, patterns: ["*"] }, subagent);
      assert.equal(replies.at(-1).reply, "reject", `${mode}/${subagent} actual handler ${permission}`);
    }
    for (const permission of ["read", "glob", "grep", "list", "tab-crew_get_fixed_task"]) {
      assert.equal(api.rules.decideByRules(api.rules.opencodeRules(mode, null, true), permission, ["file"]), "allow");
    }
    if (mode === "bypass") {
      on = false; await handler({ id: "off", permission: "bash" }, subagent);
      assert.equal(replies.at(-1).reply, "once");
      on = true; await handler({ id: "on", permission: "bash" }, subagent);
      assert.equal(replies.at(-1).reply, "reject");
    }
    assert.equal(open.size, 0);
  }
  assert.equal(asked, 0, "owner approval cannot reopen a crew denial");
});

test("unsupported Codex and ACP Leaders refuse before spawning, with an owner-visible remedy", () => {
  let spawned = 0;
  const callbacks = { onDelta() {}, onUsage() {}, onDone() {}, onError() {} };
  const spawnFn: any = () => { spawned++; throw new Error("unexpected spawn"); };
  assert.throws(() => api.codex.createCodexLeader(seat, dataDir, callbacks,
    { tools: [], mode: "bypass", ask: async () => true, spawnFn, crewOnly: () => true }), { message: api.crew.CREW_UNSUPPORTED });
  assert.throws(() => api.acp.createAcpLeader(seat, dataDir, callbacks,
    { cli: { name: "test", program: "test", args: [] }, spawnFn, crewOnly: () => true }), { message: api.crew.CREW_UNSUPPORTED });
  assert.equal(spawned, 0);
  assert.equal(api.turn.knownLeaderStartFailure(api.crew.CREW_UNSUPPORTED), api.crew.CREW_UNSUPPORTED);
  assert.match(api.crew.CREW_UNSUPPORTED, /Claude or OpenCode as the Leader, or switch Crew-only OFF in Settings > Gates/);
  for (const kind of ["codex", "acp"]) assert.doesNotThrow(() => api.crew.assertCrewAdapter(kind, () => false));
});

test("OpenCode Crew-only denies ordinary edits and preserves outside-folder read approval paths", async () => {
  for (const mode of modes) {
    const rules = api.rules.opencodeRules(mode, null, true);
    assert.equal(api.rules.decideByRules(rules, "edit", ["file"]), "deny");
    assert.equal(api.rules.decideByRules(rules, "external_directory", ["folder"]), "ask");
    assert.equal(api.rules.decideByRules(rules, "future_tool", ["*"]), "deny");
    let asked = 0, reply: any;
    const handler = api.permissions.createPermissionHandler(new Set(), () => mode, () => null,
      async () => { asked++; return true; }, async (_method, _path, body) => { reply = body; },
      (error) => { throw error; }, () => true);
    await handler({ id: "edit", permission: "edit", patterns: ["file"] });
    assert.equal(reply.reply, "reject");
    assert.equal(asked, 0);
  }
});

test("OpenCode real startup and mode setter publish native restrictions and refresh at next turn", async () => {
  const originalFetch = globalThis.fetch, calls: Array<{ path: string; body: any }> = [];
  let on = true, reads = 0, stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body });
    if (path === "/event") return new Response(new ReadableStream({ start(controller) { stream = controller; } }));
    const value = path === "/mcp" ? { "tab-crew": { status: "connected" } } : path === "/session" ? { id: "session" } : {};
    return Response.json(value);
  }) as typeof fetch;
  const child: any = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  const leader = api.opencode.createOpencodeLeader(seat, dataDir,
    { onDelta() {}, onUsage() {}, onDone() {}, onError() {} }, {
      bridge: { url: "http://127.0.0.1/crew", token: "fixture" }, mode: "accept", ask: async () => true,
      spawnFn: (() => child) as any, pickPort: async () => 1234, crewOnly: () => { reads++; return on; },
    });
  try {
    await leader.setPermissionMode("bypass");
    for (const call of calls.filter(({ body }) => body?.permission)) {
      assert.equal(api.rules.decideByRules(call.body.permission, "bash", ["*"]), "deny", call.path);
    }
    assert.ok(calls.some(({ path }) => path === "/session"), "native startup policy FOUND");
    assert.ok(calls.some(({ path }) => path === "/session/session"), "native mode policy FOUND");
    const before = reads;
    on = false; assert.equal(await leader.setPermissionMode("bypass"), true);
    assert.ok(reads > before, "live setter re-read the gate");
    assert.equal(api.rules.decideByRules(calls.at(-1)!.body.permission, "bash", ["*"]), "allow");
    on = true; leader.send("turn", []);
    for (let i = 0; i < 20 && !calls.some(({ path }) => path.endsWith("prompt_async")); i++) await new Promise((resolve) => setImmediate(resolve));
    const native = calls.filter(({ body }) => body?.permission).at(-1)!;
    assert.equal(api.rules.decideByRules(native.body.permission, "task", ["*"]), "deny");
    assert.ok(calls.some(({ path }) => path.endsWith("prompt_async")), "real turn started after policy refresh");
  } finally { leader.stop(); stream?.close(); globalThis.fetch = originalFetch; }
});

test("app instructions use actual tab assignments and current gate facts", () => {
  const tab = fixedTab("instructions", dataDir, {
    leader: { cli: "claude", model: "claude-test-leader", effort: "high" },
    coder: { cli: "codex", model: "gpt-test-coder", effort: "low" },
  });
  let text = api.crew.appLeaderInstructions(tab, dataDir);
  assert.match(text, /leader: claude\/claude-test-leader \(high\)/);
  assert.match(text, /coder: codex\/gpt-test-coder \(low\)/);
  for (const { id } of GATE_CATALOG) assert.ok(text.includes(`${id}=ON`), `current gate FOUND ${id}`);
  assert.match(text, /app assignments win over personal terminal rosters/);
  assert.match(text, /unknown risk takes fuller review/);
  assert.doesNotMatch(text, new RegExp(["Boo" + "gie", "Mi" + "gz", "Sol", "Opus", "Sonnet", "CLAUDE\\.md", "AGENTS\\.md"].join("|")));
  const consequence = GATE_CATALOG.find(({ id }) => id === "crew-only")!.offConsequence;
  createGateStore(dataDir).setTabOverride(tab.id, "crew-only", false, { confirmed: true, consequence });
  text = api.crew.appLeaderInstructions(tab, dataDir);
  assert.match(text, /crew-only=OFF/);
  assert.equal(api.crew.gateFacts(defaultPolicy()).includes("crew-only=ON"), true);
});

test("every real startup, mode-change, turn and notice wiring site is FOUND", () => {
  const required: Record<string, RegExp[]> = {
    "server/leader.ts": [/buildLeaderOptions\([^\n]*crewOnly\)/, /crewOnly\(\); \/\/ Re-read policy/],
    "server/leader-codex.ts": [/assertCrewAdapter\("codex", deps.crewOnly \?\? \(\(\) => true\)\)/g],
    "server/leader-acp.ts": [/assertCrewAdapter\("acp", deps.crewOnly \?\? \(\(\) => true\)\)/g],
    "server/leader-opencode.ts": [/permission: opencodeRules\(effectiveMode\(\), deps\.vaultPath\?\.\(\), deps\.crewOnly/, /permission: opencodeRules\(effectiveMode\(next\),[^\n]*deps.crewOnly/, /createPermissionHandler\([^\n]*deps.crewOnly/, /permission: opencodeRules\(effectiveMode\(\), deps\.vaultPath\?\.\(\), \(deps\.crewOnly/],
    "server/main/leader-session.ts": [/const crewOnly = \(\) => crewOnlyOn\(dataRoot, tabId\)/, /assertCrewAdapter\(leaderKindOf\(lead.cli\), crewOnly\)/, /crewOnly: crewOnlyOn\(dataRoot, tabId\)/, /savedAsks, vaultPath\(\), crewOnly\)/, /createCodexLeader\([^\n]*crewOnly/, /createAcpLeader\([^\n]*crewOnly/, /createOpencodeLeader\([^\n]*crewOnly/],
    "server/main/leader-turn.ts": [/outgoingText = appLeaderInstructions\(fixedTab, dataRoot, taskPolicySnapshotOrUndefined\(tabId\)\)/, /if \(!crewOnlyOn\(dataRoot, tabId\)\) broadcast\([^\n]*CREW_ONLY_OFF_NOTICE/],
  };
  for (const [file, patterns] of Object.entries(required)) {
    const source = readFileSync(file, "utf8");
    for (const pattern of patterns) {
      const matches = [...source.matchAll(new RegExp(pattern.source, "g"))].map(([match]) => match);
      assert.ok(matches.length, `${file}: required call site NOT FOUND: ${pattern}`);
      if (file.endsWith("leader-codex.ts") || file.endsWith("leader-acp.ts")) assert.equal(matches.length, file.endsWith("leader-codex.ts") ? 4 : 3, `${file}: every adapter assertion`);
      console.log(`FOUND ${file}: ${matches.join(" | ")}`);
    }
  }
});
