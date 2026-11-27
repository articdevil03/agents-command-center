import "./pack-b-isolation.ts";
import { SCRATCH_FOLDERS } from "../server/fixed-crew/task-scratch.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { fixedServer, plan } from "./fixed-crew-execution-helpers.ts";
import { path } from "../server/fixed-crew/task-values.ts";
import { socketGitFixture } from "./pack26-review1-run2-git-helpers.ts";
import { writeFileSync } from "node:fs";

test("real fixed launches allocate per-run scratch and deliver exact paths and temporary env to the worker", { timeout: 120_000 }, async () => {
  const f = await fixedServer();
  try {
    async function inspect(runId: string, taskId: string | null) {
      const rowPath = join(f.server.data, "scratch", "fixed", `${runId}.json`);
      assert.ok(existsSync(rowPath), "launch setter must durably allocate scratch before starting the worker");
      const row = JSON.parse(readFileSync(rowPath, "utf8"));
      const expected = join(f.server.work, ".command-center-scratch", "fixed", runId);
      assert.equal(row.root, expected); assert.equal(row.state, "ready"); assert.equal(row.taskId, taskId);
      const worker = await f.c.wait(() => f.observation(runId), "fake worker received the real prompt");
      const prefix = `.command-center-scratch/fixed/${runId}/evidence/`;
      for (const text of [expected, join(expected, SCRATCH_FOLDERS.evidence), join(expected, SCRATCH_FOLDERS.browser), join(expected, SCRATCH_FOLDERS.temp), `--user-data-dir="${join(expected, SCRATCH_FOLDERS.browser)}"`]) {
        assert.ok(worker.brief.includes(text), `worker prompt must contain assigned path ${text}`);
      }
      assert.equal(SCRATCH_FOLDERS.browser, "b", "the browser folder stays short for Windows Chrome path limits");
      assert.ok(worker.brief.includes("If the browser reports a path-too-long or cannot create the profile, stop, say so in your report and do not write a profile anywhere else."), "worker prompt must carry the path-too-long stop sentence");
      assert.equal(row.evidencePrefix, prefix, "the ledger assigns the exact evidence prefix even to read-only roles");
      path(prefix + "rough.png");
      for (const part of Object.values(SCRATCH_FOLDERS)) assert.ok(lstatSync(join(expected, part)).isDirectory());
      const env = { TEMP: join(expected, SCRATCH_FOLDERS.temp), TMP: join(expected, SCRATCH_FOLDERS.temp), TMPDIR: join(expected, SCRATCH_FOLDERS.temp) };
      assert.deepEqual(worker.tempEnv, env, "actual worker receives all three task-owned temporary variables");
      assert.deepEqual(f.spawnCapture(runId).tempEnv, env, "real runner spawn environment carries task temp");
      await f.ended(runId);
    }
    f.worker({ plan: plan() });
    const start = await f.tool("begin_planning", { expected: null, brief: "Inspect and plan" });
    assert.equal(start.ok, true, start.text); await inspect(start.value.runId, null);
    const accepted = await f.tool("accept_planner_report", { expected: null, runId: start.value.runId });
    assert.equal(accepted.ok, true, accepted.text); await f.approve();
    f.worker({});
    const build = await f.action("build", { brief: "Build approved file" });
    assert.equal(build.ok, true, build.text); await inspect(build.value.runId, f.task().id);
    const environment = await f.control("environment");
    for (const name of ["TEMP", "TMP", "TMPDIR"]) assert.ok(!String(environment[name]).includes(".command-center-scratch"), "server and Leader environment must stay unchanged");
  } finally { await f.close(); }
});

test("unrelated runner launches receive no task temporary overrides", async () => {
  const { commandEnv } = await import("../server/runner/command.ts");
  assert.deepEqual(commandEnv({ cli: "claude" } as any, "brief"), {});
  assert.deepEqual(commandEnv({ cli: "codex" } as any, "brief"), { CC_BRIEF_PATH: "brief" });
});
test("a held scratch discovery precedes worker startup and preserves the mode-change brake", { timeout: 60_000 }, async () => {
  const f = await socketGitFixture();
  let pending: ReturnType<typeof f.action> | undefined;
  try {
    writeFileSync(join(f.server.temp, "git-process-options.json"), JSON.stringify({ hold: "rev-parse", releaseMs: 20_000 }));
    f.worker({});
    const before = f.children().filter((row: any) => row.worker && row.event === "start").length;
    pending = f.action("check");
    pending.catch(() => {});
    await f.waitHeld();
    assert.equal(f.children().filter((row: any) => row.worker && row.event === "start").length, before, "no worker starts before scratch is ready");
    const mode = await f.c.request({ type: "setPermissionMode", tabId: "fixed", mode: "plan", confirm: false });
    assert.equal(mode.ok, false); assert.match(mode.message, /current turn first/);
    f.release();
    const result = await pending;
    assert.equal(result.ok, true, result.text); await f.ended(result.value.runId);
    const row = JSON.parse(readFileSync(join(f.server.data, "scratch", "fixed", result.value.runId + ".json"), "utf8"));
    assert.equal(row.state, "ready"); assert.ok(f.observation(result.value.runId).brief.includes(row.root));
    assert.ok(f.observation(result.value.runId).brief.includes(row.evidencePrefix + "unit.log"), "the check report example uses this run's managed prefix");
  } finally { f.release(); await pending?.catch(() => {}); await f.close(); }
});


test("planning starts despite a Git discovery failure at the process boundary", { timeout: 60_000 }, async () => {
  const f = await fixedServer({ gitProcess: true, extra(paths) {
    writeFileSync(join(paths.bin, "git.exe"), "process boundary fixture, never executed");
    writeFileSync(join(paths.temp, "git-process-options.json"), JSON.stringify({ exit: 129 }));
  } });
  try {
    const result = await f.tool("begin_planning", { expected: null, brief: "Plan despite unavailable Git" });
    assert.equal(result.ok, true, result.text);
    await f.ended(result.value.runId);
    const worker = f.observation(result.value.runId);
    assert.ok(worker, "planning worker must actually start");
    assert.match(worker.brief, /Shipping choices unavailable: .*Keep local is still possible/);
  } finally { await f.close(); }
});
