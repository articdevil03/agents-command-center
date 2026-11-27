import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allocateScratch, scratchDir } from "./temp-root.ts";

// A scratch folder whose setup fails right after the allocation must not stay behind. The failure is injected through the realpath parameter.
const mine = (prefix: string) => readdirSync(tmpdir()).filter((name) => name.startsWith(prefix));

test("allocateScratch: a failure after the folder was made removes the folder and rethrows the same error", () => {
  const prefix = "cc-tlsc-fail-";
  const before = mine(prefix);
  let seen = "";
  const boom = new Error("injected realpath failure");
  assert.throws(() => allocateScratch(prefix, (path) => { seen = path; assert.ok(existsSync(path), "the folder exists at the moment of the failure"); throw boom; }), (error) => error === boom);
  assert.ok(seen.startsWith(join(tmpdir(), prefix)), "the failing call saw the new folder: " + seen);
  assert.equal(existsSync(seen), false, "the folder made before the failure was removed");
  assert.deepEqual(mine(prefix), before, "nothing with this prefix is left in the temp folder");
});

test("allocateScratch: on success the folder exists and is a real path; removal is left to the caller (scratchDir adds the hook)", () => {
  const folder = allocateScratch("cc-tlsc-ok-");
  assert.ok(existsSync(folder));
  assert.equal(folder, realpathSync(folder));
  rmdirSync(folder); // this test made it, this test removes it (empty, non-recursive)
  assert.ok(existsSync(scratchDir("cc-tlsc-hook-")));
});

test("the round2 tabs file allocates its scratch root through allocateScratch, never realpathSync(mkdtempSync(...)) in one expression", () => {
  const source = readFileSync(new URL("./round2-tabs-projects.test.ts", import.meta.url), "utf8");
  assert.match(source, /allocateScratch\(\)/);
  assert.doesNotMatch(source, /realpathSync\(\s*mkdtempSync/);
});
