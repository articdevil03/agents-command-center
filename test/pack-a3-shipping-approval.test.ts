import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setup, fixedTaskMessages, state } from "./pack-a-fix8-fixture.ts";
import { shippingOffer } from "../server/fixed-crew/task-shipping.ts";
import { digest } from "../server/fixed-crew/task-revision.ts";
import { createTaskStore } from "../server/fixed-crew/task-store.ts";
import { executionJournal, saveJournal } from "../server/fixed-crew/task-execution.ts";
import { fixedWorkerPrompt } from "../server/main/fixed-task-launch.ts";
import { confirmation } from "./pack-a-policy-fixture.ts";
import { transitionTask } from "../server/fixed-crew/task-transitions.ts";

// Git remains real; this sandbox cannot observe native descendant processes.
const restoreGitEnv = (await import("./temp-root.ts")).setEnv({ CC_TEST_FAKE_CLI: "1" });
const { setGitProcessBoundaryForTests } = await import("../server/fixed-crew/git-process.ts");
setGitProcessBoundaryForTests({ spawn, watch: () => ({ sweep: async () => 0, failed: 0 }) as any });
after(() => { setGitProcessBoundaryForTests(); restoreGitEnv(); });

function git(folder: string, ...args: string[]) {
  const r = spawnSync("git", ["-C", folder, ...args], { encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
}
async function ready(t: any) {
  const f = await setup(t, { shipping: [] });
  git(f.project, "init", "-b", "main"); git(f.project, "config", "user.name", "Shipping fixture"); git(f.project, "config", "user.email", "shipping@example.com");
  git(f.project, "add", "a.txt"); git(f.project, "commit", "-m", "fixture");
  const remote = join(f.root, "remote.git"); mkdirSync(remote); git(remote, "init", "--bare"); git(f.project, "remote", "add", "origin", remote);
  const handler = new Map(fixedTaskMessages()).get("approveFixedPlan")!;
  const approve = (shipping: unknown, offerDigest: string, extra = {}) => handler(f.ws, { type: "approveFixedPlan", ...f.expected(), shipping, offerDigest, ...extra });
  return { ...f, approveSelection: approve };
}
for (const selected of [["commit"], ["commit", "push"], []] as ("commit" | "push")[][]) {
  test(`first approval stores only selected shipping atomically: ${JSON.stringify(selected)}`, async (t) => {
    const f = await ready(t), before = f.get(), offer = await shippingOffer(f.tab.id, f.project);
    await assert.doesNotReject(async () => f.approveSelection(selected, offer.digest), "selected shipping must save with its newly bound plan digest");
    const after = f.get(), { shipping, shippingDestination, ...rest } = after.plan;
    const { shipping: oldShipping, ...oldRest } = before.plan;
    assert.deepEqual(rest, oldRest, "no other plan field changes"); assert.deepEqual(shipping, selected);
    assert.deepEqual(shippingDestination, selected.length ? offer.destination : undefined);
    const snapshot = after.rulesSnapshot;
    const rules = snapshot?.digestVersion === 2 ? { digestVersion: 2, rules: snapshot.rules.filter((rule) => rule.enabled) } : snapshot;
    assert.equal(after.planVersion, 1); assert.equal(after.ownerScopeApproval!.digest,
      digest({ plan: after.plan, seats: after.seats, ...(rules ? { rulesSnapshot: rules } : {}) }));
    assert.equal(after.planDigest, after.ownerScopeApproval!.digest, "approved digest binds actual shipping and destination");
    if (selected.length) assert.notEqual(after.planDigest, before.planDigest);
    assert.deepEqual(createTaskStore(f.root, () => f.project).get(f.tab.id), after, "bound plan reloads");
  });
}
test("shipping approval refuses stale, unavailable, forged and arbitrary plan fields without mutation", async (t) => {
  const f = await ready(t), offer = await shippingOffer(f.tab.id, f.project), before = f.get();
  for (const kinds of [["publish"], ["unknown"], ["commit", "commit"], "push", null]) {
    await assert.rejects(async () => f.approveSelection(kinds, offer.digest), /only commit and push/);
    assert.deepEqual(f.get(), before);
  }
  assert.throws(() => f.approveSelection([], offer.digest, { plan: { ...f.plan, scope: "forged" } }), /Unknown or locked crew field/);
  git(f.project, "remote", "remove", "origin");
  await assert.rejects(async () => f.approveSelection(["push"], offer.digest), /offer changed/);
  const unavailable = await shippingOffer(f.tab.id, f.project);
  await assert.rejects(async () => f.approveSelection(["push"], unavailable.digest), /unavailable/);
  assert.deepEqual(f.get(), before);
  assert.deepEqual(createTaskStore(f.root, () => f.project).get(f.tab.id), before, "old saved plan without destination loads");
});
test("shipping edits after evidence are refused and ordinary revisions still void approval", async (t) => {
  const f = await ready(t), offer = await shippingOffer(f.tab.id, f.project);
  f.approve(); const run = f.action("build"); f.finish(run); f.verify(run);
  const before = f.get();
  await assert.rejects(async () => f.approveSelection(["commit"], offer.digest), /untouched first plan/);
  assert.deepEqual(f.get(), before);
  // Removing only approval cannot make worker evidence virgin again (for example after policy changes).
  const task = structuredClone(before); task.ownerScopeApproval = null;
  assert.throws(() => transitionTask(task, { type: "approvePlan", shipping: ["commit"], offerDigest: offer.digest, shippingOffer: offer }, f.actors.owner), /untouched first plan/);
  f.apply({ type: "plan", plan: { ...f.plan, shipping: ["commit"] } }, f.actors.planner);
  assert.equal(f.get().planVersion, 2); assert.equal(f.get().ownerScopeApproval, null);
});
test("first-plan message exposes server offer and planning prompt carries real Git facts", async (t) => {
  const f = await ready(t);
  await new Map(fixedTaskMessages()).get("getFixedTask")!(f.ws, { type: "getFixedTask", requestId: "offer-read", tabId: f.tab.id });
  const reply = f.replies.findLast((r) => r.requestId === "offer-read"), offer = await shippingOffer(f.tab.id, f.project);
  assert.deepEqual(reply.shippingOffer, offer, "real offer population must reach the plan card");
  const journal = executionJournal(f.root, f.tab.id);
  journal.executions.push({ id: "planning-shipping", tabId: f.tab.id, taskId: null, planVersion: 0, role: "planner", selectedSlot: "planner", assignment: f.seats.planner,
    selectionReason: "Planner", kind: "planning", status: "reserved", processEnded: false, consumed: false, logPath: null } as any);
  saveJournal(f.root, f.tab.id, journal);
  const prompt = fixedWorkerPrompt(f.tab.id, "planning-shipping", "Plan", offer);
  assert.ok(prompt.includes(`Server Git facts: ${JSON.stringify(offer)}`));
  assert.match(prompt, /choose what ships on the plan card/); assert.match(prompt, /shipping ONCE/);
  assert.match(prompt, /unless the owner changes what ships/);
});
test("real planning launch populates the worker prompt with server Git facts", async () => {
  const { fixedServer } = await import("./fixed-crew-execution-helpers.ts");
  const f = await fixedServer();
  try {
    const started = await f.tool("begin_planning", { expected: null, brief: "Plan local work" });
    assert.equal(started.ok, true, started.text); await f.ended(started.value.runId);
    const observed = f.observation(started.value.runId);
    assert.ok(observed, "real launched worker must receive a prompt");
    assert.match(observed.brief, /Server Git facts: \{"tabId":"fixed","project":"[a-f0-9]{64}","repository":(?:false|null)/);
    assert.match(observed.brief, /"defaults":\[\]/);
  } finally { await f.close(); }
});

test("a policy reset cannot make a previously approved plan virgin again", async (t) => {
  const f = await ready(t), offer = await shippingOffer(f.tab.id, f.project);
  f.approve();
  await assert.rejects(async () => f.approveSelection(["commit"], offer.digest), /untouched first plan/);
  f.store.changeTabPolicy(f.expected(), "checkpoint", false, confirmation("checkpoint"), f.actors.owner);
  assert.equal(f.get().ownerScopeApproval, null);
  await assert.rejects(async () => f.approveSelection(["commit"], offer.digest), /untouched first plan/);
  assert.doesNotThrow(f.approve, "ordinary re-approval after the policy change remains available");
});
test("non-Git initial approval stays local and refuses commit without changing the task", async (t) => {
  const f = await setup(t, { shipping: [] }), offer = await shippingOffer(f.tab.id, f.project);
  const handler = new Map(fixedTaskMessages()).get("approveFixedPlan")!;
  const approve = (shipping: string[]) => handler(f.ws, { type: "approveFixedPlan", ...f.expected(), shipping, offerDigest: offer.digest });
  const before = f.get();
  await assert.rejects(async () => approve(["commit"]), /unavailable/); assert.deepEqual(f.get(), before);
  await approve([]); assert.deepEqual(f.get().plan.shipping, []); assert.equal(f.get().planVersion, 1);
});
