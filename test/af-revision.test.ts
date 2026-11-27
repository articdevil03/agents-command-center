import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import { fingerprint, changedPaths } from "../server/fixed-crew/task-revision.ts";
import { createTaskStore } from "../server/fixed-crew/task-store.ts";
import { validateTask } from "../server/fixed-crew/task-types.ts";
import { freshReview, allChecksPassed } from "../server/fixed-crew/task-gates.ts";
import { admitNewPlan } from "../server/fixed-crew/task-plan.ts";
import { examplePlan } from "../server/fixed-crew/plan-schema.ts";

// Valid Windows filenames that are also Object.prototype names. Real files, never banned.
const SPECIAL = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"];

function withSpecialFiles(t: any) {
  const f = fixture(t);
  for (const name of SPECIAL) writeFileSync(join(f.project, name), "one:" + name);
  const paths = ["a.txt", ...SPECIAL];
  f.apply({ type: "plan", plan: { ...f.plan, integration: true, paths, blocks: [{ id: "b1", scope: "Task", paths }], risk: { ...f.plan.risk, paths } } }, f.actors.planner);
  return f;
}

test("D1 fingerprint keeps Object.prototype-named files as own keys with distinct digests", (t) => {
  const f = withSpecialFiles(t);
  const plan = f.get().plan;
  const before = fingerprint(f.project, plan);
  assert.equal(Object.getPrototypeOf(before.files), null, "the fingerprint dictionary has no prototype");
  for (const name of SPECIAL) assert.ok(Object.hasOwn(before.files, name), `own key ${name}`);
  assert.match(before.files["__proto__"], /^[a-f0-9]{64}$/, "__proto__ holds a real content digest");
  for (const name of SPECIAL) {
    writeFileSync(join(f.project, name), "two:" + name);
    const after = fingerprint(f.project, plan);
    assert.notEqual(after.digest, before.digest, `${name} content change changes the digest`);
    assert.deepEqual(changedPaths(before, after), [name], `${name} is reported as the changed path`);
    writeFileSync(join(f.project, name), "one:" + name);
  }
});

test("D1 persisted revision keeps the special names across a saved task round trip", (t) => {
  const f = withSpecialFiles(t);
  const task = f.get();
  for (const name of SPECIAL) assert.ok(Object.hasOwn(task.revision.files, name), `stored own key ${name}`);
  const reloaded = createTaskStore(f.root, () => f.project).get("tab1")!;
  for (const name of SPECIAL) assert.equal(reloaded.revision.files[name], task.revision.files[name], `reloaded ${name}`);
  assert.equal(reloaded.revision.digest, task.revision.digest);
  // A reloaded (JSON-parsed) revision still diffs correctly against a fresh fingerprint.
  writeFileSync(join(f.project, "__proto__"), "changed");
  const after = fingerprint(f.project, reloaded.plan);
  assert.deepEqual(changedPaths(reloaded.revision, after), ["__proto__"]);
  assert.deepEqual(changedPaths(JSON.parse(JSON.stringify(reloaded.revision)), after), ["__proto__"]);
  assert.doesNotThrow(() => validateTask(JSON.parse(JSON.stringify(reloaded))), "a saved task with these names validates");
});

test("D1 stale review evidence cannot ship changed __proto__ content", (t) => {
  const f = withSpecialFiles(t);
  f.approve(); f.run("build"); f.run("check", { checkName: "unit" }); f.run("review");
  const task = f.get(), old = task.revision.digest;
  assert.equal(freshReview(task, old), true, "the review is fresh for the content it saw");
  writeFileSync(join(f.project, "__proto__"), "shipped later");
  const now = fingerprint(f.project, task.plan).digest;
  assert.notEqual(now, old, "the changed file changes the revision");
  assert.equal(freshReview(task, now), false, "the old review is stale for the changed content");
});

function plan2(blocks: string[][], paths: string[], integration = false) {
  const plan = examplePlan();
  plan.paths = paths; plan.integration = integration;
  plan.blocks = blocks.map((p, i) => ({ id: "block" + i, scope: "Block " + i, paths: p }));
  plan.risk = { level: "standard", reason: "Contained", paths: [paths[0]], verification: ["Check"] };
  return plan;
}
test("D2 overlapping ownership across distinct blocks: equal, ancestor in both orders, mixed case", () => {
  const rejected: [string[][], string[]][] = [
    [[["src/a.ts"], ["src/a.ts"]], ["src/a.ts"]],
    [[["src"], ["src/a.ts"]], ["src", "src/a.ts"]],
    [[["src/a.ts"], ["src"]], ["src", "src/a.ts"]],
    [[["SRC"], ["src/a.ts"]], ["SRC", "src/a.ts"]],
    [[["src/a.ts"], ["Src"]], ["Src", "src/a.ts"]],
    [[["Src/A.ts"], ["src/a.TS"]], ["Src/A.ts", "src/a.TS"]],
    [[["x/y"], ["other"], ["X/y/z/w.ts"]], ["x/y", "other", "X/y/z/w.ts"]],
  ];
  for (const [blocks, paths] of rejected) {
    assert.throws(() => admitNewPlan(plan2(blocks, paths)), /plan\.integration:.*overlapping/, JSON.stringify(blocks));
    assert.doesNotThrow(() => admitNewPlan(plan2(blocks, paths, true)), "integration declared admits it: " + JSON.stringify(blocks));
  }
});
test("D2 controls: src and src2, sibling files and one block's own paths are not overlap", () => {
  const ok: [string[][], string[]][] = [
    [[["src"], ["src2"]], ["src", "src2"]],
    [[["src/a.ts"], ["src/b.ts"]], ["src/a.ts", "src/b.ts"]],
    [[["src", "src/a.ts"]], ["src", "src/a.ts"]],
    [[["lib/a"], ["lib/ab"]], ["lib/a", "lib/ab"]],
  ];
  for (const [blocks, paths] of ok) assert.doesNotThrow(() => admitNewPlan(plan2(blocks, paths)), JSON.stringify(blocks));
});

test("D3 renaming or removing a completed check keeps history through the real store; new checks need fresh evidence", (t) => {
  const f = fixture(t);
  f.approve(); f.run("build"); f.run("check", { checkName: "unit" });
  const before = f.get();
  assert.equal(before.checks.length, 1);
  assert.doesNotThrow(() => f.apply({ type: "plan", plan: { ...f.plan, checks: ["unit2"] } }, f.actors.planner), "the revision that renames the check is accepted");
  const revised = f.get();
  assert.deepEqual(revised.plan.checks, ["unit2"]);
  assert.deepEqual(revised.checks.map((c) => c.name), ["unit"], "the completed check stays in history");
  const reloaded = createTaskStore(f.root, () => f.project).get("tab1")!;
  assert.deepEqual(reloaded.checks, revised.checks, "history survives a reload");
  assert.equal(reloaded.planVersion, before.planVersion + 1);
  f.approve();
  assert.equal(allChecksPassed(f.get(), f.get().revision.digest), false, "the new check has no evidence yet, the old one does not count");
  assert.throws(() => f.run("check", { checkName: "unit" }), /Unknown required check/, "a removed check cannot be recorded again");
  f.run("check", { checkName: "unit2" });
  assert.equal(allChecksPassed(f.get(), f.get().revision.digest), true, "the new check passes with its own evidence");
  assert.deepEqual(f.get().checks.map((c) => c.name), ["unit", "unit2"]);
});

test("D3 a current-plan check outside the current plan is still refused on load", (t) => {
  const f = fixture(t);
  f.approve(); f.run("build"); f.run("check", { checkName: "unit" });
  const forged = structuredClone(f.get());
  forged.plan.checks = ["other"];
  assert.throws(() => validateTask(forged), /Unknown check/);
  const fakeExecution = structuredClone(f.get());
  fakeExecution.checks[0].name = "ghost";
  assert.throws(() => validateTask(fakeExecution), /Unknown check/);
  const orphan = structuredClone(f.get());
  orphan.checks[0].executionId = "no-such-run";
  assert.throws(() => validateTask(orphan), /Invalid execution evidence reference/, "provenance is still checked");
});
