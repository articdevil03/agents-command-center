import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { importWithTempDataRoot } from "./temp-root.ts";
const { dataDir, modules: api } = await importWithTempDataRoot(async () => ({
  codex: await import("../server/leader-codex.ts"), acp: await import("../server/leader-acp.ts"),
  claude: await import("../server/leader.ts"), permissions: await import("../server/leader-opencode/permission-handler.ts"),
  opencode: await import("../server/leader-opencode.ts"), rules: await import("../server/leader-opencode/rules.ts"),
}));
const seat = { model: "fake", effort: "medium" };
const callbacks = { onDelta() {}, onDone() {}, onUsage() {}, onError() {} };
for (const mode of ["plan", "bypass", "accept"] as const) test("questions keep the question remedy with Crew-only ON: " + mode, async () => {
  const opts = api.claude.buildLeaderOptions(seat, dataDir, null, undefined, mode);
  const context = { signal: new AbortController().signal, toolUseID: "q" };
  const answer: any = await opts.canUseTool!("AskUserQuestion", {}, context);
  assert.match(answer.message, /Questions cannot be answered here/);
  const hooked: any = await opts.hooks!.PreToolUse![0].hooks[0]({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: {}, permission_mode: mode === "bypass" ? "bypassPermissions" : mode, session_id: "s", cwd: dataDir, tool_use_id: "q", transcript_path: "unused" } as any, "q", context);
  assert.match(hooked.hookSpecificOutput.permissionDecisionReason, /Questions cannot be answered here/);
});
test("OpenCode factory without reader restricts startup, mode and turn rules", async () => {
  const fetch = globalThis.fetch, calls: any[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const endpoint = new URL(url).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (body.permission) calls.push(body.permission);
    if (endpoint === "/event") return new Response(new ReadableStream({ start(controller) { stream = controller; } }));
    return Response.json(endpoint === "/mcp" ? { "tab-crew": { status: "connected" } } : endpoint === "/session" ? { id: "session" } : {});
  }) as typeof fetch;
  const child: any = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  const leader = api.opencode.createOpencodeLeader(seat, dataDir, callbacks, {
    bridge: { url: "http://127.0.0.1/crew", token: "fixture" }, mode: "bypass", ask: async () => true,
    spawnFn: (() => child) as any, pickPort: async () => 1234,
  });
  try {
    assert.equal(await leader.setPermissionMode("bypass"), true);
    leader.send("turn", []);
    for (let i = 0; i < 20 && calls.length < 3; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.length, 3, "startup, mode and turn rules all published");
    for (const rules of calls) assert.equal(api.rules.decideByRules(rules, "bash", ["*"]), "deny");
  } finally { leader.stop(); stream?.close(); globalThis.fetch = fetch; }
});
test("missing readers fail closed in Leader factories and permission callback", async () => {
  const spawnFn: any = () => { throw Error("unexpected spawn"); };
  assert.throws(() => api.codex.createCodexLeader(seat, dataDir, callbacks, { tools: [], mode: "bypass", ask: async () => true, spawnFn }), /Crew-only is ON/);
  assert.throws(() => api.acp.createAcpLeader(seat, dataDir, callbacks, { cli: { name: "fake", program: "fake", args: [] }, spawnFn }), /Crew-only is ON/);
  let reply: any;
  const handler = api.permissions.createPermissionHandler(new Set(), () => "bypass", () => null, async () => true,
    async (_method, _path, body) => { reply = body; }, (error) => { throw error; });
  await handler({ id: "shell", permission: "bash" });
  assert.equal(reply.reply, "reject");
});
for (const site of ["ready", "send", "mode"] as const) test("Codex rechecks a flipped reader at " + site, async () => {
  const stdout = new PassThrough(), stderr = new PassThrough(), requests: any[] = [], errors: string[] = [];
  let on = false, releaseInitialize: (() => void) | undefined;
  const child: any = Object.assign(new EventEmitter(), { stdout, stderr, exitCode: null, signalCode: null });
  child.stdin = new Writable({ write(chunk, _encoding, done) {
    for (const line of String(chunk).trim().split("\n")) {
      const request = JSON.parse(line); requests.push(request);
      if (!request.id) continue;
      const answer = () => stdout.write(JSON.stringify({ id: request.id, result: request.method === "thread/start" ? { thread: { id: "t" } } : { turn: { id: "u" } } }) + "\n");
      if (request.method === "initialize" && site === "ready") releaseInitialize = answer;
      else queueMicrotask(answer);
    }
    done();
  } });
  const leader = api.codex.createCodexLeader(seat, dataDir, { ...callbacks, onError: (error) => errors.push(error) },
    { tools: [], mode: "bypass", ask: async () => true, spawnFn: (() => child) as any, crewOnly: () => on, startTimeoutMs: 1000 });
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  try {
    if (site === "ready") { on = true; releaseInitialize!(); await tick(); await tick(); assert.equal(requests.some((r) => r.method === "thread/start"), false); assert.ok(errors.length); }
    else {
      await tick(); await tick(); assert.ok(requests.some((r) => r.method === "thread/start"), "thread handshake completed"); on = true;
      if (site === "mode") assert.throws(() => leader.setPermissionMode("accept"), /Crew-only is ON/);
      else { leader.send("new turn", []); await tick(); await tick(); assert.equal(requests.some((r) => r.method === "turn/start"), false); assert.ok(errors.length, "send refused"); }
    }
  } finally { leader.stop(); child.stdin.destroy(); stdout.destroy(); stderr.destroy(); }
});
