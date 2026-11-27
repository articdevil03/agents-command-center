import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./pack-a-fix8-fixture.ts";
import { taskToolOutput } from "../server/main/task-tool-output.ts";

test("F-108: the server names inspection before asking for rough approval", async (t) => {
  const f = await setup(t, { visibleWork: true }); f.approve(); f.run("rough"); f.run("visualCheck");
  f.tab.fixedCrew!.preferences.coder = { source: "user", assignment: f.seats.coder! };
  const read = () => f.tool("get_fixed_task");
  assert.match((await read()).nextStep, /^The Leader still has to inspect the rough\. Run and verify that inspection next\. The Approve rough button appears after/);
  await assert.rejects(() => f.tool("request_task_action", { expected: f.expected(), kind: "polish", brief: "Polish" }), /The Leader still has to inspect the rough\. Run and verify that inspection next\. The Approve rough button appears after/);
  assert.equal(f.get().ownerRoughApproval, null);
  f.run("inspect"); assert.match((await read()).nextStep, /^Approve the rough/);
  f.apply({ type: "approveRough", roughRevision: f.get().roughRevision! }, f.actors.owner);
  assert.equal(f.get().ownerRoughApproval!.revision, f.get().revision.digest);
  assert.doesNotThrow(() => f.action("polish"));
});

test("long task output returns bounded lossless detail pages", () => {
  const run: any = { id: "long-run", kind: "inspect", evidence: ["😀\\\"\n".repeat(9000)] };
  const expected = JSON.stringify({ execution: run, taskExecution: null });
  let offset = 0, combined = "", pages = 0;
  do {
    const page: any = taskToolOutput(null, [run], run.id, undefined, offset);
    assert.equal(typeof page.text, "string", "long task output must return a JSON text page");
    assert.ok(page.text.length <= 8000, "task output page must be bounded to 8000 characters");
    assert.equal(page.offset, offset); assert.equal(page.totalLength, expected.length);
    assert.ok(page.text.length > 0, "page makes progress"); combined += page.text; pages++;
    if (page.nextOffset === null) break;
    assert.ok(page.nextOffset > offset); offset = page.nextOffset;
  } while (pages < 100);
  assert.ok(pages > 1 && pages < 100); assert.equal(combined, expected); assert.deepEqual(JSON.parse(combined).execution, run);
  assert.throws(() => taskToolOutput(null, [run], run.id, undefined, expected.length), /Offset is outside/);
});
