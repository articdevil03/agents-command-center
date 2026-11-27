import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, unlinkSync, rmdirSync, readdirSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importWithTempDataRoot } from "./temp-root.ts";
import { defaultPolicy, gateOn, LIVE_GATES, type GatePolicy } from "../server/workflow-gates/policy.ts";
import { createGateStore } from "../server/workflow-gates/store.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";
import { confirmation } from "./pack-a-policy-fixture.ts";
import { fixedTab } from "./fixed-server-fixture.ts";

// What the page shows and the Leader is told must come from the source the enforcement reads: the saved task snapshot for task gates,
// the live tab settings for the Leader's crew-only guard.
const { modules: { state, gates, crew } } = await importWithTempDataRoot(async () => ({
  state: await import("../server/main/state.ts"),
  gates: await import("../server/main/task-gate-messages.ts"),
  crew: await import("../server/leader/crew-policy.ts"),
}));
const snapshot = (off: string[]): GatePolicy => { const policy = defaultPolicy(); for (const gate of off) (policy.gates as Record<string, boolean>)[gate] = false; return policy; };
function fixture(t: { after: (fn: () => void) => void }, task: { policySnapshot: GatePolicy } | null) {
  const root = mkdtempSync(join(tmpdir(), "cc-gate-src-")), config = join(root, "config");
  mkdirSync(config);
  const previous = state.dataRoot, previousTasks = state.fixedTasks;
  state.setDataRoot(root); state.setFixedTasks({ get: () => task } as never);
  t.after(() => {
    state.setDataRoot(previous); state.setFixedTasks(previousTasks);
    try { unlinkSync(join(config, "workflow-gates.json")); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    for (const dir of [config, root]) { assert.equal(lstatSync(dir).isSymbolicLink(), false); assert.deepEqual(readdirSync(dir), []); rmdirSync(dir); }
  });
  return { root, store: createGateStore(root), tab: fixedTab("tab1", root) };
}
test("only the Leader crew-only gate is enforced live; every other gate is a task gate", () => {
  assert.deepEqual([...LIVE_GATES], GATE_CATALOG.filter(({ group }) => group === "Leader").map(({ id }) => id));
});
test("crew-only ON in the saved task, global default OFF: the guard, the badge and the Leader text all say OFF", (t) => {
  const f = fixture(t, { policySnapshot: snapshot([]) });
  f.store.setGlobalDefault("crew-only", false, confirmation("crew-only"));
  assert.equal(crew.crewOnlyOn(f.root, "tab1"), false, "the guard reads the live settings");
  const shown = gates.taskGateState("tab1");
  assert.ok(shown.offGates.includes("crew-only"), "the OFF badge list agrees with the guard");
  assert.equal(shown.policy!.gates["crew-only"], false);
  assert.match(crew.appLeaderInstructions(f.tab, f.root, snapshot([])), /crew-only=OFF/);
});
test("crew-only OFF in the saved task, tab reset to global ON: the guard, the badge and the Leader text all say ON", (t) => {
  const f = fixture(t, { policySnapshot: snapshot(["crew-only"]) });
  assert.equal(crew.crewOnlyOn(f.root, "tab1"), true);
  const shown = gates.taskGateState("tab1");
  assert.equal(shown.offGates.includes("crew-only"), false);
  assert.match(crew.appLeaderInstructions(f.tab, f.root, snapshot(["crew-only"])), /crew-only=ON/);
});
test("a task gate still shows the saved snapshot, not the live settings", (t) => {
  const f = fixture(t, { policySnapshot: snapshot(["plan-required"]) });
  const shown = gates.taskGateState("tab1");
  assert.ok(shown.offGates.includes("plan-required"));
  assert.equal(gateOn(f.store.read("tab1").policy, "plan-required"), true, "the live settings still say ON");
  assert.match(crew.appLeaderInstructions(f.tab, f.root, snapshot(["plan-required"])), /plan-required=OFF/);
  f.store.setGlobalDefault("ordinary-review", false, confirmation("ordinary-review"));
  assert.equal(gates.taskGateState("tab1").offGates.includes("ordinary-review"), false, "a later global change does not rewrite the task's saved gate");
});
