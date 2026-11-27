import test from "node:test";
import assert from "node:assert/strict";
import { importWithTempDataRoot } from "./temp-root.ts";
const { modules: { setup, state } } = await importWithTempDataRoot(() => import("./pack-a-fix8-fixture.ts"));
const launch = await import("../server/main/fixed-task-launch.ts");
const { initializeFixedTasks } = await import("../server/main/fixed-tasks.ts");
const { defaultPolicy } = await import("../server/workflow-gates/policy.ts");
const { applyOpenCodeModels } = await import("../server/config.ts");
const model = "opencode/test-guard-model";
const info = (toolcall: boolean) => ({ value: model, providerID: "opencode", modelID: "test-guard-model", displayName: model, variants: [],
  capabilities: { toolcall, input: { text: true }, output: { text: true } } });

async function fallback(t: any) {
  const f = await setup(t);
  const tab = f.tab;
  tab.fixedCrew.preferences.leader.assignment = { cli: "opencode", model, effort: "" };
  tab.fixedCrew.preferences.planner.assignment = null;
  Object.assign(state.settingsService.state.tools.opencode, { installed: true, signedIn: true });
  Object.assign(state.settingsService.state.catalogTools.opencode, { installed: true, signedIn: true });
  const policy = defaultPolicy(); policy.gates["assigned-position"] = false;
  const saved = f.get(); saved.policySnapshot = policy;
  const { writeFileSync } = await import("node:fs"); const { join } = await import("node:path");
  writeFileSync(join(f.root, "tasks/tab1.json"), JSON.stringify(saved));
  initializeFixedTasks();
  applyOpenCodeModels([info(true)], {});
  t.after(() => { state.fixedRunBindings.clear(); applyOpenCodeModels([], {}); });
  return { f, actor: { tabId: tab.id, instance: state.leaderInstances.get(tab.id)!, sessionId: "fallback-leader" } };
}

test("B3 selectFixedExecution refuses an incompatible task fallback at the launch selection call site", async (t) => {
  const { actor } = await fallback(t); applyOpenCodeModels([info(false)], {});
  assert.throws(() => launch.selectFixedExecution(actor, "planning"), /does not support tool use/, "select launch guard must reject task fallback");
});

test("B3 assertFixedTaskLaunch rechecks fallback capabilities after reservation", async (t) => {
  const { actor } = await fallback(t);
  const { execution, context } = launch.reserveFixedExecution(actor, "planning");
  assert.equal(execution.assignment.model, model);
  applyOpenCodeModels([info(false)], {});
  assert.throws(() => launch.assertFixedTaskLaunch(actor.tabId, "planner", context), /does not support tool use/, "assert launch guard must reject changed fallback capabilities");
});
