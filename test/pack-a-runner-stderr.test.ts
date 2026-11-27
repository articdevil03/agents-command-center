import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runner, makeRun, FakeProc, captureCallbacks, spawnReturning, runArtifact } from "./runner-helpers.ts";
test("normal worker stderr remains visible", () => {
  const child = new FakeProc(), capture = captureCallbacks(), run = makeRun({ runId: "stderr-redacted" });
  const result = runner.runSeat(run, "Read", capture.callbacks, spawnReturning(child));
  assert.equal(result.ok, true); if (!result.ok) return;
  child.stderr.emit("data", Buffer.from("normal stderr diagnostic\n"));
  child.emit("close", 0);
  for (const text of [capture.outputs.map((item) => item.text).join(""), readFileSync(runArtifact(run, result.timestamp, "log"), "utf8")]) {
    assert.match(text, /normal stderr diagnostic/);
  }
});
