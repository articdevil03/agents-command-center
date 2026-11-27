import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { scratchDir, importWithTempDataRoot } from "./temp-root.ts";
const { modules: { setup, state, approvalMessages } } = await importWithTempDataRoot(() => import("./pack-a-fix8-fixture.ts"));
const { createWorkRulesStore } = await import("../server/work-rules/store.ts");
const { prepareRuleProposal, applyApprovedProposal } = await import("../server/work-rules/proposals.ts");
const { denyLeaderApprovals } = await import("../server/main/approvals.ts");
const { handleMessage } = await import("../server/main/messages/index.ts");
const { workRulesState } = await import("../server/main/work-rule-messages.ts");
const rule = { title: "Owner rule", text: "Exact new text", enabled: true, positions: ["leader"] };
const answer = (f: any, allow: boolean) => {
  const card = [...state.pendingApprovals.values()].find((item) => item.tabId === f.tab.id)!;
  assert.ok(card, "explicit owner Allow/Deny card must be present");
  approvalMessages().find(([name]) => name === "answerApproval")![1](f.ws, { requestId: `answer${Date.now()}`, tabId: f.tab.id, approvalId: card.approvalId, allow });
};
test("B2 registered proposal tool always waits in Bypass and Auto-accept; Allow commits exactly the preview", async (t) => {
  const f = await setup(t), store = createWorkRulesStore(f.root);
  for (const mode of ["bypass", "accept"]) {
    state.settingsService.state.permissionModes[f.tab.id] = mode as any;
    const before = store.requireSnapshot(f.tab.id), file = join(f.root, "config/work-rules.json"), bytes = readFileSync(file);
    const call = f.tool("propose_work_rule_change", { change: { action: "add", scope: "global", revision: before.revision, rule } });
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(readFileSync(file), bytes, "proposal must not apply without owner Allow");
    const card = [...state.pendingApprovals.values()][0];
    assert.equal(card.tool, "work-rule-change"); assert.match(card.summary, /Before:/); assert.match(card.summary, /After:/); assert.match(card.summary, /Exact new text/);
    answer(f, true); const result = await call;
    assert.equal(result.revision, before.revision + 1);
    const { id: _, ...saved } = store.requireSnapshot(f.tab.id).rules.at(-1)!;
    assert.deepEqual(saved, rule);
  }
});
test("B2 Deny, Stop, replaced Leader, changed scope and stale revision never write proposal bytes", async (t) => {
  const f = await setup(t), store = createWorkRulesStore(f.root); store.read();
  const file = join(f.root, "config/work-rules.json");
  for (const cause of ["deny", "stop", "instance", "scope", "stale"]) {
    const rev = store.requireSnapshot(f.tab.id).revision, original = readFileSync(file);
    const call = f.tool("propose_work_rule_change", { change: { action: "add", scope: "global", revision: rev, rule } });
    const rejection = assert.rejects(call, /denied|changed|Stale/i);
    await new Promise((done) => setImmediate(done));
    const instance = state.leaderInstances.get(f.tab.id)!;
    if (cause === "deny") { state.activeLeaderTurns.add(f.tab.id); answer(f, false); assert.equal(state.leaderActivity.get(f.tab.id), "The user denied this action"); state.activeLeaderTurns.delete(f.tab.id); }
    if (cause === "stop") denyLeaderApprovals(f.tab.id, instance);
    if (cause === "instance") { state.leaderInstances.set(f.tab.id, {}); [...state.pendingApprovals.values()][0].settle(true); }
    if (cause === "scope") { const raw = JSON.parse(original.toString()); raw.global[0].text += " changed"; writeFileSync(file, JSON.stringify(raw)); answer(f, true); }
    if (cause === "stale") { store.setEnabled(rev, "default-risk", false); answer(f, true); }
    const boundary = readFileSync(file); await rejection;
    assert.deepEqual(readFileSync(file), boundary, `${cause}: proposal must leave bytes unchanged`);
    state.leaderInstances.set(f.tab.id, instance); writeFileSync(file, original);
  }
});
test("B2 restart has no reusable pending proposal; wrong instance/tab and forbidden controls are refused", () => {
  const root = scratchDir(), store = createWorkRulesStore(root), instance = {}, read = store.read(); assert.ok(read.available);
  const change = { action: "enabled", scope: "global", revision: 1, ruleId: "default-risk", enabled: false };
  const proposal = prepareRuleProposal(root, "tab", instance, change), file = join(root, "config/work-rules.json"), bytes = readFileSync(file);
  for (const current of [{ tabId: "other", instance }, { tabId: "tab", instance: {} }]) assert.throws(() => applyApprovedProposal(root, proposal, current, true), /instance or tab/);
  assert.throws(() => applyApprovedProposal(root, proposal, { tabId: "tab", instance }, false), /denied/);
  for (const extra of [{ gateId: "pass-audit" }, { permissionMode: "bypass" }, { rule: { ...rule, permissionMode: "bypass" } }]) assert.throws(() => prepareRuleProposal(root, "tab", instance, { ...change, ...extra }));
  assert.equal(createWorkRulesStore(root).requireSnapshot("tab").revision, 1);
  assert.deepEqual(readFileSync(file), bytes);
});
test("B2 page dispatcher applies every action, answers fresh lists and rejects stale and unauthenticated requests", async (t) => {
  const f = await setup(t), store = createWorkRulesStore(f.root); store.read();
  let seq = 0;
  const send = async (type: string, extra: any = {}, ws = f.ws) => { const requestId = `rules${++seq}`; await handleMessage(ws, JSON.stringify({ type, requestId, tabId: f.tab.id, ...extra })); return [...f.replies].reverse().find((reply) => reply.requestId === requestId); };
  assert.equal((await send("getWorkRules")).inherited, true);
  const write = (type: string, extra: any = {}, scope = "global") => send(type, { revision: store.requireSnapshot(f.tab.id).revision, scope, ...extra });
  assert.equal((await write("addWorkRule", { rule })).available, true);
  const ruleId = store.requireSnapshot(f.tab.id).rules.at(-1)!.id;
  assert.equal((await write("editWorkRule", { ruleId, rule: { ...rule, text: "Edited" } })).effective.at(-1).text, "Edited");
  assert.equal((await write("setWorkRuleEnabled", { ruleId, enabled: false })).effective.at(-1).enabled, false);
  assert.equal((await write("deleteWorkRule", { ruleId })).effective.some((r: any) => r.id === ruleId), false);
  assert.deepEqual((await write("setTabWorkRules", { rules: [] }, "tab")).effective, []);
  assert.equal((await write("clearTabWorkRules", {}, "tab")).inherited, true);
  assert.equal((await write("resetWorkRules")).global.length, 6);
  const file = join(f.root, "config/work-rules.json"), bytes = readFileSync(file);
  assert.match((await send("resetWorkRules", { revision: 1, scope: "global" })).message, /Stale/);
  const other: any = { send: (raw: string) => f.replies.push(JSON.parse(raw)) };
  assert.match((await send("resetWorkRules", { revision: 8, scope: "global" }, other)).message, /authenticated/);
  state.setSelectedTabId("another"); assert.match((await write("resetWorkRules")).message, /Select this tab/); state.setSelectedTabId(f.tab.id);
  assert.deepEqual(readFileSync(file), bytes);
  assert.equal(workRulesState(f.tab.id).available, true);
  await handleMessage(f.ws, JSON.stringify({ type: "resetWorkRules", requestId: "wizardGlobal", scope: "global", revision: store.requireSnapshot(f.tab.id).revision }));
  assert.equal(f.replies.find((reply) => reply.requestId === "wizardGlobal").available, true, "wizard can edit defaults before it has a tab");
});

test("B2 an unauthenticated approval answer cannot Allow a proposal; server Stop retires the card", async (t) => {
  const f = await setup(t), store = createWorkRulesStore(f.root); store.read();
  const bytes = readFileSync(join(f.root, "config/work-rules.json"));
  const call = f.tool("propose_work_rule_change", { change: { action: "reset", scope: "global", revision: 1 } });
  const refused = assert.rejects(call, /denied|changed/);
  await new Promise((done) => setImmediate(done));
  const card = [...state.pendingApprovals.values()][0]; assert.ok(card);
  const replies: any[] = [], rogue: any = { send: (raw: string) => replies.push(JSON.parse(raw)) };
  await handleMessage(rogue, JSON.stringify({ type: "answerApproval", requestId: "rogueAnswer", tabId: f.tab.id, approvalId: card.approvalId, allow: true }));
  assert.match(replies[0].message, /authenticated/); assert.equal(state.pendingApprovals.has(card.approvalId), true);
  const { stopLeaderSession } = await import("../server/main/leader-session.ts"); stopLeaderSession(f.tab.id, true);
  await refused;
  assert.equal(state.pendingApprovals.has(card.approvalId), false);
  await handleMessage(f.ws, JSON.stringify({ type: "answerApproval", requestId: "retiredAnswer", tabId: f.tab.id, approvalId: card.approvalId, allow: true }));
  assert.match(f.replies.find((reply) => reply.requestId === "retiredAnswer").message, /no longer available/);
  assert.deepEqual(readFileSync(join(f.root, "config/work-rules.json")), bytes);
});

test("B2 a large valid rule list is shown in full by the existing approval card", async (t) => {
  const f = await setup(t), store = createWorkRulesStore(f.root); store.read();
  for (let index = 0; index < 12; index++) store.add(store.requireSnapshot(f.tab.id).revision, { ...rule, title: `Rule ${index}`, text: `START-${index}-` + "x".repeat(1400) + `-END-${index}` });
  const revision = store.requireSnapshot(f.tab.id).revision;
  const call = f.tool("propose_work_rule_change", { change: { action: "reset", scope: "global", revision } });
  const refused = assert.rejects(call, /denied/);
  await new Promise((done) => setImmediate(done));
  const card = [...state.pendingApprovals.values()][0]; assert.ok(card);
  assert.ok(card.summary.length > 20000, "large preview must not be clipped by the generic card budget");
  assert.match(card.summary, /START-11-/); assert.match(card.summary, /-END-11/); assert.match(card.summary, /After:/);
  answer(f, false); await refused; assert.equal(store.requireSnapshot(f.tab.id).revision, revision);
});

test("B2 removing the rules file while a card is open never reseeds it on Allow or Deny", async (t) => {
  const f = await setup(t), store = createWorkRulesStore(f.root); store.read();
  const file = join(f.root, "config/work-rules.json"), bytes = readFileSync(file);
  for (const allow of [false, true]) {
    const call = f.tool("propose_work_rule_change", { change: { action: "reset", scope: "global", revision: 1 } });
    const refused = assert.rejects(call, /denied|scope changed|unavailable/);
    await new Promise((done) => setImmediate(done));
    unlinkSync(file); answer(f, allow); await refused;
    assert.equal(existsSync(file), false, "approval and state broadcasts must not recreate missing rule bytes");
    writeFileSync(file, bytes);
  }
});

test("B2 proposal reads keep task standing rules and current editable revision; forbidden controls never reach a card", async (t) => {
  const f = await setup(t), file = join(f.root, "config/work-rules.json"), before = readFileSync(file);
  const current = await f.tool("propose_work_rule_change");
  assert.equal(current.revision, 1); assert.equal(current.inherited, true); assert.equal(current.global.length, 6);
  assert.equal(state.pendingApprovals.size, 0); assert.deepEqual(readFileSync(file), before);
  for (const field of ["gateId", "permissionMode"]) {
    await assert.rejects(() => f.tool("propose_work_rule_change", { change: { action: "reset", scope: "global", revision: current.revision, [field]: "bypass" } }), /keys/);
    assert.equal(state.pendingApprovals.size, 0); assert.deepEqual(readFileSync(file), before);
  }
  const call = f.tool("propose_work_rule_change", { change: { action: "enabled", scope: "global", revision: current.revision, ruleId: current.global[0].id, enabled: false } });
  await new Promise((done) => setImmediate(done)); answer(f, true);
  assert.equal((await call).revision, 2);
  const updated = await f.tool("propose_work_rule_change", { change: null });
  assert.equal(updated.global[0].enabled, true, "active Leader reads the task snapshot, not the edited live flag"); assert.equal(updated.revision, 2);
  assert.equal(createWorkRulesStore(f.root).requireSnapshot(f.tab.id).rules[0].enabled, false, "approved edit is saved for future tasks");
  assert.equal(f.get().rulesSnapshot!.rules[0].enabled, true, "existing worker snapshots stay unchanged");
});

test("B2 preview equals committed editable bytes for every proposal action and scope", async (t) => {
  const f = await setup(t), store = createWorkRulesStore(f.root); store.read();
  const display = (rules: any[]) => JSON.stringify(rules.map(({ id: _, ...rule }) => rule), null, 2);
  for (const scope of ["global", "tab"] as const) for (const action of ["add", "edit", "enabled", "delete", "reset", "setTab", "clearTab"] as const) {
    if (scope === "global" && ["setTab", "clearTab"].includes(action)) continue;
    for (const enabled of action === "enabled" ? [false, true] : [true]) {
      const revision = () => store.requireSnapshot(f.tab.id).revision;
      store.edit(revision(), "default-risk", { ...rule, text: "Custom global inheritance" });
      if (scope === "tab") store.edit(revision(), "default-risk", { ...rule, text: "Tab override before" }, f.tab.id);
      const before = store.read(scope === "tab" ? f.tab.id : undefined); assert.ok(before.available);
      const change = { action, scope, revision: revision(),
        ...(["edit", "enabled", "delete"].includes(action) ? { ruleId: before.snapshot.rules[0].id } : {}),
        ...(["add", "edit"].includes(action) ? { rule } : {}),
        ...(action === "enabled" ? { enabled } : {}),
        ...(action === "setTab" ? { rules: before.settings.global.slice(0, 2) } : {}) };
      const call = f.tool("propose_work_rule_change", { change });
      await new Promise((done) => setImmediate(done));
      const card = [...state.pendingApprovals.values()][0]; assert.ok(card, scope + "/" + action);
      const [shownBefore, shownAfter] = card.summary.split("Before:\n")[1].split("\n\nAfter:\n");
      assert.equal(shownBefore, display(before.snapshot.rules), "exact before: " + scope + "/" + action);
      answer(f, true); await call;
      const saved = store.read(scope === "tab" ? f.tab.id : undefined); assert.ok(saved.available);
      assert.equal(display(saved.snapshot.rules), shownAfter, "preview equals commit: " + scope + "/" + action);
      store.reset(revision()); store.clearTabOverride(revision(), f.tab.id);
    }
  }
});

test("B2 a second rule proposal waits for the open rule change to be answered", async (t) => {
  const f = await setup(t), change = { action: "reset", scope: "global", revision: 1 };
  const first = f.tool("propose_work_rule_change", { change });
  const denied = assert.rejects(first, /denied/);
  await new Promise((done) => setImmediate(done));
  await assert.rejects(f.tool("propose_work_rule_change", { change }), { message: "Answer the open rule change first." });
  assert.equal(state.pendingApprovals.size, 1); answer(f, false); await denied;
});

test("B2 denying a worker approval while the Leader is idle sets no Leader label", async (t) => {
  const f = await setup(t);
  const { fakeCliOnPath } = await import("./temp-root.ts"); fakeCliOnPath();
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const { runSeat, isRunning } = await import("../server/runner.ts");
  const child: any = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
  const runId = "worker-denial", run: any = { runId, tabId: f.tab.id, seatKey: f.tab.id + ".coder", slotId: "coder", name: "Coder", cli: "codex", model: "gpt-6.1-sol", effort: "low", folder: f.project, canWrite: true, startedAt: Date.now() };
  const result = runSeat(run, "worker brief", { onOutput() {}, onStatus() {} }, (() => child) as any);
  assert.equal(result.ok, true); assert.equal(isRunning(runId), true);
  state.runContexts.set(runId, { tabId: f.tab.id, slot: "coder", run } as any);
  state.activeLeaderTurns.delete(f.tab.id); state.leaderActivity.delete(f.tab.id);
  const { askApproval } = await import("../server/main/approvals.ts");
  try {
    const waiting = askApproval(f.tab.id, { kind: "seat", runId, slot: "coder" }, "Write", { file_path: "a.txt", content: "change" });
    assert.doesNotThrow(() => answer(f, false), "a live worker approval must not require a Leader origin"); assert.equal(await waiting, false);
    assert.equal(state.leaderActivity.has(f.tab.id), false, "idle Leader must not receive the worker denial label");
  } finally {
    for (const card of state.pendingApprovals.values()) if (card.origin.kind === "seat" && card.origin.runId === runId) card.settle(false);
    child.exitCode = 0; child.stdout.end(); child.stderr.end(); child.emit("exit", 0); child.emit("close", 0);
    state.runContexts.delete(runId);
    for (let attempt = 0; attempt < 100 && isRunning(runId); attempt++) await new Promise((done) => setTimeout(done, 10));
    assert.equal(isRunning(runId), false, "fake worker ended");
  }
});
