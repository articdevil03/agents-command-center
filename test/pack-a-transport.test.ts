import "./pack-b-isolation.ts";
import { createGateStore } from "../server/workflow-gates/store.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { fixedServer as startFixedServer, modules, plan } from "./fixed-crew-execution-helpers.ts";
import { fixedLeaderSpecs } from "../server/main/fixed-task-tools.ts";
import { leaderToolJsonSchema } from "../server/leader-tools.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";

// This fixture exercises Codex workflow behavior, which now requires an explicit Crew-only OFF choice.
function fixedServer(options: Parameters<typeof startFixedServer>[0] = {}) {
  return startFixedServer({ ...options, extra(paths) {
    createGateStore(paths.data).setGlobalDefault("crew-only", false, { confirmed: true,
      consequence: GATE_CATALOG.find(({ id }) => id === "crew-only")!.offConsequence });
    options.extra?.(paths);
  } });
}

// Native process tracking is required here: the older injected tracker has no receipt directory.
test("A4 real registered transport accepts expected:null and publishes the first approval card", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true, secondTab: true });
  try {
    f.worker({ plan: plan() });
    const launched = await f.tool("begin_planning", { expected: null, brief: "Return the first plan" });
    assert.equal(launched.ok, true, launched.text);
    await f.ended(launched.value.runId);
    const snapshot = f.journal();
    assert.equal(snapshot.executions[0].taskId, null); assert.equal(snapshot.executions[0].planVersion, 0);
    assert.equal(snapshot.executions[0].status, "done", JSON.stringify(snapshot));
    for (const args of [
      { expected: { taskId: "wrong", planVersion: 1, recordRevision: 1 }, runId: launched.value.runId },
      { expected: null, runId: "wrong-run" },
      { expected: { taskId: "wrong", planVersion: 0, recordRevision: 0 }, runId: launched.value.runId },
    ]) {
      const refused = await f.tool("accept_planner_report", args);
      assert.equal(refused.ok, false, refused.text); assert.equal(f.task(), null);
      assert.deepEqual(f.journal(), snapshot, "refusal changes no journal facts");
    }
    const foreign = await f.tool("accept_planner_report", { expected: null, runId: launched.value.runId }, "fixed-second");
    assert.equal(foreign.ok, false, foreign.text); assert.equal(f.task(), null);
    const accepted = await f.tool("accept_planner_report", { expected: null, runId: launched.value.runId });
    assert.equal(accepted.ok, true, accepted.text);
    assert.equal(accepted.value.planVersion, 1); assert.equal(accepted.value.recordRevision, 1);
    assert.equal(accepted.value.stage, "planned"); assert.equal(accepted.value.ownerScopeApproval, null);
    assert.equal(f.c.tab("fixed").fixedTask.stage, "planned");
    const replay = await f.tool("accept_planner_report", { expected: null, runId: launched.value.runId });
    assert.equal(replay.ok, false); assert.deepEqual(f.task(), accepted.value);
  } finally { await f.close(); }
});

test("A4 schema preserves null and positive saved-task versions; a replaced Leader cannot accept", async () => {
  const instance = {}, specs = fixedLeaderSpecs("fixed", instance), spec = specs.find((entry) => entry.name === "accept_planner_report")!;
  assert.ok(leaderToolJsonSchema(spec).properties);
  assert.equal(z.object(spec.shape).safeParse({ expected: null, runId: "run" }).success, true);
  assert.equal(z.object(spec.shape).safeParse({ expected: { taskId: "task", planVersion: 0, recordRevision: 0 }, runId: "run" }).success, false);
  modules.state.leaderInstances.set("fixed", {});
  await assert.rejects(spec.handler({ expected: null, runId: "run" }), /current leader/);
});

test("A4 malformed Plan field errors reach the real Leader tool result", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true });
  try {
    const invalid = plan() as any; delete invalid.flagReasons;
    f.worker({ plan: invalid });
    const start = await f.tool("begin_planning", { expected: null, brief: "Plan" }); assert.equal(start.ok, true, start.text);
    await f.ended(start.value.runId);
    const result = await f.tool("accept_planner_report", { expected: null, runId: start.value.runId });
    assert.equal(result.ok, false); assert.match(result.text, /plan.flagReasons: required field missing/); assert.equal(f.task(), null);
  } finally { await f.close(); }
});

test("A4 gate messages confirm OFF, refuse running edits, publish badges and invalidate stale Planner policy", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true });
  try {
    let seq = 0;
    const message = async (type: string, extra: any = {}) => {
      const requestId = `gates-${++seq}`, before = f.c.messages.length;
      f.c.send({ type, requestId, tabId: "fixed", ...extra });
      return f.c.wait(() => f.c.messages.slice(before).find((entry) => entry.requestId === requestId), type);
    };
    const initial = await message("getWorkflowGates"); assert.equal(initial.type, "workflowGates"); assert.deepEqual(initial.offGates, ["crew-only"]);
    const choice = { gateId: "ordinary-review", enabled: false, revision: initial.revision, expected: null };
    assert.equal((await message("setTabGateOverride", choice)).type, "error");
    const confirmation = { confirmed: true, consequence: GATE_CATALOG.find((gate) => gate.id === "ordinary-review")!.offConsequence };
    const changed = await message("setTabGateOverride", { ...choice, confirmation });
    assert.equal(changed.type, "workflowGates"); assert.deepEqual(changed.offGates, ["ordinary-review", "crew-only"]);
    assert.deepEqual(f.c.tab("fixed").offGates, ["ordinary-review", "crew-only"]);
    f.worker({ plan: plan(), delay: 500 });
    const launched = await f.tool("begin_planning", { expected: null, brief: "Plan" }); assert.equal(launched.ok, true, launched.text);
    const refused = await message("setTabGateOverride", { ...choice, revision: changed.revision, enabled: null });
    assert.equal(refused.type, "error"); assert.match(refused.message, /running work/);
    assert.equal(createGateStore(f.server.data).read("fixed").settings!.tabs.fixed["ordinary-review"], false);
    const globalRefused = await message("setGlobalGateDefault", { gateId: "checkpoint", enabled: true, revision: changed.revision });
    assert.equal(globalRefused.type, "error"); assert.match(globalRefused.message, /running work/);
    await f.ended(launched.value.runId);
    const wrongReset = await message("setTabGateOverride", { ...choice, revision: changed.revision, enabled: null, tabId: "wrong" });
    assert.equal(wrongReset.type, "error");
    assert.equal(createGateStore(f.server.data).read("fixed").policy.revision, changed.revision);
    const reset = await message("setTabGateOverride", { ...choice, revision: changed.revision, enabled: null });
    assert.equal(reset.type, "workflowGates", JSON.stringify(reset));
    assert.equal(reset.revision, changed.revision + 1);
    assert.equal(Object.hasOwn(reset.overrides, "ordinary-review"), false);
    assert.equal(reset.policy.gates["ordinary-review"], true);
    const next = await message("setGlobalGateDefault", { gateId: "checkpoint", enabled: true, revision: reset.revision });
    assert.equal(next.type, "workflowGates");
    const stale = await f.tool("accept_planner_report", { expected: null, runId: launched.value.runId });
    assert.equal(stale.ok, false); assert.match(stale.text, /stale policy revision/); assert.equal(f.task(), null);
  } finally { await f.close(); }
});

test("A4 no-Planner tool refuses ON, uses the same Plan contract when OFF and leaves scope approval required", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true });
  try {
    const args = { expected: null, plan: plan(), policyRevision: 2 };
    const on = await f.tool("create_task_from_owner_scope", args); assert.equal(on.ok, false); assert.match(on.text, /Plan required is ON/);
    const consequence = GATE_CATALOG.find((entry) => entry.id === "plan-required")!.offConsequence;
    f.c.send({ type: "setTabGateOverride", requestId: "no-plan-off", tabId: "fixed", expected: null, revision: 2, gateId: "plan-required", enabled: false,
      confirmation: { confirmed: true, consequence } });
    const reply = await f.c.wait(() => f.c.messages.find((entry) => entry.requestId === "no-plan-off"), "plan gate off");
    assert.equal(reply.type, "workflowGates", JSON.stringify(reply));
    const bad = await f.tool("create_task_from_owner_scope", { ...args, plan: { scope: "invalid" }, policyRevision: reply.revision });
    assert.equal(bad.ok, false); assert.match(bad.text, /plan.id/);
    const created = await f.tool("create_task_from_owner_scope", { ...args, policyRevision: reply.revision });
    assert.equal(created.ok, true, created.text); assert.equal(created.value.source, "leader-supplied");
    assert.equal(created.value.task.source, "leader-supplied");
    assert.equal(created.value.task.gateSkips[0].gateId, "plan-required"); assert.equal(created.value.task.gateSkips[0].what, "leader-supplied");
    assert.equal(created.value.task.coordinatorSessions.length, 0, "No invented Planner session");
    const build = await f.action("build"); assert.equal(build.ok, false); assert.match(build.text, /Approve this plan/);
    await f.approve(); f.worker({ write: "Leader scoped implementation" });
    const work = await f.action("build"); assert.equal(work.ok, true, work.text); await f.ended(work.value.runId);
    assert.equal((await f.verify(work.value.runId)).ok, true);
    for (const gateId of ["required-checks", "ordinary-review", "completed-shipping"]) {
      const gate = GATE_CATALOG.find((entry) => entry.id === gateId)!;
      const requestId = `leader-scope-${gateId}`, before = f.c.messages.length;
      f.c.send({ type: "setTabGateOverride", requestId, tabId: "fixed", expected: f.expected(), revision: f.task().policySnapshot.revision,
        gateId, enabled: false, confirmation: { confirmed: true, consequence: gate.offConsequence } });
      const choice = await f.c.wait(() => f.c.messages.slice(before).find((entry) => entry.requestId === requestId), gateId);
      assert.equal(choice.type, "workflowGates", JSON.stringify(choice));
    }
    assert.equal(f.task().ownerScopeApproval, null, "policy changes invalidate the earlier approval");
    const staleApproval = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "Stale approval must fail" });
    assert.equal(staleApproval.ok, false); assert.match(staleApproval.text, /Owner scope/);
    await f.approve();
    const finish = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "Owner scope completed" });
    assert.equal(finish.ok, true, finish.text);

  } finally { await f.close(); }
});

test("A4 catalogued refusal throws in main must use the evaluator", () => {
  const directory = new URL("../server/main/", import.meta.url);
  const sources = readdirSync(directory).filter((name) => /\.ts$/.test(name)).map((name) => ({ name, source: readFileSync(new URL(name, directory), "utf8") }));
  const matches: string[] = [], violations: string[] = [];
  for (const { name, source } of sources) {
    for (const match of source.matchAll(/(?:gateOn|requireGate|assertTaskGate|assertTaskComplete)\([^;]+/g)) matches.push(`${name}:${match[0].slice(0, 100)}`);
    for (const match of source.matchAll(/throw new Error\((["'])(.*?)\1\)/g)) {
      if (!GATE_CATALOG.some((gate) => (gate.refusals as readonly string[]).includes(match[2]))) continue;
      const line = source.slice(source.lastIndexOf("\n", match.index) + 1, match.index);
      if (!line.includes("gateOn(")) violations.push(`${name}:${match[0]}`);
    }
  }
  console.log("Main gate scan matched:", matches.join("\n"));
  assert.ok(matches.length > 0, "The source scan must find real evaluator callers");
  assert.deepEqual(violations, [], `Unconditional catalog refusals: ${violations.join("; ")}`);
});


test("A5b reset on a saved task validates identity and preserves its policySnapshot across restart", { timeout: 120000 }, async () => {
  const f = await fixedServer({ nativeProcess: true });
  try {
    const task = await f.planning();
    const gates = createGateStore(f.server.data);
    gates.setTabOverride("fixed", "checkpoint", false, { confirmed: true, consequence: GATE_CATALOG.find(({ id }) => id === "checkpoint")!.offConsequence });
    let seq = 0;
    const reset = async (expected: any) => {
      const requestId = `reset-saved-${++seq}`;
      f.c.send({ type: "setTabGateOverride", requestId, tabId: "fixed", gateId: "checkpoint", enabled: null, revision: gates.read().policy.revision, expected });
      return f.c.wait(() => f.c.messages.find((entry) => entry.requestId === requestId), requestId);
    };
    const before = gates.read("fixed");
    assert.equal((await reset({ ...f.expected(), taskId: "wrong" })).type, "error");
    assert.deepEqual(gates.read("fixed"), before);
    const result = await reset(f.expected());
    assert.equal(result.type, "workflowGates", JSON.stringify(result));
    assert.equal(Object.hasOwn(result.overrides, "checkpoint"), false);
    assert.deepEqual(f.task(), task, "reset only changes inheritance settings, not the saved task");
    await f.restart();
    assert.deepEqual(f.task().policySnapshot, task.policySnapshot);
    assert.equal(Object.hasOwn(gates.read("fixed").settings!.tabs.fixed, "checkpoint"), false);
  } finally { await f.close(); }
});
