import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./pack-a-fix8-fixture.ts";
import { taskToolOutput } from "../server/main/task-tool-output.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { ACTIONS } from "../server/fixed-crew/task-types.ts";

async function readAll(f: any, fieldPath: string[]) {
  let text = "", offset: number | null = 0;
  while (offset !== null) {
    const page = await f.tool("get_fixed_task", { fieldPath, offset });
    if (!Object.hasOwn(page, "text")) return page.value;
    assert.equal(page.offset, offset); text += page.text; offset = page.nextOffset;
    if (offset === null) assert.equal(text.length, page.totalLength);
  }
  return JSON.parse(text).value;
}

test("P4 normal task output retains history and includes the next step", async (t) => {
  const f = await setup(t);
  assert.deepEqual(taskToolOutput(f.get(), []), { task: f.get(), executions: [], nextStep: "The owner must approve the plan." });
});

test("Q2 filtered check and execution hints select the stored row whose head is shown", async (t) => {
  const f = await setup(t); f.approve();
  const task = f.get();
  const evidence = (i: number) => Array.from({ length: 140 }, (_, n) => `row-${i}-evidence-${n}-` + "x".repeat(35));
  task.checks = Array.from({ length: 30 }, (_, i) => ({ name: "unit", revision: task.revision.digest, executionId: `check-${i}`, evidence: evidence(i) }));
  const executions: any[] = Array.from({ length: 30 }, (_, i) => ({ id: `run-${i}`, kind: "check", evidence: evidence(i) }));
  executions[29].evidence = Array.from({ length: 1200 }, (_, i) => `latest-run-evidence-${i}-` + "x".repeat(30));
  const originalInputs = structuredClone({ task, executions });
  const output: any = taskToolOutput(task, executions);
  assert.ok(JSON.stringify(output).length < 38_000);
  const hints: any[] = [];
  const visit = (value: any) => {
    if (!value || typeof value !== "object") return;
    if (value.head && value.fieldPath) hints.push(value);
    Object.values(value).forEach(visit);
  };
  visit(output);
  for (const prefix of ["task.checks.", "executions."]) {
    const rows = hints.filter(hint => hint.fieldPath.join(".").startsWith(prefix));
    assert.ok(rows.length, `${prefix}: filtered array hints FOUND`);
    assert.ok(rows.every(hint => Number(hint.fieldPath[prefix === "executions." ? 1 : 2]) >= 18), `${prefix}: original indexes survive filtering`);
    for (const hint of rows) {
      let original: any = { task, executions };
      for (const key of hint.fieldPath) original = original[key];
      let offset: number | null = 0, text = "", read: any;
      while (offset !== null) {
        const page: any = taskToolOutput(task, executions, undefined, hint.fieldPath, offset);
        if (!Object.hasOwn(page, "text")) { read = page.value; break; }
        text += page.text; offset = page.nextOffset;
      }
      if (text) read = JSON.parse(text).value;
      assert.deepEqual(read, original, "hint reads the exact stored value");
      assert.ok(JSON.stringify(read).startsWith(hint.head), `${hint.fieldPath.join(".")}: hint head belongs to the stored row`);
    }
  }
  assert.deepEqual({ task, executions }, originalInputs, "compaction leaves all stored rows intact");
});

for (const [count, longReasons, criteria] of [[120, true, false], [300, false, false], [0, false, true]] as const) {
  test(`P4 real task remains readable with ${count} findings, long reasons ${longReasons}, criteria ${criteria}`, async (t) => {
    const f = await setup(t, criteria ? { criteria: Array.from({ length: 60 }, (_, i) => `Criterion ${i}: ` + "c".repeat(2000)) } : {});
    f.approve();
    if (count) {
      f.run("build"); f.run("check", { checkName: "unit" });
      const review = f.action("review"); f.finish(review);
      f.verify(review, { findings: Array.from({ length: count }, (_, i) => ({ id: `large-${i}`, executionId: review, text: "Finding detail " + i, real: true, minimal: false })) });
      f.apply({ type: "triage", decisions: Array.from({ length: count }, (_, i) => ({ findingId: `large-${i}`, outcome: "PASS", reason: longReasons ? "r".repeat(2000) : "Accepted minor detail" })) }, f.actors.planner);
    }
    const full = f.get();
    let output: any;
    await assert.doesNotReject(async () => { output = await f.tool("get_fixed_task"); }, "oversized decisions must return a readable result instead of throwing");
    assert.ok(JSON.stringify(output).length < 38_000, "oversized decisions return bounded JSON instead of throwing");
    for (const key of ["stage", "ownerScopeApproval", "ownerRoughApproval", "roughRevision", "policySnapshot", "planDigest", "planVersion", "recordRevision"])
      assert.deepEqual(output.task[key], (full as any)[key], `${key}: protected decision fact`);
    assert.equal(output.task.revision.digest, full.revision.digest);
    assert.ok(output.pagedFields.length > 0, "paged decision fields are explicitly listed");
    assert.deepEqual(output.pagedFields.map((field: any) => field.size), output.pagedFields.map((field: any) => field.size).sort((a: number, b: number) => b - a), "largest fields are listed first");
    const fields: any[] = [];
    const visit = (value: any) => {
      if (!value || typeof value !== "object") return;
      if (value.cut?.startsWith("CUT:") && value.fieldPath) fields.push(value);
      for (const child of Object.values(value)) visit(child);
    };
    visit(output);
    assert.ok(fields.length > 0, "oversized fields are named with working selections");
    assert.ok(fields.some((field) => field.fieldPath.join(".").startsWith(criteria ? "task.plan" : "task.triage")
      || !longReasons && field.fieldPath.join(".") === "task.findings"), "large decision field is identified");
    for (const field of fields) {
      assert.equal(field.offset, 0); assert.ok(field.size > 0); assert.ok(field.head.length > 0);
      let original: any = { task: full, executions: [] };
      for (const key of field.fieldPath) original = original[key];
      assert.deepEqual(await readAll(f, field.fieldPath), original, field.fieldPath.join("."));
    }
    assert.deepEqual(f.get(), full, "bounded view never mutates stored decisions");
  });
}

test("Q2 sliced unchanged paths keep hints on their stored elements", async (t) => {
  const f = await setup(t); f.approve(); const task = f.get();
  const unchanged = Array.from({ length: 20 }, (_, i) => `covered/${i}/` + "x".repeat(3000));
  task.reviews = [{ evidence: [], unchanged }] as any;
  const output: any = taskToolOutput(task, []);
  const shown = output.task.reviews[0].unchanged.shown;
  assert.ok(Array.isArray(shown), "sliced unchanged paths FOUND");
  let cuts = 0;
  for (const [index, text] of shown.entries()) {
    const hint = /with (\{"fieldPath":[^}]+\}) and offset pages/.exec(text);
    if (!hint) continue;
    cuts++;
    const { fieldPath } = JSON.parse(hint[1]);
    assert.deepEqual(fieldPath, ["task", "reviews", "0", "unchanged", String(index)]);
    const read: any = taskToolOutput(task, [], undefined, fieldPath);
    assert.equal(read.value, unchanged[index], "sliced hint reads the stored element");
    assert.ok(text.startsWith(read.value.slice(0, 64)), "sliced hint head matches the read");
  }
  assert.ok(cuts > 0, "sliced element hints FOUND");
});

test("P4 final cut pages retained metadata without cutting approvals, gates or stage", async (t) => {
  const f = await setup(t); f.approve(); f.journalRun(f.run("build"));
  const journal = executionJournal(f.root, "tab1"), base = journal.executions[0];
  // Future adapter metadata at the journal boundary. Each kind remains in recentHistory.
  journal.executions = ACTIONS.map((kind, index) => ({ ...base, id: `metadata-${index}`, kind, name: "n".repeat(8192) }));
  saveJournal(f.root, "tab1", journal);
  const full = f.get();
  const result = await f.tool("get_fixed_task");
  assert.ok(JSON.stringify(result).length < 38_000, "final metadata cut keeps the total bounded");
  assert.deepEqual(result.executions.fieldPath, ["executions"]);
  for (const key of ["stage", "ownerScopeApproval", "ownerRoughApproval", "policySnapshot", "roughRevision"])
    assert.deepEqual(result.task[key], (full as any)[key], `${key}: final cut preserves the decision`);
  assert.equal(result.task.revision.digest, full.revision.digest);
  assert.equal(typeof result.nextStep, "string");
  assert.deepEqual(await readAll(f, result.executions.fieldPath), journal.executions);
});

test("P5 real detail pages preserve Unicode and JSON escapes at 7999, 8000 and 8001", async (t) => {
  const f = await setup(t); f.approve(); const id = f.run("build"); f.journalRun(id);
  const fieldPath = ["executions", "0", "report"];
  const prefix = JSON.stringify({ fieldPath, value: "" }).length - 2;
  for (const position of [7999, 8000, 8001]) for (const token of ["😀", "𝄞", "\u0000", "\n", '"', "\\"]) {
    const journal = executionJournal(f.root, "tab1");
    const report = "a".repeat(position - prefix) + token + "z".repeat(17000);
    (journal.executions[0] as any).report = report; saveJournal(f.root, "tab1", journal);
    const expected = JSON.stringify({ fieldPath, value: report });
    let text = "", offset: number | null = 0;
    while (offset !== null) {
      const page = await f.tool("get_fixed_task", { fieldPath, offset });
      assert.equal(page.offset, offset);
      assert.ok(page.text.length <= 8000 && page.text.length > 0);
      assert.equal(Buffer.from(page.text, "utf8").toString("utf8"), page.text, "page must never split a Unicode surrogate pair");
      for (let i = 0; i < page.text.length; i++) if (page.text[i] === "\\") {
        const end = i + (page.text[i + 1] === "u" ? 6 : 2);
        assert.ok(end <= page.text.length, "page must never split a JSON escape"); i = end - 1;
      }
      text += page.text;
      assert.equal(page.nextOffset, text.length < page.totalLength ? text.length : null, "offsets progress without loss or repetition");
      offset = page.nextOffset;
    }
    assert.equal(text, expected); assert.equal(JSON.parse(text).value, report);
  }
});
