import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir, importWithTempDataRoot } from "./temp-root.ts";
const { modules: { createWorkRulesStore } } = await importWithTempDataRoot(() => import("../server/work-rules/store.ts"));
const { defaultWorkRules } = await import("../server/work-rules/defaults.ts");
const { validateRules } = await import("../server/work-rules/schema.ts");
const input = { title: "Custom", text: "Custom rule", enabled: true, positions: ["coder"] as const };
function fixture() {
  const root = scratchDir(), store = createWorkRulesStore(root), file = join(root, "config", "work-rules.json");
  const read = (tab?: string) => { const result = store.read(tab); assert.equal(result.available, true, JSON.stringify(result)); return result as Extract<typeof result, { available: true }>; };
  return { root, store, file, read, revision: () => read().settings.revision };
}
test("B1 seeds the six exact approved texts once with stable IDs and positions", () => {
  const f = fixture(), first = f.read();
  assert.deepEqual(first.settings.global, defaultWorkRules()); assert.equal(first.settings.seeded, true);
  assert.deepEqual(first.settings.global.map((r) => r.title), ["Risk", "Plan flags", "Review", "Independent review", "File size", "Findings"]);
  assert.deepEqual(first.snapshot.rules.map((rule) => rule.text), [
  "Decide risk by what could go wrong and how far the change reaches. Do not decide by line count. Use small for contained, understood work that is easy to undo. Use high for payments, authentication, authorization, secrets, privacy, or work that can delete, overwrite, migrate or corrupt stored data. Shared behavior, APIs, dependencies and configuration need standard or high risk after checking their consumers. Use unknown when you cannot establish the risk.",
  "Explain whether the work is visible, large, joins several parts, or changes design. If your reason says shared behavior or several parts are involved, set the matching flags. Name the affected files, callers and shared inputs.",
  "Read the actual change and its direct callers. Check the agreed result, failure cases, side effects, risk, file size and evidence. Report real problems beyond the acceptance criteria too. Do not call a check successful when it did not finish.",
  "Use a fresh review session. A different model should review the code when one is available. Using the same model is allowed, but it is still a separate review session.",
  "Keep changed code files at or below 400 lines. Split a larger file before changing it. Generated, vendored, lock and data files are excluded.",
  "Fix wrong behavior, crashes, lost data, security problems, money problems and anything the owner would notice. Pass only harmless findings, with a reason. Record each passed finding as PASSED: file:line, claim, reason. Review the whole passed list with the owner at the end."
]);
  const checking = ["reviewer1", "reviewer2", "final", "designFinal", "minimalReviewer", "leader"];
  const writing = ["coder", "designCoder", "imageMaker", "socialMaker", "videoMaker", "fixer1", "fixer2", "minimalFixer"];
  assert.deepEqual(first.snapshot.rules.map((rule) => rule.positions), [
    ["planner", "leader"], ["planner", "leader"], checking, checking, [...writing, "planner", ...checking], ["planner", ...checking],
  ]);
  const bytes = readFileSync(f.file); assert.deepEqual(createWorkRulesStore(f.root).read(), first); assert.deepEqual(readFileSync(f.file), bytes);
});
test("B1 edits disable delete add reset and every write refuses stale revisions", () => {
  const f = fixture(); const initial = f.read(), rule = initial.snapshot.rules[0];
  const { id: _, ...fields } = rule;
  f.store.edit(1, rule.id, { ...fields, text: "Changed risk" }); assert.equal(f.revision(), 2);
  assert.equal(f.read().snapshot.rules[0].text, "Changed risk");
  f.store.setEnabled(2, rule.id, false); assert.equal(f.read().snapshot.rules[0].enabled, false);
  assert.equal(createWorkRulesStore(f.root).requireSnapshot("tab").rules[0].enabled, false);
  assert.equal(createWorkRulesStore(f.root).requireSnapshot("tab").rules[0].text, "Changed risk");
  f.store.delete(3, rule.id); assert.equal(f.read().snapshot.rules.length, 5);
  f.store.add(4, input); assert.equal(f.read().snapshot.rules.length, 6);
  const added = f.read().snapshot.rules.at(-1)!; assert.match(added.id, /^[a-f0-9-]{36}$/);
  const before = readFileSync(f.file);
  for (const write of [() => f.store.add(1, input), () => f.store.edit(1, added.id, input), () => f.store.delete(1, added.id),
    () => f.store.setEnabled(1, added.id, false), () => f.store.reset(1), () => f.store.setTabOverride(1, "tab", []), () => f.store.clearTabOverride(1, "tab")]) {
    assert.throws(write, /Stale work rules revision/); assert.deepEqual(readFileSync(f.file), before);
  }
  f.store.reset(5); assert.deepEqual(f.read().snapshot.rules, defaultWorkRules());
});

test("B1 explicit empty global and tab lists survive restart while absent tabs inherit", () => {
  const f = fixture(); f.read();
  f.store.setTabOverride(1, "tab", []); assert.equal(f.read("tab").inherited, false); assert.deepEqual(f.read("tab").snapshot.rules, []);
  f.store.add(2, input); assert.deepEqual(createWorkRulesStore(f.root).requireSnapshot("tab").rules, []);
  assert.equal(f.read("other").inherited, true); assert.equal(f.read("other").snapshot.rules.length, 7);
  f.store.clearTabOverride(3, "tab"); assert.equal(f.read("tab").inherited, true);
  f.store.setTabOverride(4, "tab", [f.read().snapshot.rules[0]]); assert.equal(f.read("tab").snapshot.rules.length, 1);
  f.store.reset(5, "tab"); assert.equal(f.read("tab").inherited, true);
  for (const rule of f.read().snapshot.rules) f.store.delete(f.revision(), rule.id);
  const bytes = readFileSync(f.file); assert.deepEqual(createWorkRulesStore(f.root).requireSnapshot("tab").rules, []);
  assert.deepEqual(readFileSync(f.file), bytes);
});
test("B1 validation limits and generated IDs leave stored bytes unchanged on rejection", () => {
  const f = fixture(); f.read(); const before = readFileSync(f.file);
  for (const bad of [{ ...input, title: "x".repeat(81) }, { ...input, text: "\u00e9".repeat(1001) }, { ...input, text: "bad\ncontrol" },
    { ...input, title: "" }, { ...input, positions: ["no-role"] }, { ...input, positions: ["coder", "coder"] }, { ...input, id: "caller-id" }]) {
    assert.throws(() => f.store.add(1, bad)); assert.deepEqual(readFileSync(f.file), before);
  }
  const rule = f.read().snapshot.rules[0];
  assert.throws(() => f.store.setTabOverride(1, "tab", [{ ...rule, id: "invented" }]), /generated by the app/);
  assert.throws(() => validateRules(Array.from({ length: 41 }, (_, i) => ({ ...rule, id: `r${i}` }))), /40/);
  assert.throws(() => validateRules(Array.from({ length: 13 }, (_, i) => ({ ...rule, id: `r${i}`, text: "x".repeat(2000) }))), /24000/);
  assert.throws(() => validateRules([rule, rule]), /Duplicate/);
  for (let i = 6; i < 40; i++) f.store.add(f.revision(), input);
  assert.throws(() => f.store.add(f.revision(), input), /40/);
});
test("B1 malformed and future-version files remain byte-for-byte preserved and unavailable", () => {
  const f = fixture(); const initial = f.read().settings;
  for (const raw of ["{bad", JSON.stringify({ ...initial, version: 2 }), JSON.stringify({ ...initial, global: null }), "\u00ff"]) {
    writeFileSync(f.file, raw); const before = readFileSync(f.file), result = createWorkRulesStore(f.root).read();
    assert.equal(result.available, false); assert.match((result as any).reason, /^Work rules unavailable:/);
    assert.throws(() => f.store.reset(1), /Work rules unavailable:/); assert.deepEqual(readFileSync(f.file), before);
  }
});
