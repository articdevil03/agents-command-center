import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scratchDir, tempRoot } from "./temp-root.ts";

// A test file whose process-tree watcher still has a living child when the file ends: the exit hook of server/leader-common/children.ts flushes the
// registry (.children-<pid>.json) into logs/ of the data root it resolves from the environment. If the isolation helper puts the environment back first,
// that is the REPO's own logs/ (seen in a full run). The fixture runs on a copy of server/, test/ and scripts/, so "the repo's logs/" is the copy's logs/.
// The fixture holds the watched root alive until its registry entry is PROVEN on disk, so the exit-time flush always has something to write.
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// The fixture is written from a template: backslashes are doubled so the file on disk holds the regex escapes.
const FIXTURE = String.raw`import "./pack-b-isolation.ts";
import test from "node:test";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { watchProcessTree } from "../server/leader-common/process-tree.ts";
import "../server/leader-common/children.ts";
test("a watched root that ended while its child lives", async () => {
  const root = spawn(process.execPath, ["-e", __CHILD__], { stdio: ["pipe", "pipe", "ignore"] });
  let out = ""; root.stdout.on("data", (chunk) => { out += chunk; });
  watchProcessTree(root.pid, Date.now());
  const dataRoot = process.env.CC_DATA_DIR, logs = join(dataRoot, "logs");
  const proven = () => {
    const grandchild = Number(/GC=(\d+)/.exec(out)?.[1]);
    if (!grandchild || !existsSync(logs)) return false;
    return readdirSync(logs).filter((name) => /^\.children-\d+\.json$/.test(name)).some((name) => {
      try { return JSON.parse(readFileSync(join(logs, name), "utf8")).roots.some((entry) => entry.pid === root.pid && entry.known.some(([pid]) => pid === grandchild)); } catch { return false; }
    });
  };
  const until = Date.now() + 25000;
  while (!proven() && Date.now() < until) await new Promise((done) => setTimeout(done, 100));
  if (!proven()) throw new Error("REGISTRY_NOT_PROVEN: no registry entry listing the grandchild under the watched root appeared in " + logs + " within 25 s (stdout so far: " + out + ")");
  console.log("REGISTRY_PROVEN=" + logs);
  root.stdin.end();
  await new Promise((done) => root.once("exit", done));
  await new Promise((done) => setTimeout(done, 2500));
  console.log("DATA_ROOT=" + dataRoot);
  console.log("GRANDCHILD_PID=" + /GC=(\d+)/.exec(out)?.[1]);
});
`;

test("pack-b-isolation: an exit-time registry flush never lands in the repo's logs/ (a watched child outlives the file)", async () => {
  const copy = tempRoot(["server", "test", "scripts"]);
  const tmp = join(scratchDir("cc-tlr-"), "tmp");
  mkdirSync(tmp);
  const fixture = join(copy, "test", "registry-flush-fixture.test.mjs");
  const grandchild = "setTimeout(() => {}, 8000)";
  const child = `process.stdout.write("GC=" + require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }).pid); process.stdin.resume(); process.stdin.on("end", () => process.exit(0)); setTimeout(() => process.exit(3), 40000)`;
  writeFileSync(fixture, FIXTURE.replace("__CHILD__", () => JSON.stringify(child)));
  const env: NodeJS.ProcessEnv = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
  delete env.CC_DATA_DIR; delete env.NODE_TEST_CONTEXT; delete env.CC_TEST_OWNER_ROOT;
  const result = spawnSync(process.execPath, ["--test", fixture], { cwd: copy, env, encoding: "utf8", timeout: 90_000, windowsHide: true });
  const orphan = Number(/GRANDCHILD_PID=(\d+)/.exec(result.stdout)?.[1]);
  try {
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /REGISTRY_PROVEN=/, "the fixture proved its registry entry before releasing the root: " + result.stdout);
    const dataRoot = /DATA_ROOT=(.+)/.exec(result.stdout)?.[1]?.trim() ?? "";
    assert.ok(dataRoot.length > 0 && !existsSync(dataRoot), "the fixture's own data root was removed and the exit-time flush did not bring it back: " + dataRoot);
    assert.ok(orphan > 0, "the fixture started a grandchild that outlives the watched root: " + result.stdout);
    const logs = join(copy, "logs");
    const found = existsSync(logs) ? readdirSync(logs).filter((name) => /^\.children-\d+\.json/.test(name)) : [];
    assert.deepEqual(found, [], "no process registry was left in the copy's own logs/ (the stand-in for the repo's)");
  } finally {
    if (orphan > 0 && alive(orphan)) { try { process.kill(orphan); } catch { /* gone */ } }
    for (let i = 0; i < 40 && alive(orphan); i++) await sleep(100);
  }
});
