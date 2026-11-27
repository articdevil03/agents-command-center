import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setup, state, fixedTaskMessages } from "./pack-a-fix8-fixture.ts";
import { shippingOffer } from "../server/fixed-crew/task-shipping.ts";
import { launchFixedAction } from "../server/main/fixed-task-tools.ts";
import { fixedArchiveRuntimeBlocked, fixedArchiveRuntimeReasons, waitForFixedArchiveRuntime } from "../server/main/fixed-task-launch.ts";
import { fixedGitOperations } from "../server/main/fixed-task-actions.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { fixedLeaderSpecs } from "../server/main/fixed-task-tools.ts";
import { setEnv } from "./temp-root.ts";

const { runSeat, isRunning } = await import("../server/runner.ts");
const restore = setEnv({ CC_TEST_FAKE_CLI: "1" });
const { setGitProcessBoundaryForTests } = await import("../server/fixed-crew/git-process.ts");
setGitProcessBoundaryForTests({ spawn, watch: () => ({ sweep: async () => 0, failed: 0 }) as any });
after(() => { setGitProcessBoundaryForTests(); restore(); });

test("Finish immediately after real app commit and push", async (t) => {
  const f = await setup(t, { shipping: [] });
  for (const [slot, assignment] of Object.entries(f.seats)) f.tab.fixedCrew!.preferences[slot].assignment = assignment;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: f.project, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-b", "main"); git("config", "user.name", "Finish test"); git("config", "user.email", "finish@example.com");
  git("add", "a.txt"); git("commit", "-m", "fixture");
  const remote = join(f.root, "remote.git"); mkdirSync(remote); git("init", "--bare", remote); git("remote", "add", "origin", remote);
  const offer = await shippingOffer(f.tab.id, f.project);
  await new Map(fixedTaskMessages()).get("approveFixedPlan")!(f.ws, { type: "approveFixedPlan", ...f.expected(), shipping: ["commit", "push"], offerDigest: offer.digest });
  for (const kind of ["build", "check", "review"] as const) f.journalRun(f.run(kind, kind === "check" ? { checkName: "unit" } : {}));
  const journal = executionJournal(f.root, f.tab.id);
  for (const run of journal.executions) run.consumed = true;
  journal.executions.push({ ...journal.executions[0], id: f.get().coordinatorSessions[0], role: "planner", selectedSlot: "planner", kind: "planning", taskId: null, planVersion: 0 });
  saveJournal(f.root, f.tab.id, journal);
  for (const kind of ["commit", "push"] as const) {
    const result = await launchFixedAction(f.actor, f.expected(), { kind, route: "normal", change: "none" }, "Ship reviewed work");
    await f.tool("verify_task_evidence", { expected: f.expected(), runId: result.runId });
  }
  // The real desktop refreshes shipping choices after the push state broadcast.
  // Start that real browser entry point without awaiting it, just as the UI does.
  const reading = new Map(fixedTaskMessages()).get("getFixedTask")!(f.ws, { type: "getFixedTask", requestId: "post-push-refresh", tabId: f.tab.id });
  assert.deepEqual(fixedArchiveRuntimeReasons(f.tab.id), [{ message: "a Git operation is still being recorded.", transient: true }]);
  let finished;
  try {
    await assert.doesNotReject(async () => { finished = await f.tool("finish_fixed_task", { expected: f.expected(), reason: "Reviewed and pushed" }); }, "Finish must wait for the post-push card refresh without a user retry");
  } finally { await reading; }
  assert.equal(finished.task, null, "Finish immediately after the push must archive without a user retry");
  assert.equal(f.store.get(f.tab.id), null);
  assert.equal(git("--git-dir", remote, "rev-parse", "refs/heads/main"), git("rev-parse", "HEAD"));
});

const messages = {
  saving: "the project is saving. Wait for the save to finish, then try Finish again.",
  approval: "an approval card is still open. Resolve the approval card, then try Finish again.",
  git: "a Git operation is still being recorded.",
  context: "a worker run is still being released (helper run).",
  unknown: "a Git process end is not confirmed. Confirm the process has ended before retrying Finish.",
  worker: "a worker run is still running (helper run). Wait for the worker to end, then try Finish again.",
};
for (const cause of ["saving", "approval", "git", "context", "unknown", "worker"] as const) {
  test(`Finish refuses and names ${cause}`, async (t) => {
    const f = await setup(t, { shipping: [] });
    const transient = cause === "git" || cause === "context";
    const logs: string[] = [];
    t.mock.method(console, "error", (message: string) => logs.push(message));
    let worker: any;
    if (cause === "worker") {
      worker = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), exitCode: null });
      const started = runSeat({ runId: "finish-worker", tabId: f.tab.id, seatKey: `${f.tab.id}.helper`, slotId: "helper", name: "Helper",
        cli: "codex", model: "gpt-6.1-sol", effort: "low", folder: f.project, canWrite: false, startedAt: Date.now() },
        "Hold for Finish", { onOutput() {}, onStatus() {} }, (() => worker) as any);
      assert.equal(started.ok, true, JSON.stringify(started));
      state.runContexts.set("finish-worker", { tabId: f.tab.id, slot: "helper", run: { runId: "finish-worker" } } as any);
      t.after(async () => {
        worker.stdout.end(); worker.stderr.end(); worker.exitCode = 0; worker.emit("close", 0);
        await new Promise(resolve => setImmediate(resolve));
        state.runContexts.delete("finish-worker");
        assert.equal(isRunning("finish-worker"), false, "owned fake worker is released");
      });
    }
    let operation: ReturnType<typeof fixedGitOperations.register> | undefined;
    if (cause === "saving") state.savingTabs.set(f.tab.id, 1);
    if (cause === "approval") state.pendingApprovals.set("finish-test", { tabId: f.tab.id, origin: { kind: "seat", slot: "helper", runId: "approval-test" } } as any);
    if (cause === "context") state.runContexts.set("ended", { tabId: f.tab.id, slot: "helper", run: { runId: "ended" } } as any);
    if (cause === "git" || cause === "unknown") {
      operation = fixedGitOperations.register("finish-git", f.tab.id, f.actor.instance);
      if (cause === "unknown") operation.treesEnded = false;
    }
    t.after(() => {
      state.savingTabs.delete(f.tab.id); state.pendingApprovals.delete("finish-test"); state.runContexts.delete("ended");
      if (operation) { operation.terminal = true; operation.finalized = true; operation.treesEnded = true; fixedGitOperations.complete(operation); }
    });
    const get = t.mock.method(f.store, "get");
    assert.equal(fixedArchiveRuntimeBlocked(f.tab.id), true);
    assert.equal(get.mock.callCount(), 0, "boolean runtime check must not clone the task");
    get.mock.restore();
    const reasons = fixedArchiveRuntimeReasons(f.tab.id);
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const start = Date.now();
    const spec = fixedLeaderSpecs(f.tab.id, f.actor.instance).find(s => s.name === "finish_fixed_task")!;
    const result = spec.handler({ expected: f.expected(), reason: "Refuse actual blocker" }).then(() => null, (error: Error) => ({ error, elapsed: Date.now() - start }));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    for (let i = 0; i < 60; i++) { t.mock.timers.tick(250); await Promise.resolve(); }
    const refused = await result;
    assert.ok(refused, `${cause} must refuse`);
    assert.equal(refused.elapsed, transient ? 15_000 : 0, `${cause}: real blockers refuse immediately; recording waits are bounded`);
    assert.deepEqual(reasons, [{ message: messages[cause], transient }]);
    assert.equal(refused.error.message, `Finish was refused: ${messages[cause]}${transient ? " Try again in a few seconds." : ""}`);
    assert.deepEqual(logs, transient ? [`Finish wait expired: tab=${f.tab.id}; waited=15000ms; ${messages[cause]}`] : [], "only expired registrations log once, with tab, cause and wait duration");
    assert.ok(f.store.get(f.tab.id), "a refused Finish retains the task");
    t.mock.timers.reset();
  });
}

test("Finish wait ends immediately when an approval opens during recording", async (t) => {
  const f = await setup(t);
  const operation = fixedGitOperations.register("wait-approval", f.tab.id, f.actor.instance);
  t.after(() => { state.pendingApprovals.delete("during-wait"); operation.terminal = true; operation.finalized = true; fixedGitOperations.complete(operation); });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const pending = waitForFixedArchiveRuntime(f.tab.id);
  state.pendingApprovals.set("during-wait", { tabId: f.tab.id, origin: { kind: "seat", slot: "helper", runId: "approval-test" } } as any);
  t.mock.timers.tick(250);
  assert.deepEqual(await pending, [{ message: messages.git, transient: true }, { message: messages.approval, transient: false }]);
  t.mock.timers.reset();
});
