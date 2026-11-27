import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup } from "./pack-a-fix8-fixture.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";

test("M5 real task tool compacts project and history growth, preserves decisions and pages huge fields", async (t) => {
  const files = Array.from({ length: 450 }, (_, i) => `covered/path-${i}.ts`);
  const f = await setup(t, { paths: ["a.txt", "covered"], blocks: [{ id: "b1", scope: "Task", paths: ["a.txt", "covered"] }] });
  mkdirSync(join(f.project, "covered"));
  for (let i = 0; i < files.length; i++) writeFileSync(join(f.project, "covered", `path-${i}.ts`), `file ${i}`);
  f.approve();
  for (let i = 0; i < 12; i++) {
    const id = f.run("build"); f.journalRun(id);
    if (!i) f.run("check", { checkName: "unit" });
    const review = f.action("review"); f.finish(review);
    f.verify(review, { findings: [{ id: `finding-${i}`, executionId: review, text: "Long finding " + "x".repeat(8000), real: true, minimal: false }], unchanged: files });
    f.apply({ type: "triage", decisions: [{ findingId: `finding-${i}`, outcome: "PASS", reason: "Accepted cosmetic detail" }] }, f.actors.planner);
  }
  const journal = executionJournal(f.root, "tab1");
  for (const run of journal.executions) { (run as any).brief = "b".repeat(10000); (run as any).report = "r".repeat(30000); }
  saveJournal(f.root, "tab1", journal);
  const full = f.get();
  let result: any;
  await assert.doesNotReject(async () => { result = await f.tool("get_fixed_task"); }, "large project must remain readable");
  assert.ok(JSON.stringify(result).length < 38_000, "worst-case tool output stays below target");
  assert.equal(result.task.revision.files.count, files.length + 2, "revision file map is compacted");
  for (const key of ["stage", "plan", "ownerScopeApproval", "ownerRoughApproval", "roughRevision", "policySnapshot", "triage"])
    assert.deepEqual(result.task[key], (full as any)[key], `${key}: complete decision field`);
  assert.equal(result.task.revision.digest, full.revision.digest);
  assert.equal(result.task.executions.at(-1).status, full.executions.at(-1)!.status);
  assert.match(JSON.stringify(result), /CUT:.*fieldPath/);
  for (const selector of [{ runId: journal.executions.at(-1)!.id }, { fieldPath: ["executions", "0", "report"] }]) {
    let text = "", offset = 0, total = 0;
    do {
      const page = await f.tool("get_fixed_task", { ...selector, offset });
      assert.ok(JSON.stringify(page).length < 20_000, "detail page is bounded including JSON escaping");
      assert.equal(page.offset, offset); text += page.text; total = page.totalLength; offset = page.nextOffset;
    } while (offset !== null);
    assert.equal(text.length, total, "every detail byte reachable");
    const decoded = JSON.parse(text);
    if ("runId" in selector) assert.deepEqual(decoded.execution, journal.executions.at(-1));
    else assert.equal(decoded.value, (journal.executions[0] as any).report);
  }
  assert.deepEqual(f.get(), full, "compaction never changes storage");
});

