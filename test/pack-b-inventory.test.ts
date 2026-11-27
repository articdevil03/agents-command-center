import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { scratchDir, importWithTempDataRoot } from "./temp-root.ts";
const { modules: { SettingsService } } = await importWithTempDataRoot(() => import("../server/settings/service.ts"));
import { discoverSkills, inventoryState, INVENTORY_MAX_AGE_MS } from "../server/settings/skill-inventory.ts";
test("B3 skills count files and nested collections, exclude empty directories, trash and junctions", () => {
  const root = scratchDir(), outside = scratchDir();
  for (const folder of ["one", "empty", "collection/two", ".system/three", ".trash/deleted"])
    mkdirSync(join(root, folder), { recursive: true });
  for (const folder of ["one", "collection/two", ".system/three", ".trash/deleted"])
    writeFileSync(join(root, folder, "SKILL.md"), "skill");
  writeFileSync(join(outside, "SKILL.md"), "outside");
  symlinkSync(outside, join(root, "linked"), "junction");
  const found = discoverSkills(root);
  assert.deepEqual(found.skills, [".system/three", "collection/two", "one"]);
  assert.equal(found.state.status, "known");
  assert.equal(discoverSkills(root, { depth: 0, entries: 4096 }).state.status, "unknown");
  const limited = discoverSkills(root, { depth: 5, entries: 1 });
  assert.equal(limited.state.status, "unknown");
  assert.ok(limited.skills.length <= 1);
});
test("B3 settings inventory never turns failed or never-run discovery into known empty", async () => {
  const root = scratchDir(); let failed = true;
  const service = new SettingsService({ dataRoot: root, env: { HOME: root, USERPROFILE: root, PATH: "" },
    runCli: async () => failed ? { code: 1, stdout: "", stderr: "failed" } : { code: 0, stdout: "", stderr: "" } });
  assert.equal(service.snapshot().skills.claude.mcpState!.status, "unknown");
  await service.refreshCliInventory("claude");
  assert.equal(service.snapshot().skills.claude.mcpState!.status, "unknown", "failed discovery is unknown");
  assert.equal(service.snapshot().skills.claude.pluginState!.status, "unknown");
  failed = false; await service.refreshCliInventory("claude");
  assert.equal(service.snapshot().skills.claude.mcpState!.status, "known");
  assert.equal(service.snapshot().skills.claude.pluginState!.status, "known");
  failed = true; await service.refreshCliInventory("claude");
  assert.equal(service.snapshot().skills.claude.mcpState!.status, "stale");
  assert.equal(service.snapshot().skills.claude.pluginState!.status, "stale");
  service.state.skills.claude.mcpState = { status: "known", checkedAt: Date.now() - INVENTORY_MAX_AGE_MS - 10 };
  assert.equal(service.snapshot().skills.claude.mcpState!.status, "stale");
  assert.equal(inventoryState().status, "unknown");
  await service.models.drain();
});
test("B3 refreshAll discovers actual home skill files through the service", async () => {
  const root = scratchDir(), folder = join(root, ".claude/skills/collection/real");
  mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, "SKILL.md"), "real");
  mkdirSync(join(root, ".claude/skills/empty"));
  const service = new SettingsService({ dataRoot: join(root, "data"), env: { HOME: root, USERPROFILE: root, PATH: "" },
    runCli: async () => ({ code: 1, stdout: "", stderr: "" }) });
  await service.refreshAll(null);
  assert.deepEqual(service.snapshot().skills.claude.skills, ["collection/real"]);
  await service.models.drain();
});

test("B3 non-Claude plugins are not applicable, with no inventory error and the requested discovery timeout", async () => {
  const root = scratchDir(), calls: any[] = [];
  const service = new SettingsService({ dataRoot: root, env: { HOME: root, USERPROFILE: root, PATH: "" },
    runCli: async (bin, args, options) => { calls.push({ bin, args, options }); return { code: 0, stdout: "", stderr: "" }; } });
  for (const cli of ["codex", "opencode", "gemini"] as const) {
    await service.refreshCliInventory(cli); const inventory = service.snapshot().skills[cli];
    assert.equal(inventory.pluginState!.status, "not-applicable");
    assert.doesNotMatch(inventory.inventoryError ?? "", /Plugin discovery/);
    if (cli !== "gemini") assert.equal(inventory.inventoryError, undefined);
  }
  assert.ok(calls.length >= 2);
  for (const call of calls) assert.equal(call.options.timeoutMs, 10_000, "discovery timeout reaches the process boundary");
  await service.models.drain();
});
