import "./pack-b-isolation.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./fixed-crew-task-plan.test.ts";
import { shippingOffer, shippingDiscoveries } from "../server/fixed-crew/task-shipping.ts";

// Git remains real; this sandbox cannot observe native descendant processes.
const restoreGitEnv = (await import("./temp-root.ts")).setEnv({ CC_TEST_FAKE_CLI: "1" });
const { setGitProcessBoundaryForTests } = await import("../server/fixed-crew/git-process.ts");
setGitProcessBoundaryForTests({ spawn, watch: () => ({ sweep: async () => 0, failed: 0 }) as any });
after(() => { setGitProcessBoundaryForTests(); restoreGitEnv(); });

function git(folder: string, ...args: string[]) {
  const r = spawnSync("git", ["-C", folder, ...args], { encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`); return r.stdout.trim();
}
test("shipping offer real Git discovery covers defaults and unambiguous destinations", async (t) => {
  const f = fixture(t, { shipping: [] });
  const outside = await shippingOffer("tab1", f.project);
  assert.equal(outside.repository, false); assert.equal(outside.commit, false, "outside Git cannot offer commit");
  assert.deepEqual(outside.defaults, []); assert.equal(outside.push, false);
  git(f.project, "init", "-b", "main"); git(f.project, "config", "user.name", "Shipping fixture"); git(f.project, "config", "user.email", "shipping@example.com");
  const unborn = await shippingOffer("tab1", f.project);
  assert.equal(unborn.repository, true); assert.equal(unborn.commit, true, "unborn repo with pending files can commit");
  assert.deepEqual(unborn.defaults, ["commit"]); assert.equal(unborn.push, false, "no remote cannot offer push");
  git(f.project, "add", "a.txt"); git(f.project, "commit", "-m", "fixture");
  const remote = join(f.root, "remote#fixture.git"); mkdirSync(remote); git(remote, "init", "--bare"); git(f.project, "remote", "add", "origin", remote);
  const first = await shippingOffer("tab1", f.project);
  assert.equal(first.destination!.displayUrl, remote, "local destination keeps literal filename characters");
  assert.equal(first.push, true); assert.deepEqual(first.defaults, ["commit"]);
  assert.equal(first.destination!.remote, "origin"); assert.equal(first.destination!.destinationBranch, "main");
  assert.equal((await shippingOffer("tab1", f.project)).digest, first.digest, "offer digest is stable");
  git(f.project, "push", "-u", "origin", "main"); git(f.project, "remote", "add", "other", remote);
  const upstream = await shippingOffer("tab1", f.project);
  assert.equal(upstream.push, true); assert.equal(upstream.destination!.remote, "origin", "upstream resolves multiple remotes");
  git(f.project, "branch", "--unset-upstream");
  assert.equal((await shippingOffer("tab1", f.project)).push, false, "two unselected remotes are ambiguous");
  git(f.project, "remote", "remove", "other");
  git(f.project, "remote", "set-url", "--push", "origin", "https://secret:password@example.com/repo.git?token=private");
  const redacted = await shippingOffer("tab1", f.project);
  assert.equal(redacted.destination!.displayUrl, "https://example.com/repo.git");
  assert.doesNotMatch(JSON.stringify(redacted), /secret|password|private/);
  git(f.project, "remote", "set-url", "--push", "origin", "https://changed:credential@example.com/repo.git?token=rotated");
  const rotated = await shippingOffer("tab1", f.project);
  assert.equal(rotated.destination!.displayUrl, redacted.destination!.displayUrl);
  assert.notEqual(rotated.destination!.pushIdentity, redacted.destination!.pushIdentity, "opaque push configuration identity changes even when display URL is unchanged");
  assert.notEqual(rotated.digest, redacted.digest);
  git(f.project, "branch", "-m", "renamed");
  assert.notEqual((await shippingOffer("tab1", f.project)).digest, rotated.digest, "local branch changes invalidate the offer");
  git(f.project, "branch", "-m", "main");
  git(f.project, "remote", "set-url", "--add", "--push", "origin", "https://elsewhere.invalid/repo.git");
  assert.equal((await shippingOffer("tab1", f.project)).push, false, "multiple effective push URLs are ambiguous");
  const empty = join(f.root, "empty"); mkdirSync(empty); git(empty, "init", "-b", "main");
  const noCommits = await shippingOffer("tab1", empty);
  assert.equal(noCommits.commit, false); assert.deepEqual(noCommits.defaults, []);
  const other = join(f.root, "other"); mkdirSync(other);
  assert.notEqual((await shippingOffer("tab1", other)).digest, outside.digest, "even two non-Git folders have different project identities");
  git(f.project, "checkout", "--detach");
  assert.equal((await shippingOffer("tab1", f.project)).push, false, "detached HEAD has no push branch");
  assert.deepEqual(shippingDiscoveries.ids(), [], "all discovery operations ended");
});

test("new and revised plans discard planner destinations while saved plans remain readable", async (t) => {
  const f = fixture(t), { validateNewPlan, validatePlan } = await import("../server/fixed-crew/plan-schema.ts");
  const destination = { repository: "a".repeat(64), localBranch: "main", remote: "origin", destinationBranch: "main", displayUrl: "local.git", pushIdentity: "b".repeat(64) };
  const raw = { ...f.plan, shippingDestination: destination };
  assert.equal(validateNewPlan(raw).shippingDestination, undefined, "planner destination cannot bind new work");
  assert.deepEqual(validatePlan(raw).shippingDestination, destination, "saved owner bindings remain readable");
  f.apply({ type: "plan", plan: { ...raw, scope: "Revised work" } }, f.actors.planner);
  assert.equal(f.get().planVersion, 2);
  assert.equal(f.get().plan.shippingDestination, undefined, "replacement plans also strip planner bindings");
});
