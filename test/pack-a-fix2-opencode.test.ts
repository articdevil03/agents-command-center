import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { importWithTempDataRoot } from "./temp-root.ts";
const { dataDir, modules: api } = await importWithTempDataRoot(async () => ({
  opencode: await import("../server/leader-opencode.ts"), rules: await import("../server/leader-opencode/rules.ts"),
}));
const seat = { model: "fake", effort: "medium" };
const callbacks = { onDelta() {}, onDone() {}, onUsage() {}, onError() {} };

// Every session-rules body the Leader sends, in order: create, mode change, per-turn PATCH. Fakes only at the far boundary (fetch).
async function rulesSent(savedAsks: boolean): Promise<{ create: any; mode: any; turn: any }> {
  const fetch = globalThis.fetch, calls: { method: string; endpoint: string; rules: any }[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const endpoint = new URL(url).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (body.permission) calls.push({ method: String(init.method), endpoint, rules: body.permission });
    if (endpoint === "/event") return new Response(new ReadableStream({ start(controller) { stream = controller; } }));
    return Response.json(endpoint === "/mcp" ? { "tab-crew": { status: "connected" } } : endpoint === "/session" ? { id: "session" } : {});
  }) as typeof fetch;
  const child: any = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  const leader = api.opencode.createOpencodeLeader(seat, dataDir, callbacks, {
    bridge: { url: "http://127.0.0.1/crew", token: "fixture" }, mode: "bypass", ask: async () => true, crewOnly: () => false, savedAsks: () => savedAsks,
    spawnFn: (() => child) as any, pickPort: async () => 1234,
  });
  try {
    assert.equal(await leader.setPermissionMode("bypass"), true);
    leader.send("turn", []);
    for (let i = 0; i < 40 && calls.length < 3; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls.map((call) => `${call.method} ${call.endpoint}`), ["POST /session", "PATCH /session/session", "PATCH /session/session"], "create, mode change and per-turn rules all published, in order");
    return { create: calls[0].rules, mode: calls[1].rules, turn: calls[2].rules };
  } finally { leader.stop(); stream?.close(); globalThis.fetch = fetch; }
}

test("F3 saved asks: session create, mode change and per-turn rules all ask", async () => {
  const sent = await rulesSent(true);
  for (const site of ["create", "mode", "turn"] as const) assert.equal(api.rules.decideByRules(sent[site], "bash", ["echo hi"]), "ask", `${site} rules follow the saved ask`);
});
test("F3 saved asks OFF: session create, mode change and per-turn rules all carry the bypass rules", async () => {
  const sent = await rulesSent(false);
  for (const site of ["create", "mode", "turn"] as const) assert.equal(api.rules.decideByRules(sent[site], "bash", ["echo hi"]), "allow", `${site} rules are the bypass rules`);
});
