import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, state } from "./pack-a-fix8-fixture.ts";
import { executeFixedGit, fixedGitOperations } from "../server/main/fixed-task-actions.ts";
import { verifyFixedEvidence } from "../server/main/fixed-task-tools.ts";
import { assertTaskComplete } from "../server/fixed-crew/task-completion.ts";
import { handleMessage } from "../server/main/messages/index.ts";
import { setEnv } from "./temp-root.ts";

async function shipping(t: any, shipping: Array<"commit" | "push"> = ["commit"]) {
  t.after(setEnv({ CC_TEST_FAKE_CLI: "1" }));
  const f = await setup(t, { shipping });
  for (const [slot, assignment] of Object.entries(f.seats)) f.tab.fixedCrew!.preferences[slot].assignment = assignment;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: f.project, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  git("init"); git("config", "user.name", "Pack test"); git("config", "user.email", "pack@example.com");
  git("add", "--", "a.txt"); git("commit", "-m", "checkpoint: reviewed state");
  f.approve(); f.run("build"); f.run("check", { checkName: "unit" }); f.run("review");
  const commit = (kind: "commit" | "checkpoint" = "commit") => executeFixedGit(f.actor, f.get(), { kind, route: "normal", change: "none" }, (_folder, args) => git(...args));
  return { ...f, git, commit };
}

test("S2 checkpoint-held state gets a verified empty shipping commit and can Finish", async (t) => {
  const f = await shipping(t, ["commit", "push"]);
  const remote = join(f.root, "remote.git");
  f.git("init", "--bare", remote); f.git("remote", "add", "origin", remote); f.git("push", "-u", "origin", "HEAD");
  const before = f.git("rev-parse", "HEAD").trim(), tree = f.git("rev-parse", "HEAD^{tree}").trim();
  assert.throws(() => assertTaskComplete(f.get()), /Approved shipping is unfinished/);
  await assert.doesNotReject(async () => {
    const result = await f.commit();
    let task = verifyFixedEvidence(f.actor, f.expected(), result.runId, null);
    assert.equal(task.executions.at(-1)!.verified, true);
    assert.equal(task.executions.at(-1)!.resultRevision, task.revision.digest);
    assert.throws(() => assertTaskComplete(task), /Approved shipping is unfinished/, "the approved push is still required");
    const pushing = executeFixedGit(f.actor, f.get(), { kind: "push", route: "normal", change: "none" }, (_folder, args) => f.git(...args))
      .then(value => ({ value, error: null }), error => ({ value: null, error }));
    const until = Date.now() + 30_000;
    while (!state.pendingApprovals.size && Date.now() < until) await new Promise(ok => setTimeout(ok, 10));
    const card = [...state.pendingApprovals.values()][0];
    assert.ok(card, "legacy approval without destination must ask for consent"); assert.match(card.summary, /Approve push to .*remote.git, remote origin/);
    handleMessage(f.ws, JSON.stringify({ type: "answerApproval", requestId: "fix15-push", tabId: f.tab.id, approvalId: card.approvalId, allow: true }));
    const pushed = await pushing; assert.equal(pushed.error, null);
    task = verifyFixedEvidence(f.actor, f.expected(), pushed.value!.runId, null);
    assert.doesNotThrow(() => assertTaskComplete(task), "real completion must accept the verified shipping commit and push");
  }, "an already committed reviewed state must remain shippable");
  assert.notEqual(f.git("rev-parse", "HEAD").trim(), before);
  assert.equal(f.git("rev-parse", "HEAD^{tree}").trim(), tree);
  assert.equal(f.git("log", "-1", "--format=%s").trim(), f.plan.scope);
  assert.equal(f.git("status", "--porcelain"), "");
  assert.deepEqual(fixedGitOperations.ids(`${f.tab.id}.leader`), []);
});

test("S2 checkpoint with nothing pending still refuses", async (t) => {
  const f = await shipping(t), before = f.git("rev-parse", "HEAD");
  await assert.rejects(f.commit.bind(null, "checkpoint"), /There are no pack-owned changes to commit\./);
  assert.equal(f.git("rev-parse", "HEAD"), before);
});

test("S2 pending commit still contains only owned changes", async (t) => {
  const f = await shipping(t);
  writeFileSync(join(f.project, "a.txt"), "reviewed edit");
  f.run("check", { checkName: "unit" }); f.run("review");
  await f.commit();
  assert.equal(f.git("show", "HEAD:a.txt"), "reviewed edit");
  assert.equal(f.git("status", "--porcelain"), "");
});

test("S2 staged pack files still refuse before any commit", async (t) => {
  const f = await shipping(t), before = f.git("rev-parse", "HEAD");
  writeFileSync(join(f.project, "a.txt"), "staged edit"); f.git("add", "a.txt");
  f.run("check", { checkName: "unit" }); f.run("review");
  await assert.rejects(f.commit, /Pack files already have staged changes/);
  assert.equal(f.git("rev-parse", "HEAD"), before);
});

test("S2 empty shipping commit excludes unrelated staged files", async (t) => {
  const f = await shipping(t), tree = f.git("rev-parse", "HEAD^{tree}");
  writeFileSync(join(f.project, "unrelated.txt"), "unrelated staged content"); f.git("add", "unrelated.txt");
  await f.commit();
  assert.equal(f.git("rev-parse", "HEAD^{tree}"), tree);
  assert.equal(f.git("diff", "--cached", "--name-only").trim(), "unrelated.txt");
  assert.equal(f.git("status", "--porcelain", "--", "a.txt"), "");
});

test("S2 empty shipping commit also works when the checkpoint deleted the owned file", async (t) => {
  const f = await shipping(t); f.git("rm", "a.txt"); f.git("commit", "-m", "checkpoint: removed owned file");
  f.run("check", { checkName: "unit" }); f.run("review");
  const tree = f.git("rev-parse", "HEAD^{tree}");
  await assert.doesNotReject(async () => {
    const result = await f.commit();
    const task = verifyFixedEvidence(f.actor, f.expected(), result.runId, null);
    assert.doesNotThrow(() => assertTaskComplete(task));
  }, "a checkpoint-held deletion is an already committed reviewed state too");
  assert.equal(f.git("rev-parse", "HEAD^{tree}"), tree);
  assert.equal(f.git("status", "--porcelain"), "");
});

test("S2 empty shipping commits remain inside the approved shipping scope", async (t) => {
  const f = await shipping(t, []), before = f.git("rev-parse", "HEAD");
  await assert.rejects(f.commit, /This shipping action is outside the approved scope/);
  assert.equal(f.git("rev-parse", "HEAD"), before);
});
