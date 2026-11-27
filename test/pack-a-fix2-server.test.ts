import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";

type Fixture = Awaited<ReturnType<typeof fixedServer>>;
let sequence = 0;
async function message(f: Fixture, type: string, args: any = {}, tabId = "fixed") {
  const requestId = "fix2-" + ++sequence, from = f.c.messages.length;
  f.c.send({ type, requestId, tabId, ...args });
  return f.c.wait(() => f.c.messages.slice(from).find((m) => m.requestId === requestId), type);
}
async function gate(f: Fixture, gateId: string, enabled: boolean, tabId = "fixed") {
  f.c.send({ type: "selectTab", tabId });
  await f.c.wait(() => f.c.state().selectedTabId === tabId, "selected");
  const current = await message(f, "getWorkflowGates", {}, tabId);
  const reply = await message(f, "setTabGateOverride", { gateId, enabled, revision: current.revision, expected: f.expected(tabId),
    ...(enabled ? {} : { confirmation: { confirmed: true, consequence: GATE_CATALOG.find((g) => g.id === gateId)!.offConsequence } }) }, tabId);
  assert.equal(reply.type, "workflowGates", JSON.stringify(reply));
}
const revised = (label: string) => ({ ...plan(), scope: `Change the owned file, ${label}` });
// A Planner run that has finished and reported `report`, not yet accepted.
async function reported(f: Fixture, report: unknown) {
  f.worker({ plan: report });
  const begun = await f.tool("begin_planning", { expected: f.expected(), brief: "Revise the plan" });
  assert.equal(begun.ok, true, begun.text);
  await f.ended(begun.value.runId);
  return begun.value.runId as string;
}
const accept = (f: Fixture, runId: string) => f.tool("accept_planner_report", { expected: f.expected(), runId });

test("F1 a plan revision after a Leader-fallback build keeps a valid seat snapshot", { timeout: 180000 }, async () => {
  const f = await fixedServer({ assignments: { coder: null } });
  try {
    await f.planning(); await f.approve();
    await gate(f, "assigned-position", false); await f.approve(); f.worker({});
    const build = await f.action("build"); assert.equal(build.ok, true, build.text);
    await f.ended(build.value.runId);
    assert.equal((await f.verify(build.value.runId)).ok, true);
    assert.equal(f.task().seats.coder, undefined, "the coder role has no seat: the build used the Leader fallback");
    const accepted = await accept(f, await reported(f, revised("revised")));
    assert.equal(accepted.ok, true, accepted.text);
    const task = f.task();
    assert.equal(task.planVersion, 2, "the changed plan was published");
    assert.equal(Object.hasOwn(task.seats, "coder") && task.seats.coder === undefined, false, "no undefined seat entry");
    assert.equal(f.c.tab("fixed").fixedTask.blocked, undefined, "the task validates and is not held");
    assert.ok(task.executions.some((run: any) => run.role === "coder" && run.assignment), "the fallback run keeps its own assignment");
  } finally { await f.close(); }
});

test("F2 a task saved before policy snapshots accepts a Planner report; only this tab's gates make it stale", { timeout: 240000 }, async () => {
  const f = await fixedServer({ secondTab: true });
  try {
    await f.planning();
    await f.restart(() => {
      const path = join(f.server.data, "tasks", "fixed.json"), saved = JSON.parse(readFileSync(path, "utf8"));
      delete saved.policySnapshot; delete saved.gateSkips; delete saved.finishedWithGatesOff;
      writeFileSync(path, JSON.stringify(saved));
    });
    assert.equal(f.task().policySnapshot, undefined, "the historical task has no policy snapshot");
    const first = await accept(f, await reported(f, revised("first")));
    assert.equal(first.ok, true, "historical task: " + first.text);
    const other = await reported(f, revised("second"));
    await gate(f, "ordinary-review", false, "fixed-second");
    const unrelated = await accept(f, other);
    assert.equal(unrelated.ok, true, "a gate change in another tab keeps the report acceptable: " + unrelated.text);
    const own = await reported(f, revised("third"));
    await gate(f, "ordinary-review", false, "fixed");
    const stale = await accept(f, own);
    assert.equal(stale.ok, false); assert.match(stale.text, /stale policy revision/);
  } finally { await f.close(); }
});
