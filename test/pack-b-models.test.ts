import { api, setup } from "./pack29-first-run.setup.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "./temp-root.ts";
import { autoFillPreferences, freshPreferences, type AssignmentCatalogue } from "../server/fixed-crew/assignment.ts";
import { creationCrew, freshFixedCrew, fillCrew, setCrewAssignment } from "../server/fixed-crew/preferences.ts";
import { assignmentsDigest, bulkAssignment } from "../server/fixed-crew/bulk-assignment.ts";
import { FIXED_CREW } from "../server/fixed-crew/roster.ts";
import { modelEligibility, resolveModel } from "../server/fixed-crew/model-eligibility.ts";
import { parseOpenCodeModelInfo } from "../server/settings/opencode/models.ts";
const crewService = await import("../server/main/fixed-crew.ts");
const launch = await import("../server/main/fixed-task-launch.ts");
const journal = await import("../server/fixed-crew/task-execution.ts");
const leaderSessions = await import("../server/main/leader-session.ts");
const SONNET = "claude-sonnet-5-5[1m]", OPUS = "claude-opus-5-5[1m]", SOL = "gpt-6.1-sol";
const cli = (id: string, models: string[]) => ({ id, installed: true, models, efforts: ["low", "medium", "high", "xhigh"], advisor: false });
const catalogue = (models = ["haiku", "sonnet", "opus"]): AssignmentCatalogue => ({ clis: [cli("claude", models), cli("codex", [SOL])] });
const capabilities = { toolcall: false, input: { text: true }, output: { text: true } };
const info = (value: string, caps = capabilities) => ({ value, modelID: value.split("/")[1], providerID: value.split("/")[0], displayName: value, variants: [], capabilities: caps });
const bad = "opencode/gpt-incompatible";
const incompatible: AssignmentCatalogue = { clis: [cli("opencode", [bad])], opencodeModelInfo: [info(bad)] };
const badAssignment = { cli: "opencode" as const, model: bad, effort: "" };
const reason = "This model does not support tool use required by crew positions.";

test("B3 aliases preserve intended defaults for every seat in alias, canonical and mixed catalogues", () => {
  for (const models of [["haiku", "sonnet", "opus"], ["claude-haiku-4-5-20251001", SONNET, OPUS], ["haiku", "sonnet[1m]", OPUS]]) {
    const result = autoFillPreferences({}, catalogue(models));
    for (const seat of FIXED_CREW) {
      const assigned = result[seat.slot].assignment!;
      // Review independence can choose Codex for final because fixer2 is Claude.
      const expectedCli = seat.slot === "final" ? "codex" : seat.preferred.cli;
      assert.equal(assigned.cli, expectedCli, seat.slot);
      if (expectedCli === "codex") assert.equal(assigned.model, SOL, seat.slot);
      else {
        const intended = seat.preferred.model === OPUS ? (models.includes(OPUS) ? OPUS : "opus")
          : models.includes(SONNET) ? SONNET : models.includes("sonnet[1m]") ? "sonnet[1m]" : "sonnet";
        assert.equal(assigned.model, intended, seat.slot);
      }
    }
    for (const slot of ["leader", "planner", "designCoder"] as const) assert.doesNotMatch(result[slot].assignment!.model, /haiku/);
  }
  assert.equal(resolveModel("sonnet", [SONNET]), SONNET);
  assert.equal(resolveModel("opus[1m]", [OPUS]), OPUS);
});
test("B3 fallback order, unsuitable recommendation, and manual preservation", () => {
  assert.equal(autoFillPreferences({}, catalogue([OPUS])).leader.assignment?.model, OPUS);
  assert.equal(autoFillPreferences({}, catalogue(["sonnet", "opus"])).designCoder.assignment?.model, "opus");
  for (const onlySmall of [{ clis: [cli("claude", ["haiku"])] },
    { clis: [cli("opencode", ["anthropic/claude-3-5-haiku-20241022"])] }])
    for (const slot of ["leader", "planner", "designCoder"] as const)
      assert.equal(autoFillPreferences({}, onlySmall)[slot].assignment, null, `${slot}: ${onlySmall.clis[0].models}`);
  const sameTier = { clis: [cli("claude", ["claude-haiku-4-5", "claude-sonnet-6", "claude-opus-6"])] };
  assert.equal(autoFillPreferences({}, sameTier).leader.assignment?.model, "claude-sonnet-6");
  assert.equal(autoFillPreferences({}, sameTier).designCoder.assignment?.model, "claude-opus-6");
  assert.equal(autoFillPreferences({}, { clis: [cli("claude", ["claude-opus-6"])] }).leader.assignment, null);
  const preferences = freshPreferences();
  preferences.leader = { source: "user", assignment: { cli: "claude", model: "haiku", effort: "low" } };
  preferences.planner = { source: "user", assignment: null };
  const filled = autoFillPreferences(preferences, catalogue());
  assert.deepEqual(filled.leader, preferences.leader);
  assert.deepEqual(filled.planner, preferences.planner);
});

test("B3 an unassigned recommendation exposes a plain reason", () => {
  const ctx = setup(), saved = api.config.defaultWorkspaces(ctx.work), tab = saved.projects[0].tabs[0];
  tab.fixedCrew = freshFixedCrew();
  api.state.setWorkspaces(saved);
  const readiness = (crewService.fixedCrewState(tab).fixedCrew as any).readiness.leader;
  assert.equal(readiness.status, "unassigned");
  assert.equal(readiness.ready, false);
  assert.match(readiness.reason, /No suitable model is assigned/);
  tab.fixedCrew = setCrewAssignment(tab.fixedCrew, "leader", null);
  assert.equal((crewService.fixedCrewState(tab).fixedCrew as any).readiness.leader.reason, readiness.reason,
    "a user-cleared position must not claim that no models are available");
});
test("B3 capability parser bounds facts, unknown stays allowed, projection retains facts", () => {
  const output = bad + "\n" + JSON.stringify({ id: "gpt-incompatible", providerID: "opencode", name: "Example", variants: {},
    capabilities: { ...capabilities, temperature: true, secret: "not retained" } }) + "\n";
  const parsed = parseOpenCodeModelInfo(output)!;
  assert.deepEqual(parsed[0].capabilities, capabilities);
  api.config.applyOpenCodeModels(parsed, {});
  const clis = api.config.buildClis(() => true, []);
  const projected = clis.find((item) => item.id === "codex")!.modelInfo!.find((item) => item.value === "gpt-incompatible")!;
  assert.deepEqual(projected.capabilities, capabilities);
  assert.equal(projected.eligibility!.status, "known-incompatible");
  assert.equal(modelEligibility("codex", "gpt-incompatible", "leader", { clis }).reason, reason);
  assert.equal(modelEligibility("opencode", bad, "leader", incompatible).reason, reason);
  assert.equal(modelEligibility("opencode", "vendor/custom", "leader", { clis: [] }).status, "unknown");
  assert.equal(creationCrew({ leader: { cli: "opencode", model: "vendor/custom", effort: "" } }, false, { clis: [] }).preferences.leader.source, "user");
  assert.equal(modelEligibility("opencode", bad, "coder", { ...incompatible,
    opencodeModelInfo: [info(bad, { toolcall: true, input: { text: false }, output: { text: true } })] }).status, "known-incompatible");
  assert.equal(modelEligibility("opencode", bad, "coder", { ...incompatible,
    opencodeModelInfo: [info(bad, { toolcall: true, input: { text: true }, output: { text: true } })] }).status, "eligible");
});
test("B3 known-incompatible models fail automatic, creation preview, manual and bulk paths", () => {
  assert.equal(autoFillPreferences({}, incompatible).leader.assignment, null, "automatic selection must exclude incompatible models");
  assert.throws(() => creationCrew({ leader: badAssignment }, true, incompatible), { message: reason });
  const current = freshFixedCrew();
  const tab = { ...api.config.defaultWorkspaces().projects[0].tabs[0], id: "fixed", fixedCrew: current };
  let workspace = { projects: [{ id: "project", name: "Project", folder: scratchDir(), tabs: [tab] }] };
  const service = crewService.createFixedCrewService({ workspace: () => workspace, selectedTabId: () => "fixed",
    catalogue: () => incompatible, seatBusy: () => false, leaderActive: () => false, writeWorkspace: () => {},
    setWorkspace: (draft) => { workspace = draft; }, announce: () => {} });
  assert.throws(() => service.change("fixed", "setCrewAssignment", "leader", badAssignment), { message: reason });
  assert.throws(() => service.preview({ leader: badAssignment }, true), { message: reason });
  assert.throws(() => service.setModelForAll("fixed", "opencode", bad, assignmentsDigest(current), true), { message: reason });
  assert.throws(() => bulkAssignment(current, incompatible, "opencode", bad, assignmentsDigest(current), true, () => false), { message: reason });
  assert.equal(workspace.projects[0].tabs[0].fixedCrew.preferences.leader.assignment, null);
});
test("B3 saved incompatible choice remains inspectable, not ready, historical bytes unchanged, launch refuses", () => {
  const ctx = setup(); (globalThis as any).__p29BeforeWrite = undefined;
  const fixed = freshFixedCrew(); fixed.preferences.leader = { source: "user", assignment: badAssignment };
  const saved = api.config.defaultWorkspaces(ctx.work); saved.projects[0].tabs[0].fixedCrew = fixed;
  api.state.setWorkspaces(saved); api.config.applyOpenCodeModels([info(bad)], {});
  Object.assign(api.state.settingsService.state.tools.opencode, { installed: true, signedIn: true });
  const file = join(scratchDir(), "history.json"), bytes = JSON.stringify(saved);
  writeFileSync(file, bytes);
  assert.deepEqual(api.config.readWorkspaces(file), saved);
  assert.equal(readFileSync(file, "utf8"), bytes);
  assert.deepEqual(fillCrew(fixed, incompatible).preferences.leader, fixed.preferences.leader);
  const tab = saved.projects[0].tabs[0], state = crewService.fixedCrewState(tab).fixedCrew as any;
  assert.deepEqual(state.preferences.leader, fixed.preferences.leader);
  assert.equal(state.readiness.leader.ready, false);
  assert.equal(state.readiness.leader.reason, reason);
  api.config.applyOpenCodeModels([{ ...info(bad), capabilities: undefined }], {});
  assert.equal((crewService.fixedCrewState(tab).fixedCrew as any).readiness.leader.status, "unknown");
  api.config.applyOpenCodeModels([info(bad)], {});
  const previousSpawn = api.state.leaderSpawn;
  let vendorStarts = 0;
  api.state.setLeaderSpawn((() => { vendorStarts++; throw new Error("Unexpected vendor start"); }) as any);
  try {
    assert.throws(() => leaderSessions.createTabLeader(tab.id), { message: reason });
    assert.equal(vendorStarts, 0, "the real Leader entry point rejects before the vendor boundary");
  } finally { leaderSessions.stopLeaderSession(tab.id); api.state.setLeaderSpawn(previousSpawn); }
  assert.throws(() => launch.requireFixedAssignment(tab.id, "leader"), { message: reason });
  assert.throws(() => launch.validateFixedLaunch({ assignment: badAssignment, role: "coder" } as any, ctx.work), { message: reason });
});
test("B3 real first-run automatic Leader is auto; an explicit creation pick stays user", async () => {
  const ctx = setup();
  assert.equal((await ctx.dispatch())?.type, "actionResult");
  const preference = api.config.readWorkspaces().projects[0].tabs[0].fixedCrew!.preferences.leader;
  assert.equal(preference.source, "auto", "wizard's server selection is automatic");
  assert.equal(creationCrew({ leader: { cli: "codex", model: SOL, effort: "medium" } }).preferences.leader.source, "user");
  assert.throws(() => creationCrew({ leader: { assignment: preference.assignment, source: "auto" } }), /Unknown or locked/);
});
test("B3 configured advice is distinct from actual recorded reviewer selection", () => {
  const ctx = setup(), saved = api.config.defaultWorkspaces(ctx.work), tab = saved.projects[0].tabs[0];
  tab.fixedCrew = fillCrew(freshFixedCrew(), catalogue([SONNET, OPUS]));
  api.state.setWorkspaces(saved);
  const base = { tabId: tab.id, taskId: "task", planVersion: 1, status: "done" as const, processEnded: true, consumed: true, logPath: null, selectionReason: "fixture" };
  journal.saveJournal(api.state.dataRoot, tab.id, { version: 1, activeExecutionId: null, executions: [
    { ...base, id: "writer", role: "coder", selectedSlot: "coder", kind: "build", assignment: { cli: "codex", model: SOL, effort: "medium" } },
    { ...base, id: "review", role: "reviewer1", selectedSlot: "designFinal", kind: "review", assignment: { cli: "codex", model: SOL, effort: "medium" } },
  ] });
  const state = crewService.fixedCrewState(tab).fixedCrew as any;
  assert.equal(state.notices.reviewer1.basis, "configured");
  assert.equal(state.notices.reviewer1.status, "different-company");
  assert.equal(state.actualReviews[0].basis, "actual");
  assert.equal(state.actualReviews[0].reviewerSlot, "designFinal");
  assert.equal(state.actualReviews[0].writers[0].status, "same-model");
  assert.equal(state.actualReviewsState.status, "known");
});

test("B3 unavailable review history is unknown and cannot break the state broadcast", () => {
  const ctx = setup(), saved = api.config.defaultWorkspaces(ctx.work), tab = saved.projects[0].tabs[0];
  tab.fixedCrew = freshFixedCrew(); api.state.setWorkspaces(saved);
  const root = api.state.dataRoot;
  api.state.setDataRoot(undefined as any);
  try {
    const fixed = (api.broadcast.stateMessage() as any).projects[0].tabs[0].fixedCrew;
    assert.deepEqual(fixed.actualReviews, []);
    assert.equal(fixed.actualReviewsState.status, "unknown");
    assert.equal(fixed.actualReviewsState.reason, "Actual review history is unavailable.");
  } finally { api.state.setDataRoot(root); }
});

test("B3 first-run OpenCode prefers the demonstrated free model and aliases retain providers", () => {
  const free = "opencode/longcat-2.5-free", paid = "anthropic/claude-sonnet-5-5";
  const onlyOpenCode = { clis: [cli("opencode", [paid, free])] };
  assert.equal(autoFillPreferences({}, onlyOpenCode, true).leader.assignment!.model, free);
  assert.equal(resolveModel("sonnet", [paid]), undefined);
  assert.equal(resolveModel("anthropic/sonnet", [paid]), paid);
  assert.equal(resolveModel("other/sonnet", [paid]), undefined);
});

test("B3 aliases prefer newest parsed versions and real Haiku names never fill high tier recommendations", () => {
  assert.equal(resolveModel("opus", ["claude-opus-5", "claude-opus-5-5"]), "claude-opus-5-5");
  assert.equal(resolveModel("claude-opus-5-5", ["claude-opus-5-5[1m]", "claude-opus-5-5"]), "claude-opus-5-5", "context size is not a newer model version");
  assert.equal(resolveModel("claude-opus-5", ["claude-opus-5", "claude-opus-5-5[1m]"]), "claude-opus-5-5[1m]");
  for (const model of ["claude-3-5-haiku-20241022", "claude-3-haiku-20240307", "claude-haiku-4-5-20251001"]) {
    for (const provider of ["", "anthropic/"]) for (const slot of ["leader", "planner", "designCoder"] as const) {
      const result = autoFillPreferences({}, { clis: [cli(provider ? "opencode" : "claude", [provider + model])] });
      assert.equal(result[slot].assignment, null, slot + ": " + provider + model);
    }
  }
});
