import "./pack-b-isolation.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, rmdirSync, lstatSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateStore } from "../server/workflow-gates/store.ts";
import { confirmation } from "./pack-a-policy-fixture.ts";

// A file written by a newer version (or by hand) holds controls this version refuses. A good change must keep them.
const future = { version: 1, revision: 7, defaults: { "future-gate": false, checkpoint: true, "bad-value": "yes", "plan-required": "no" },
  tabs: { tab1: { "future-gate": false, "ordinary-review": true }, tab2: { "tab-future": true } },
  offChoices: [{ gate: "future-gate", scope: "global", at: "2026-11-01T00:00:00.000Z" }] };
function fixture(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "cc-gate-keep-")), config = join(root, "config"), file = join(config, "workflow-gates.json");
  mkdirSync(config); writeFileSync(file, JSON.stringify(future));
  t.after(() => {
    unlinkSync(file);
    for (const dir of [config, root]) { assert.equal(lstatSync(dir).isSymbolicLink(), false); assert.deepEqual(readdirSync(dir), []); rmdirSync(dir); }
  });
  return { file, store: createGateStore(root) };
}
const saved = (file: string) => JSON.parse(readFileSync(file, "utf8"));
function assertKept(file: string): void {
  const now = saved(file);
  assert.equal(now.defaults["future-gate"], false); assert.equal(now.defaults["bad-value"], "yes");
  assert.equal(now.tabs.tab1["future-gate"], false); assert.equal(now.tabs.tab2["tab-future"], true);
  assert.ok(now.offChoices.some((choice: { gate: string }) => choice.gate === "future-gate"), "the unknown OFF choice stays");
}
test("a good global write keeps unknown and invalid controls and shows the warnings", (t) => {
  const f = fixture(t);
  const before = f.store.read("tab1");
  assert.ok(before.warnings.some((w) => w.includes("future-gate")));
  const after = f.store.setGlobalDefault("checkpoint", true);
  assertKept(f.file);
  assert.equal(saved(f.file).revision, 8);
  assert.ok(after.warnings.some((w) => w.includes("future-gate")), "the warning still shows");
  assert.equal(Object.hasOwn(after.policy.gates, "future-gate"), false, "the effective policy ignores the unknown control");
  assert.equal(after.policy.gates["plan-required"], true, "an invalid value never turns a gate off");
});
test("tab write, reset to global and a confirmed OFF write keep them too", (t) => {
  const f = fixture(t);
  f.store.setTabOverride("tab1", "checkpoint", true); assertKept(f.file);
  f.store.setTabOverride("tab1", "ordinary-review", null); assertKept(f.file);
  assert.equal(Object.hasOwn(saved(f.file).tabs.tab1, "ordinary-review"), false, "the reset still removes the valid override");
  const off = f.store.setTabOverride("tab1", "checkpoint", false, confirmation("checkpoint")); assertKept(f.file);
  assert.equal(off.policy.gates.checkpoint, false);
  assert.equal(saved(f.file).offChoices.length, 2);
  const again = createGateStore(join(f.file, "..", "..")).read("tab1");
  assert.equal(again.available, true); assert.equal(again.policy.gates.checkpoint, false);
});
test("writing a gate whose stored value was invalid replaces that value", (t) => {
  const f = fixture(t);
  f.store.setGlobalDefault("plan-required", true);
  assert.equal(saved(f.file).defaults["plan-required"], true);
  assertKept(f.file);
});
