import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { removeWithRetry } from "../scripts/mutation-proof.mjs";

test("server fixture stops its unfinished Leader before removing its temp root", () => {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import test from "node:test";
    import { loadFixed, connect, tick } from "./test/round2-helpers.ts";
    test("unfinished reply", async (t) => {
      const f = await loadFixed({ skipHealth: true, hangLeader: true });
      console.log("OWNED_ROOT=" + f.testRoot);
      const ws = connect(f);
      ws.message({ type: "chat", tabId: "alpha-dev", text: "unfinished" });
      await tick(30);
      t.after(async () => { f.stopLeaderSession("alpha-dev", true); await f.flush(); });
    });
  `], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  const root = child.stdout.match(/OWNED_ROOT=(.+)/)?.[1]?.trim();
  assert.ok(root, `owned fixture root must be FOUND: ${child.stdout}${child.stderr}`);
  try {
    assert.equal(child.status, 0, child.stdout + child.stderr);
    assert.equal(existsSync(root), false, `Leader stop recreated its removed root: ${root}`);
  } finally { removeWithRetry(root); }
});
