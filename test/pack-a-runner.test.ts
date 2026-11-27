import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, unlinkSync, rmdirSync, lstatSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, delimiter, dirname } from "node:path";
import { runner, makeRun, FakeProc, captureCallbacks, spawnReturning, runArtifact } from "./runner-helpers.ts";
import { setEnv } from "./temp-root.ts";
import { listProcesses, killPid, createTreeTracker, setProcessTreeForTests, drainProcessTreeHelpers, LIST_TIMEOUT_MS } from "../server/leader-common/process-tree.ts";
import { windowsPowerShellPath } from "../server/leader-common/cli-path.ts";
import { recoveryPath, readEndReceipt } from "../server/leader-common/process-receipts.ts";

test("Claude command needs no brief path; Codex and OpenCode commands retain byte-exact delivery", () => {
  const path = "C:/private logs/brief.txt";
  const claude = makeRun({ cli: "claude", model: "claude-opus-5-5[1m]", effort: "medium", canWrite: true });
  assert.equal(runner.buildCommand(claude, path), "claude -p --model claude-opus-5-5[1m] --effort medium --permission-mode acceptEdits --output-format stream-json --verbose");
  assert.deepEqual(runner.commandEnv(claude, path), {});
  assert.equal(runner.buildCommand(makeRun(), path), 'codex exec --skip-git-repo-check --model gpt-6-sol -c model_reasoning_effort=high --sandbox read-only "Read the file at %CC_BRIEF_PATH% and follow it exactly as your instructions."');
  assert.equal(runner.buildCommand(makeRun({ cli: "opencode", model: "provider/model-v1", effort: "max" }), path), 'opencode run --dir "%CC_RUN_DIR%" -m provider/model-v1 --variant max --auto --print-logs "Read the file at %CC_BRIEF_PATH% and follow it exactly as your instructions."');
  assert.deepEqual(runner.commandEnv(makeRun(), path), { CC_BRIEF_PATH: path });
  assert.throws(() => runner.buildCommand(makeRun({ cli: "acp:fixture", model: "default", effort: "default" }), path), /No start command/);
});

test("stdin errors cannot report a successful run, including synchronous throws and callback errors", async () => {
  for (const mode of ["callback", "throw", "event"]) {
    const child = new FakeProc() as FakeProc & { stdin: Writable; kill: () => boolean };
    child.kill = () => true;
    child.stdin = new Writable({ write(_chunk, _encoding, done) { done(mode === "callback" ? new Error("EPIPE fixture") : undefined); } });
    if (mode === "throw") child.stdin.end = (() => { throw new Error("write threw"); }) as any;
    const run = makeRun({ runId: `a3-input-${mode}`, cli: "claude", model: "claude-opus-5-5[1m]" }), capture = captureCallbacks();
    const started = runner.runSeat(run, "brief", capture.callbacks, spawnReturning(child)); assert.equal(started.ok, true);
    assert.equal(runner.isRunning(run.runId), true, "ownership precedes input");
    if (mode === "event") child.stdin.emit("error", new Error("EPIPE event"));
    await new Promise((done) => setImmediate(done));
    child.emit("close", 0);
    assert.equal(capture.statuses.at(-1)!.status, "failed", mode);
    assert.match(capture.outputs.map((entry) => entry.text).join(""), /brief input error.*Could not deliver Claude brief through stdin/s);
  }
});

for (const broken of [false, true]) test(broken ? "real runner broken stdin fails even when the child offers a success result" : "real runner pipe delivers the full long UTF-8 prompt, then EOF, in a non-English folder", { timeout: 60000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cc-a3-pipe-")), bin = join(root, "bin"), folder = join(root, "space \u7814\u7a76");
  mkdirSync(bin); mkdirSync(folder);
  const shim = join(bin, "claude.cmd"), script = join(bin, "fake.cjs"), report = join(bin, "child.json");
  writeFileSync(shim, `@echo off\r\n"${process.execPath}" "%~dp0fake.cjs"\r\n`);
  writeFileSync(script, `const fs = require('node:fs'); const crypto = require('node:crypto');
    const metadata = require('node:child_process').spawnSync(${JSON.stringify(windowsPowerShellPath())},
      ['-NoProfile','-NonInteractive','-Command','([DateTimeOffset](Get-Process -Id '+process.pid+').StartTime).ToUnixTimeMilliseconds()'],
      {encoding:'utf8',windowsHide:true,timeout:${LIST_TIMEOUT_MS}});
    const created=Number(metadata.stdout?.trim());
    if (metadata.status !== 0 || !Number.isSafeInteger(created) || created <= 0) throw new Error('Owned child creation time unavailable');
    const chunks = []; fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify({pid:process.pid, created}));
    if (${broken}) { fs.closeSync(0); console.log(JSON.stringify({type:'result',result:'pretend success'})); setTimeout(() => process.exit(0), 100); return; }
    const timer = setTimeout(() => { console.log(JSON.stringify({type:'result',result:'MISSING EOF'})); process.exit(0); }, 8000);
    process.stdin.on('data', b => chunks.push(b));
    process.stdin.on('end', () => { clearTimeout(timer); const bytes=Buffer.concat(chunks);
      console.log(JSON.stringify({type:'result',result:JSON.stringify({bytes:bytes.length,sha:crypto.createHash('sha256').update(bytes).digest('hex'),eof:true,cwd:process.cwd()})})); });`);
  const restore = setEnv({ CC_DATA_DIR: dirname(runner.logsDir), CC_TEST_FORCE_PACKAGED: "1", PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` });
  // The registry and receipts belong in this test's isolated logs folder for the whole run, never the repo logs/ folder that the default tracker
  // falls back to once the environment is restored; a late write after restore() must still land here.
  const repoLogs = join(fileURLToPath(new URL("..", import.meta.url)), "logs");
  // Name, size and mtime of every entry: a rewrite of an existing receipt must be seen, not only a new file name.
  const listRepoLogs = () => { try { return readdirSync(repoLogs).sort().map((name) => { const info = statSync(join(repoLogs, name)); return `${name}|${info.size}|${info.mtimeMs}`; }); } catch (e) { if ((e as any).code !== "ENOENT") throw e; return []; } };
  const repoLogsBefore = listRepoLogs();
  setProcessTreeForTests(createTreeTracker({ list: () => listProcesses(), kill: killPid, registryDir: () => runner.logsDir, sweepAtFirstWatch: false }));
  const run = makeRun({ runId: broken ? "a3-real-broken" : "a3-real-pipe", seatKey: "a3-real.coder", cli: "claude", model: "claude-opus-5-5[1m]", folder, canWrite: true, tabId: "a3-real", taskId: null });
  const prompt = ('long "quoted" \'single\' & % ^ spaces \u7814\u7a76 \ud83c\udf1f \u00e9\n').repeat(broken ? 400000 : 40000) + "\u7d42\ud83c\udf1f";
  const capture = captureCallbacks(); let timestamp = 0;
  try {
    const finished = new Promise<string>((done) => {
      const started = runner.runSeat(run, prompt, { ...capture.callbacks, onStatus: (r, status) => { capture.callbacks.onStatus(r, status); if (status !== "working") done(status); } });
      assert.equal(started.ok, true); if (started.ok) timestamp = started.timestamp;
    });
    assert.equal(await finished, broken ? "failed" : "done");
    const receipt = readEndReceipt(runner.logsDir, { runId: run.runId, tabId: "a3-real", taskId: null });
    assert.ok(receipt, "the actual runner binds the run identity before input and publishes its end receipt");
    const output = capture.outputs.map((entry) => entry.text).join("");
    if (broken) { assert.match(output, /brief input error/); return; }
    assert.match(output, /"eof":true/);
    const result = JSON.parse(output.split("\n").find((line) => line.startsWith('{"bytes"'))!);
    assert.deepEqual(result, { bytes: Buffer.byteLength(prompt), sha: createHash("sha256").update(prompt).digest("hex"), eof: true, cwd: folder });
    assert.equal(readFileSync(runArtifact(run, timestamp, "brief.txt"), "utf8"), prompt);
    const owned: { pid: number; created: number } = JSON.parse(readFileSync(report, "utf8"));
    assert.ok(Number.isSafeInteger(owned.created) && owned.created > 0, "OS creation time was recorded while the child was alive");
    const deadline = Date.now() + LIST_TIMEOUT_MS + 5000;
    let matches;
    do {
      const list = await listProcesses(); assert.ok(list, "the native process query completed");
      matches = list.filter((p) => p.pid === owned.pid && p.created === owned.created);
      if (!matches.length) break;
      await new Promise((done) => setTimeout(done, 50));
    } while (Date.now() < deadline);
    assert.deepEqual(matches, [], `owned child ${JSON.stringify(owned)} must end; matched ${JSON.stringify(matches)}`);
    assert.equal(runner.isRunning(run.runId), false);
  } finally {
    restore();
    setProcessTreeForTests(null);
    // A failed assertion after end still releases only our exact files.
    assert.equal(runner.isRunning(run.runId), false, "the owned runner child has ended before cleanup");
    await drainProcessTreeHelpers();
    for (const file of [shim, script, report]) { try { unlinkSync(file); } catch (e) { if ((e as any).code !== "ENOENT") throw e; } }
    for (const path of [bin, folder, root]) { assert.equal(lstatSync(path).isSymbolicLink(), false); rmdirSync(path); }
    try { unlinkSync(recoveryPath(runner.logsDir, { runId: run.runId, tabId: "a3-real", taskId: null })); } catch (e) { if ((e as any).code !== "ENOENT") throw e; }
    for (const name of readdirSync(runner.logsDir).filter((entry) => /^\.children-\d+\.json$/.test(entry))) unlinkSync(join(runner.logsDir, name));
    assert.deepEqual(listRepoLogs(), repoLogsBefore, "this test must not write into or rewrite anything in the repo logs/ folder");
  }
});
