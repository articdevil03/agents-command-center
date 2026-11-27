import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./pack-a-fix8-fixture.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";

test("M5 detail reads are bounded and every character is reachable by offset", async (t) => {
  const f = await setup(t); f.approve();
  const id = f.run("build"); f.journalRun(id);
  const journal = executionJournal(f.root, "tab1");
  (journal.executions[0] as any).report = 'Quoted " report with \\ escapes. '.repeat(3000);
  saveJournal(f.root, "tab1", journal);
  for (const selection of [{ runId: id }, { fieldPath: ["executions", "0", "report"] }]) {
    let text = "", offset: number | null = 0;
    while (offset !== null) {
      const page = await f.tool("get_fixed_task", { ...selection, offset });
      assert.ok(JSON.stringify(page).length < 20_000, "detail page stays below 20,000 characters");
      assert.match(page.cut, /CUT:.*nextOffset/); assert.equal(page.offset, offset);
      text += page.text; offset = page.nextOffset;
      if (offset === null) assert.equal(text.length, page.totalLength);
    }
    const full = JSON.parse(text);
    assert.deepEqual("runId" in selection ? full.execution : full.value,
      "runId" in selection ? journal.executions[0] : (journal.executions[0] as any).report);
  }
});

test("M5 generic compaction handles new map payloads and links filtered runs by identity", async (t) => {
  const f = await setup(t); f.approve();
  for (let i = 0; i < 18; i++) f.journalRun(f.run("build"));
  const journal = executionJournal(f.root, "tab1");
  for (const run of journal.executions) (run as any).report = "r".repeat(8000);
  (journal.executions.at(-1) as any).customPayload = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`key-${i}`, "x".repeat(96)]));
  saveJournal(f.root, "tab1", journal);
  let result: any;
  await assert.doesNotReject(async () => { result = await f.tool("get_fixed_task"); });
  assert.ok(JSON.stringify(result).length < 38_000, "generic payload guard stays below target");
  assert.ok(result.executions.length < journal.executions.length, "history really was filtered");
  for (const run of result.executions) if (run.report) {
    assert.match(run.report, /CUT:/); assert.ok(run.report.includes(`"runId":"${run.id}"`), "cut run points to its actual identity, never a compacted array index");
  }
  const latest = result.executions.at(-1), original = journal.executions.at(-1)!;
  assert.equal(latest.customPayload.count, 1000, "unknown project-sized map is compacted");
  assert.equal(latest.customPayload.runId, latest.id);
  for (const [key, value] of Object.entries(original)) if (!["report", "customPayload"].includes(key)) assert.deepEqual(latest[key], value, `latest decision ${key} stays complete`);
  assert.deepEqual(result.task.triage, f.get().triage);
});
