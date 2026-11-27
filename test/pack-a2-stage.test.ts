import test from "node:test";
import assert from "node:assert/strict";
import { editorTestMs, J, withPage, skipped, deliver, deliverState, taskFixture } from "./pack18-editor-harness.ts";

test("S1 real task panel labels describe live and verified runs, never a stale stage", { timeout: editorTestMs(120_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, waitFor, discovered, fixed, work }) => {
    let revision = 20;
    const show = async (task: any, label: string) => {
      task.recordRevision = ++revision;
      const from = await ev("window.__sent.length");
      await deliverState(ev, discovered, `{const tab=state.projects[0].tabs.find((t)=>t.id===${J(fixed.id)});tab.fixedTask=${J({ taskId: task.id, planVersion: task.planVersion, detailRevision: task.recordRevision, stage: task.stage })}}`);
      await waitFor(`window.__sent.slice(${from}).some((m)=>m.type==="getFixedTask")`, "task request");
      const request = await ev(`window.__sent.slice(${from}).filter((m)=>m.type==="getFixedTask").at(-1)`);
      await deliver(ev, { type: "fixedTask", requestId: request.requestId, tabId: fixed.id, task });
      assert.equal(await ev('document.querySelector("#fixedView .fct-ttl")?.textContent'), `Task · ${label}`, `${label}: truthful panel title`);
    };
    const base = taskFixture(work, fixed.id, "inspected"), template = base.executions[0];
    const run = (kind: string, extra = {}) => ({ ...template, id: `run-${kind}`, kind, ...extra });
    for (const [kind, label] of Object.entries({ build: "Building", visualCheck: "Visual check", inspect: "Inspecting rough", checkpoint: "Creating checkpoint", publish: "Publishing", rough: "Rough in progress", polish: "Polishing", check: "Running checks", review: "In review", final: "Final review", fix: "Fixing", commit: "Shipping", push: "Shipping" })) {
      for (const status of ["running", "reserved"]) await show({ ...structuredClone(base), executions: [...base.executions, run(kind, { status, verified: false })] }, label);
    }
    for (const [kind, label] of Object.entries({ build: "Build done", visualCheck: "Visual check done", checkpoint: "Checkpoint saved", publish: "Published", push: "Pushed", commit: "Committed", final: "Final review done", review: "Review done", check: "Checks done", polish: "Polish done", inspect: "Rough ready", rough: "Rough in progress", fix: "Fix done" })) {
      await show({ ...structuredClone(base), stage: "fix", executions: [run(kind)] }, label);
    }
    const nonVisible = { ...structuredClone(base), stage: "planned", plan: { ...base.plan, visibleWork: false } };
    for (const status of ["running", "reserved"]) await show({ ...nonVisible, executions: [run("push"), run("build", { status, verified: false })] }, "Building");
    await show({ ...nonVisible, executions: [run("build")] }, "Build done");
    for (const extra of [{ status: "failed" }, { planVersion: 0 }]) await show({ ...nonVisible, executions: [run("build", extra)] }, "Planned");
    for (const status of ["running", "reserved", "success"]) await show({ ...nonVisible, executions: [run("build"), run("assist", { status })] }, "Build done");
    await show({ ...structuredClone(base), executions: [run("review")], openFixIds: ["F1"], findings: [{ id: "F1", real: true, text: "Fix" }], triage: { F1: { outcome: "FIX", reason: "Wrong" } } }, "Fixes needed");
    for (const status of ["success", "failed"]) await show({ ...structuredClone(base), executions: [run("commit"), run("push", { status, verified: false })] }, "Committed");
    await show({ ...structuredClone(base), executions: [run("push"), run("fix", { planVersion: 0, status: "running" })] }, "Pushed");
    await show({ ...structuredClone(base), stage: "complete", executions: [run("push", { status: "running" })] }, "Complete");
    await show({ ...structuredClone(base), archived: true }, "Complete");
    await show({ ...structuredClone(base), stage: "interrupted" }, "Interrupted");
    await show({ ...structuredClone(base), stage: "planned", executions: [] }, "Planned");
    await show({ ...structuredClone(base), stage: "fix", executions: [] }, "Planned");
    assert.deepEqual(await ev("window.__ccErrors"), []);
  });
});
