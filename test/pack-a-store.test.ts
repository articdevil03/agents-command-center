import "./pack-b-isolation.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, rmdirSync, lstatSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateStore } from "../server/workflow-gates/store.ts";
import { GATE_CATALOG, catalogHash, type GateId } from "../server/workflow-gates/catalog.ts";
import { confirmation } from "./pack-a-policy-fixture.ts";

function fixture(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "cc-gate-settings-")), config = join(root, "config"), file = join(config, "workflow-gates.json");
  mkdirSync(config);
  t.after(() => {
    try { assert.equal(lstatSync(file).isSymbolicLink(), false); unlinkSync(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    for (const dir of [config, root]) { assert.equal(lstatSync(dir).isSymbolicLink(), false); assert.deepEqual(readdirSync(dir), []); rmdirSync(dir); }
  });
  return { root, file, store: createGateStore(root) };
}
test("missing gate settings give all ON without writing a file", (t) => {
  const f = fixture(t), result = f.store.read("tab1");
  assert.equal(result.available, true); assert.equal(result.policy.revision, 1); assert.equal(result.policy.catalogHash, catalogHash());
  assert.equal(Object.keys(result.policy.gates).length, GATE_CATALOG.length);
  for (const { id } of GATE_CATALOG) assert.equal(result.policy.gates[id], true, id);
  assert.throws(() => readFileSync(f.file), { code: "ENOENT" });
});
test("gate settings round trip, revision increments and tab precedence", (t) => {
  const f = fixture(t);
  const global = f.store.setGlobalDefault("ordinary-review", false, confirmation("ordinary-review"));
  assert.equal(global.policy.revision, 2);
  const tab = f.store.setTabOverride("tab1", "ordinary-review", true);
  assert.equal(tab.policy.revision, 3); assert.equal(tab.policy.gates["ordinary-review"], true);
  const restart = createGateStore(f.root);
  assert.deepEqual(restart.read("tab1"), tab);
  assert.equal(restart.read("tab2").policy.gates["ordinary-review"], false);
  assert.equal(restart.read("tab2").policy.gates.checkpoint, true);
  const off = restart.setTabOverride("tab2", "checkpoint", false, confirmation("checkpoint"));
  assert.equal(off.policy.gates.checkpoint, false, "the tab setter must publish the requested OFF value");
  assert.equal(createGateStore(f.root).read("tab2").policy.gates.checkpoint, false, "the OFF value survives reload");
  assert.equal(off.policy.revision, 4); assert.equal(off.settings!.offChoices.length, 2);
  assert.deepEqual(off.settings!.offChoices.map(({ gate, scope, tabId, ownerNote }) => ({ gate, scope, tabId, ownerNote })), [
    { gate: "ordinary-review", scope: "global", tabId: undefined, ownerNote: "Owner chooses one agent" },
    { gate: "checkpoint", scope: "tab", tabId: "tab2", ownerNote: "Owner chooses one agent" },
  ]);
  assert.throws(() => restart.setTabOverride("tab1", "checkpoint", true, undefined, 1), /Stale/);
  const detached = restart.read("tab1"); detached.settings!.defaults.checkpoint = false;
  assert.equal(restart.read("tab1").policy.gates.checkpoint, true);
});
test("malformed and unsupported gate settings are preserved with explicit safe fallback", (t) => {
  const f = fixture(t);
  const valid = { version: 1, revision: 5, defaults: {}, tabs: {}, offChoices: [] };
  for (const bytes of ["{bad", "null", JSON.stringify({ ...valid, version: 2 }), JSON.stringify({ ...valid, version: 0 }),
    JSON.stringify({ ...valid, revision: 0 }), JSON.stringify({ ...valid, tabs: [] }), JSON.stringify({ ...valid, offChoices: [null] })]) {
    writeFileSync(f.file, bytes);
    const result = f.store.read("tab1");
    assert.equal(result.available, false); assert.match(result.reason!, /unavailable/); assert.equal(result.settings, null);
    for (const { id } of GATE_CATALOG) assert.equal(result.policy.gates[id], true);
    assert.throws(() => f.store.setGlobalDefault("checkpoint", true), /unavailable/);
    assert.throws(() => f.store.setTabOverride("tab1", "checkpoint", true), /unavailable/);
    assert.equal(readFileSync(f.file, "utf8"), bytes);
  }
});
test("unknown controls and non-booleans are ignored with warnings on read and refused on write", (t) => {
  const f = fixture(t);
  writeFileSync(f.file, JSON.stringify({ version: 1, revision: 5, defaults: { unknown: false, checkpoint: "no" }, tabs: { tab1: { "ordinary-review": false, unknown: false } }, offChoices: [] }));
  const result = f.store.read("tab1");
  assert.equal(result.available, true); assert.equal(result.warnings.length, 3); assert.equal(result.policy.gates.checkpoint, true);
  assert.equal(result.policy.gates["ordinary-review"], false);
  const bytes = readFileSync(f.file, "utf8");
  assert.throws(() => f.store.setGlobalDefault("unknown" as GateId, true), /Unknown/);
  assert.throws(() => f.store.setTabOverride("tab1", "checkpoint", "false" as any), /non-boolean/);
  assert.throws(() => f.store.setTabOverride("../escape", "checkpoint", true));
  assert.equal(readFileSync(f.file, "utf8"), bytes);
});
test("OFF requires explicit confirmation of the exact displayed consequence", (t) => {
  const f = fixture(t);
  for (const value of [undefined, { ...confirmation("checkpoint"), confirmed: false }, confirmation("ordinary-review")]) {
    assert.throws(() => f.store.setGlobalDefault("checkpoint", false, value as any), /Confirm/);
    assert.throws(() => f.store.setTabOverride("tab1", "checkpoint", false, value as any), /Confirm/);
  }
  assert.equal(f.store.read().policy.revision, 1);
  f.store.setGlobalDefault("checkpoint", false, confirmation("checkpoint"));
  assert.equal(f.store.read().policy.gates.checkpoint, false);
});


test("null reset removes tab override, inherits global ON and OFF after restart, and retains OFF history", (t) => {
  const f = fixture(t);
  for (const globalOn of [true, false]) {
    f.store.setGlobalDefault("checkpoint", globalOn, globalOn ? undefined : confirmation("checkpoint"));
    f.store.setTabOverride("tab1", "checkpoint", !globalOn, globalOn ? confirmation("checkpoint") : undefined);
    const before = f.store.read("tab1");
    const reset = f.store.setTabOverride("tab1", "checkpoint", null, undefined, before.policy.revision);
    assert.equal(Object.hasOwn(reset.settings!.tabs.tab1, "checkpoint"), false);
    assert.equal(reset.policy.gates.checkpoint, globalOn);
    assert.equal(reset.policy.revision, before.policy.revision + 1);
    assert.deepEqual(reset.settings!.offChoices, before.settings!.offChoices);
    assert.deepEqual(createGateStore(f.root).read("tab1"), reset);
  }
  const bytes = readFileSync(f.file, "utf8");
  assert.throws(() => f.store.setTabOverride("../wrong", "checkpoint", null));
  assert.throws(() => f.store.setTabOverride("tab1", "unknown" as GateId, null), /Unknown/);
  assert.throws(() => f.store.setGlobalDefault("checkpoint", null as any), /non-boolean/);
  assert.throws(() => f.store.setTabOverride("tab1", "checkpoint", null, undefined, 1), /Stale/);
  assert.equal(readFileSync(f.file, "utf8"), bytes);
});
