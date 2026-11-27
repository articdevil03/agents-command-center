import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setup, state, turns, settingsMessages, approvalMessages, askLeaderApproval, fixedTaskMessages } from "./pack-a-fix8-fixture.ts";
const tick = () => new Promise<void>((ok) => setImmediate(ok));

test("M1 real answer handler honours Plan transitions and reads, refuses only saved Plan writes visibly", async (t) => {
  const f = await setup(t), answer = new Map(approvalMessages()).get("answerApproval")!;
  const leader = state.leaders.get("tab1")!;
  leader.getPermissionMode = () => "plan";
  let sequence = 0;
  const card = (tool: string) => {
    const promise = askLeaderApproval("tab1", f.actor.instance, tool, {});
    const item = [...state.pendingApprovals.values()][0]; assert.ok(item, "real pending card FOUND");
    return { promise, allow: () => answer(f.ws, { type: "answerApproval", requestId: `m1-${++sequence}`, tabId: "tab1", approvalId: item.approvalId, allow: true }) };
  };
  const setMode = async (mode: string) => state.settingsService.setPermissionMode("tab1", `saved-${++sequence}`, mode, undefined, async () => true, () => false);
  await setMode("ask");
  for (const tool of ["EnterPlanMode", "ExitPlanMode", "Write"]) {
    const pending = card(tool); assert.doesNotThrow(pending.allow, `${tool}: Ask card must remain answerable`); assert.equal(await pending.promise, true, `${tool}: Ask ignores observed live Plan`);
  }
  const old = card("Edit"); await setMode("plan");
  old.allow();
  assert.ok(f.replies.some((r) => r.action === "answerApproval" && r.type === "error" && /Plan only refused this change/.test(r.message)), "old edit card has a tagged visible refusal");
  assert.equal(await old.promise, false, "saved Plan never authorizes the old edit");
  for (const tool of ["WebFetch", "WebSearch", "Read", "EnterPlanMode", "ExitPlanMode"]) {
    const pending = card(tool); assert.doesNotThrow(pending.allow, `${tool}: Plan read or mode card must remain answerable`); assert.equal(await pending.promise, true, `${tool}: Plan permits the card`);
  }
  const fresh = card("Write"); fresh.allow();
  assert.ok(f.replies.some((r) => r.requestId === `m1-${sequence}` && r.action === "answerApproval" && /Plan only refused this change/.test(r.message)), "new write card has a tagged visible refusal");
  assert.equal(await fresh.promise, false, "saved Plan never authorizes a new write");
  await setMode("ask");
  const beforeChange = card("Write"), read = card("WebFetch");
  // Both cards exist at once; select each actual id rather than the first pending card.
  const cards = [...state.pendingApprovals.values()];
  assert.equal(cards.length, 2);
  new Map(settingsMessages()).get("setPermissionMode")!(f.ws, { type: "setPermissionMode", tabId: "tab1", requestId: "m1-live-plan", mode: "plan" });
  for (let n = 0; n < 200 && !f.replies.some((r) => r.requestId === "m1-live-plan"); n++) await tick();
  assert.equal(await beforeChange.promise, false, "real mode change denies pending write");
  assert.ok(f.replies.some((r) => r.type === "error" && /Plan only refused pending/.test(r.message)), "owner sees why old card was denied");
  assert.equal(state.pendingApprovals.size, 1, "mode change preserves read card");
  answer(f.ws, { type: "answerApproval", requestId: "m1-read-after", tabId: "tab1", approvalId: cards[1].approvalId, allow: true });
  assert.equal(await read.promise, true);
});

test("M2 real Codex open turn refuses mode change without stopping; capable OpenCode accepts pending Plan", async (t) => {
  const f = await setup(t), modes = new Map(settingsMessages());
  await state.settingsService.setPermissionMode("tab1", "m2-ask", "ask", undefined, async () => true, () => false);
  const turn = turns.sendLeaderTurn("tab1", "hold this turn");
  for (let n = 0; n < 200 && f.peers[0].starts.length < 2; n++) await tick();
  const leader = state.leaders.get("tab1")!;
  assert.equal(leader.modeLocked?.(), true, "real Codex turn is open");
  const pending = askLeaderApproval("tab1", f.actor.instance, "Write", {});
  let seq = 0;
  const change = async () => {
    const requestId = `m2-${++seq}`;
    modes.get("setPermissionMode")!(f.ws, { type: "setPermissionMode", requestId, tabId: "tab1", mode: "plan" });
    for (let n = 0; n < 200 && !f.replies.some((r) => r.requestId === requestId); n++) await tick();
    const reply = f.replies.find((r) => r.requestId === requestId); assert.ok(reply, "mode result FOUND"); return reply;
  };
  assert.match(JSON.stringify(await change()), /Finish or stop .*current turn first/);
  assert.equal(leader.isDead(), false, "Codex chat stays running");
  assert.equal(state.settingsService.permissionMode("tab1"), "ask", "saved mode unchanged");
  assert.equal(state.pendingApprovals.size, 1, "refusal leaves card answerable");
  f.peers[0].complete(); assert.equal(await turn, true);
  const originalFetch = globalThis.fetch;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const patches: any[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const endpoint = new URL(url).pathname;
    if (init?.method === "PATCH") patches.push(JSON.parse(String(init.body)));
    if (endpoint === "/event") return new Response(new ReadableStream({ start(controller) { stream = controller; } }));
    return Response.json(endpoint === "/mcp" ? { "tab-crew": { status: "connected" } } : endpoint === "/session" ? { id: "session" } : {});
  }) as typeof fetch;
  const { createOpencodeLeader } = await import("../server/leader-opencode.ts");
  const child: any = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  const opencode = createOpencodeLeader({ model: "fake/model" }, f.project, { onDelta() {}, onDone() {}, onUsage() {}, onError: assert.fail }, {
    bridge: { url: "http://127.0.0.1/crew", token: "fixture" }, mode: "ask", crewOnly: () => false,
    ask: (tool, input) => askLeaderApproval("tab1", f.actor.instance, tool, input), spawnFn: (() => child) as any, pickPort: async () => 1234,
  });
  state.leaders.set("tab1", opencode);
  try {
    opencode.send("open turn", []); assert.equal(opencode.modeLocked?.(), true);
    assert.equal((await change()).type, "actionResult", "OpenCode pending-card Plan change must bypass its lock");
    assert.equal(await pending, false, "capable locked leader's pending card denied");
    assert.equal(state.settingsService.permissionMode("tab1"), "plan");
    assert.equal(opencode.getPermissionMode(), "plan"); assert.equal(opencode.isDead(), false);
    assert.ok(patches.some((patch) => patch.permission.some((rule: any) => rule.permission === "edit" && rule.action === "deny")), "real OpenCode publishes Plan rules");
  } finally { opencode.stop(); stream?.close(); globalThis.fetch = originalFetch; child.stdout.destroy(); child.stderr.destroy(); }
});

test("M4 a new approval under a new policy notifies once even with identical plan and rough", async (t) => {
  const f = await setup(t, { visibleWork: true }), handlers = new Map(fixedTaskMessages());
  const { GATE_CATALOG } = await import("../server/workflow-gates/catalog.ts");
  let sequence = 0, expectedTurns = 1;
  const approve = (kind: "plan" | "rough") => {
    const type = kind === "plan" ? "approveFixedPlan" : "approveFixedRough";
    handlers.get(type)!(f.ws, { type, ...f.expected(`m4-${++sequence}`), ...(kind === "rough" ? { roughRevision: f.get().roughRevision } : {}) });
  };
  const delivered = async () => {
    expectedTurns++;
    for (let n = 0; n < 200 && f.peers[0].starts.length < expectedTurns; n++) await tick();
    assert.equal(f.peers[0].starts.length, expectedTurns, "each new approval delivers a notice turn");
    f.peers[0].complete(); for (let n = 0; n < 200 && state.activeLeaderTurns.has("tab1"); n++) await tick();
  };
  approve("plan"); await delivered(); approve("plan");
  assert.equal(f.peers[0].starts.length, expectedTurns, "double click sends no duplicate");
  f.run("rough"); f.run("visualCheck"); f.run("inspect"); approve("rough"); await delivered();
  const before = f.get();
  f.store.changeTabPolicy(f.expected(), "leader-inspection", false, { confirmed: true,
    consequence: GATE_CATALOG.find((gate) => gate.id === "leader-inspection")!.offConsequence }, f.actors.owner);
  assert.equal(f.get().planDigest, before.planDigest); assert.equal(f.get().roughRevision, before.roughRevision);
  approve("plan"); await delivered(); approve("plan"); assert.equal(f.peers[0].starts.length, expectedTurns);
  // Gate changes require a newly verified rough stage even when its file digest is unchanged.
  f.run("rough"); approve("rough"); await delivered(); approve("rough");
  assert.equal(f.peers[0].starts.length, expectedTurns);
  // A new plan under the same policy may produce the same file revision too.
  f.apply({ type: "plan", plan: { ...f.plan, scope: "Another approved scope" } }, f.actors.planner);
  approve("plan"); await delivered(); f.run("rough"); approve("rough"); await delivered();
  approve("rough"); assert.equal(f.peers[0].starts.length, expectedTurns);
  assert.match(f.replies.at(-2)?.approvalNotice ?? JSON.stringify(f.replies), /already saved/);
});

