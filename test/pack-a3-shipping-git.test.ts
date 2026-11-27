import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setup, state, fixedTaskMessages } from "./pack-a-fix8-fixture.ts";
import { shippingOffer } from "../server/fixed-crew/task-shipping.ts";
import { executeFixedGit } from "../server/main/fixed-task-actions.ts";
import { launchFixedAction } from "../server/main/fixed-task-tools.ts";
import { confirmation } from "./pack-a-policy-fixture.ts";
import { setEnv } from "./temp-root.ts";
import { handleMessage } from "../server/main/messages/index.ts";

const restoreGitEnv = setEnv({ CC_TEST_FAKE_CLI: "1" });
const { setGitProcessBoundaryForTests } = await import("../server/fixed-crew/git-process.ts");
// Git and the bare remotes are real. Only finite-command descendant observation
// is injected, as in the scratch Git tests; process lifecycle has separate tests.
setGitProcessBoundaryForTests({ spawn, watch: () => ({ sweep: async () => 0, failed: 0 }) as any });
after(() => { setGitProcessBoundaryForTests(); restoreGitEnv(); });

async function ready(t: any, selected: string[] = ["commit", "push"], scopeOff = false, legacy = false, revised = false, noRemote = false) {
  t.after(setEnv({ CC_TEST_FAKE_CLI: "1" }));
  const f = await setup(t, { shipping: legacy ? selected : [] });
  for (const [slot, assignment] of Object.entries(f.seats)) f.tab.fixedCrew!.preferences[slot].assignment = assignment;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: f.project, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-b", "main"); git("config", "user.name", "Shipping test"); git("config", "user.email", "ship@example.com");
  git("add", "a.txt"); git("commit", "-m", "fixture");
  const remote = join(f.root, "remote.git"); mkdirSync(remote); git("init", "--bare", remote); git("remote", "add", "origin", remote);
  if (noRemote) git("remote", "remove", "origin");
  if (scopeOff) f.store.changeTabPolicy(f.expected(), "approved-shipping-scope", false, confirmation("approved-shipping-scope"), f.actors.owner);
  if (legacy || scopeOff) f.approve();
  else {
    const offer = await shippingOffer(f.tab.id, f.project);
    await new Map(fixedTaskMessages()).get("approveFixedPlan")!(f.ws, { type: "approveFixedPlan", ...f.expected(), shipping: selected, offerDigest: offer.digest });
  }
  if (revised) {
    f.apply({ type: "plan", plan: { ...f.plan, scope: "Revised shipping work", shipping: ["push"] } }, f.actors.planner);
    f.approve();
  }
  if (noRemote) git("remote", "add", "origin", remote);
  f.run("build"); f.run("check", { checkName: "unit" }); f.run("review");
  const action = (kind: "commit" | "push") => ({ kind, route: "normal" as const, change: "none" as const });
  return { ...f, git, remote, action, push: () => executeFixedGit(f.actor, f.get(), action("push")) };
}

async function setMode(f: Awaited<ReturnType<typeof ready>>, mode: string) {
  await state.settingsService.setPermissionMode(f.tab.id, 'shipping-'+mode, mode as any, mode === "bypass", async () => true, () => false);
  assert.equal(state.settingsService.permissionMode(f.tab.id), mode, "real saved permission setter");
  await state.leaders.get(f.tab.id)!.setPermissionMode(mode as any);
}

test("bound destination pushes to the approved real bare remote", async (t) => {
  const f = await ready(t); await f.push();
  assert.equal(state.pendingApprovals.size, 0, "bound remote needs no extra consent card");
  assert.equal(f.git("--git-dir", f.remote, "rev-parse", "refs/heads/main"), f.git("rev-parse", "HEAD"));
});
for (const change of ["remote", "URL", "branch", "destination branch", "configuration", "repository"]) {
  test(`push refuses changed ${change} and names what needs new owner approval`, async (t) => {
    const f = await ready(t);
    if (change === "remote") f.git("remote", "rename", "origin", "elsewhere");
    if (change === "URL") f.git("remote", "set-url", "--push", "origin", join(f.root, "elsewhere.git"));
    if (change === "branch") f.git("branch", "-m", "renamed");
    if (change === "destination branch") {
      f.git("push", "origin", "HEAD:release"); f.git("branch", "--set-upstream-to=origin/release", "main");
    }
    if (change === "configuration") f.git("remote", "set-url", "--add", "--push", "origin", join(f.root, "second.git"));
    if (change === "repository") {
      // The metadata identity is part of the bound destination, even at the same project path.
      f.git("init", "--separate-git-dir", join(f.root, "moved.git"));
    }
    const expected = change === "URL" ? /push URL or configuration/ : change === "configuration" ? /push URL or configuration/ : new RegExp(change === "branch" ? "local branch" : change);
    await assert.rejects(f.push, (error: Error) => {
      assert.match(error.message, expected); assert.match(error.message, /owner must approve.*new.*plan revision/); return true;
    });
    assert.equal(f.git("ls-remote", f.remote, "refs/heads/main"), "", "refusal never updates the destination");
  });
}

test("old plan without destination keeps discovery, but refuses multiple effective push URLs", async (t) => {
  const f = await ready(t, ["push"], false, true);
  assert.equal(f.get().plan.shippingDestination, undefined);
  const pending = await pushConsent(f); pending.answer(true); assert.equal(await pending.observed, null);
  assert.equal(f.git("--git-dir", f.remote, "rev-parse", "refs/heads/main"), f.git("rev-parse", "HEAD"));
});
test("old plan refuses ambiguous push URLs", async (t) => {
  const f = await ready(t, ["push"], false, true);
  f.git("remote", "set-url", "--add", "--push", "origin", f.remote); f.git("remote", "set-url", "--add", "--push", "origin", join(f.root, "second.git"));
  await assert.rejects(f.push, /More than one push URL/);
});
for (const mode of ["ask", "accept", "bypass", "plan"]) for (const kind of ["commit", "push"] as const) {
  test(`scope OFF: ${kind} outside approval requires owner consent in ${mode}`, async (t) => {
    const f = await ready(t, [], true);
    await setMode(f, mode);
    const waiting = launchFixedAction(f.actor, f.expected(), f.action(kind), "Ship reviewed work");
    const observed = waiting.then(() => null, (error: Error) => error);
    if (mode === "plan") {
      assert.match((await observed)!.message, /Switch out of Plan mode/); assert.equal(state.pendingApprovals.size, 0); return;
    }
    const until = Date.now() + 10_000;
    while (!state.pendingApprovals.size && Date.now() < until) await new Promise(ok => setTimeout(ok, 10));
    const card = [...state.pendingApprovals.values()][0];
    if (!card) await observed; // Finish any unexpected action before fixture cleanup.
    assert.ok(card, `${mode}: outside-scope ${kind} must ask the real owner, including Auto-accept`);
    assert.match(card.summary, kind === "push" ? /Approve push to .*remote.git, remote origin, branch main from main/ : /Approve commit to main/);
    assert.equal(f.git("ls-remote", f.remote, "refs/heads/main"), "");
    handleMessage(f.ws, JSON.stringify({ type: "answerApproval", requestId: "shipping-consent", tabId: f.tab.id, approvalId: card.approvalId, allow: true }));
    assert.equal(await observed, null, "concrete owner consent allows shipping");
    assert.ok(f.get().gateSkips!.some(skip => skip.gateId === "approved-shipping-scope" && skip.operation === kind), "OFF records the actual bypass");
  });
}
for (const mode of ["ask", "accept", "bypass"]) {
  test(`scope ON still refuses outside scope in ${mode}`, async (t) => {
    const f = await ready(t, [], false, true);
    await setMode(f, mode);
    for (const kind of ["commit", "push"] as const) await assert.rejects(() => launchFixedAction(f.actor, f.expected(), f.action(kind), "Ship"), /This shipping action is outside the approved scope/);
    assert.equal(state.pendingApprovals.size, 0);
  });
}
for (const mode of ["ask", "accept", "bypass"]) test(`inside approved scope preserves ordinary permissions in ${mode}`, async (t) => {
  const f = await ready(t);
  await setMode(f, mode);
  const waiting = launchFixedAction(f.actor, f.expected(), f.action("push"), "Push");
  if (mode === "ask") {
    const card = [...state.pendingApprovals.values()][0]; assert.ok(card, "ordinary Ask permission card remains");
    assert.match(card.summary, /Action: push/); assert.doesNotMatch(card.summary, /Approve push to/);
    handleMessage(f.ws, JSON.stringify({ type: "answerApproval", requestId: "inside-ask", tabId: f.tab.id, approvalId: card.approvalId, allow: true }));
  }
  await waiting;
  assert.equal(state.pendingApprovals.size, 0);
});
async function outsideConsent(t: any, selected: string[] = []) {
  const f = await ready(t, selected, true); await setMode(f, "accept");
  const waiting = launchFixedAction(f.actor, f.expected(), f.action("commit"), "Commit reviewed work");
  const observed = waiting.then(() => null, (error: Error) => error);
  const until = Date.now() + 10_000;
  while (!state.pendingApprovals.size && Date.now() < until) await new Promise(ok => setTimeout(ok, 10));
  const card = [...state.pendingApprovals.values()][0]; if (!card) await observed; assert.ok(card, "outside-scope consent card FOUND");
  const answer = (allow: boolean) => handleMessage(f.ws, JSON.stringify({ type: "answerApproval", requestId: "extra-consent", tabId: f.tab.id, approvalId: card.approvalId, allow }));
  return { ...f, answer, observed };
}
test("outside consent denial never commits", async (t) => {
  const f = await outsideConsent(t), before = f.git("rev-parse", "HEAD");
  f.answer(false); assert.match((await f.observed)!.message, /owner denied/);
  assert.equal(f.git("rev-parse", "HEAD"), before); assert.equal(f.get().executions.some(run => run.kind === "commit"), false);
});
test("outside consent cannot authorize a changed commit branch", async (t) => {
  const f = await outsideConsent(t), before = f.git("rev-parse", "HEAD");
  f.git("branch", "-m", "changed"); f.answer(true);
  const error = await f.observed;
  assert.ok(error, "commit branch drift must refuse shipping");
  assert.match(error.message, /repository or commit branch changed/);
  assert.equal(f.git("rev-parse", "HEAD"), before); assert.equal(f.get().executions.some(run => run.kind === "commit"), false);
});
test("outside consent never replaces a destination bound to the plan", async (t) => {
  const f = await ready(t);
  f.store.changeTabPolicy(f.expected(), "scope-approval", false, confirmation("scope-approval"), f.actors.owner);
  await setMode(f, "accept");
  assert.equal(f.get().ownerScopeApproval, null);
  f.git("remote", "set-url", "--push", "origin", join(f.root, "elsewhere.git"));
  await assert.rejects(() => launchFixedAction(f.actor, f.expected(), f.action("push"), "Push"), /push URL or configuration changed.*owner must approve.*new plan revision/);
  assert.equal(state.pendingApprovals.size, 0, "a new plan revision is required before action consent");
  assert.equal(f.git("ls-remote", f.remote, "refs/heads/main"), "");
});

async function pushConsent(f: Awaited<ReturnType<typeof ready>>, command?: Parameters<typeof executeFixedGit>[3]) {
  const observed = executeFixedGit(f.actor, f.get(), f.action("push"), command).then(() => null, (error: Error) => error);
  const until = Date.now() + 10_000;
  while (!state.pendingApprovals.size && Date.now() < until) await new Promise(ok => setTimeout(ok, 10));
  const card = [...state.pendingApprovals.values()][0]; if (!card) await observed;
  assert.ok(card, "unbound or unapproved push must ask owner consent");
  assert.match(card.summary, /Approve push to .*remote.git, remote origin, branch main from main/);
  const answer = (allow: boolean) => handleMessage(f.ws, JSON.stringify({ type: "answerApproval", requestId: "push-consent", tabId: f.tab.id, approvalId: card.approvalId, allow }));
  return { observed, answer };
}

test("revised plan push without destination asks consent and denial prevents push", async (t) => {
  const f = await ready(t, ["push"], false, true, true);
  assert.equal(f.get().planVersion, 2); assert.equal(f.get().plan.shippingDestination, undefined);
  const pending = await pushConsent(f); pending.answer(false);
  assert.match((await pending.observed)!.message, /owner denied/);
  assert.equal(f.git("ls-remote", f.remote, "refs/heads/main"), "");
});

test("commit-only null remote binding can consent to a remote added later", async (t) => {
  const f = await ready(t, ["commit"], false, false, false, true);
  assert.equal(f.get().plan.shippingDestination!.remote, null);
  f.store.changeTabPolicy(f.expected(), "approved-shipping-scope", false, confirmation("approved-shipping-scope"), f.actors.owner); f.approve();
  const pending = await pushConsent(f); pending.answer(true);
  assert.equal(await pending.observed, null, "commit-only binding must not refuse consent with remote changed");
  assert.equal(f.git("--git-dir", f.remote, "rev-parse", "refs/heads/main"), f.git("rev-parse", "HEAD"));
});

test("unapproved push with bound remote still asks consent when scope approval gate is OFF", async (t) => {
  const f = await ready(t);
  f.store.changeTabPolicy(f.expected(), "scope-approval", false, confirmation("scope-approval"), f.actors.owner);
  assert.equal(f.get().ownerScopeApproval, null);
  const pending = await pushConsent(f); pending.answer(false);
  assert.match((await pending.observed)!.message, /owner denied/);
  assert.equal(f.git("ls-remote", f.remote, "refs/heads/main"), "");
});

test("destination changing after consent is refused at the last push recheck", async (t) => {
  const f = await ready(t, ["push"], false, true), other = join(f.root, "other.git");
  mkdirSync(other); f.git("init", "--bare", other);
  let changed = false;
  setGitProcessBoundaryForTests({ spawn: (program, args, options) => {
    if (!changed && args.includes("rev-list")) { f.git("remote", "set-url", "--push", "origin", other); changed = true; }
    return spawn(program, args, options);
  }, watch: () => ({ sweep: async () => 0, failed: 0 }) as any });
  t.after(() => setGitProcessBoundaryForTests({ spawn, watch: () => ({ sweep: async () => 0, failed: 0 }) as any }));
  const pending = await pushConsent(f);
  pending.answer(true); const error = await pending.observed;
  assert.equal(changed, true, "drift injection must run after first bound check");
  assert.ok(error, "late destination drift must refuse push"); assert.match(error.message, /push URL or configuration changed/);
  assert.equal(f.git("ls-remote", f.remote, "refs/heads/main"), "");
  assert.equal(f.git("ls-remote", other, "refs/heads/main"), "", "late drift must never reach the other remote");
});

test("revised unbound push in Ask uses only the destination consent card", async (t) => {
  const f = await ready(t, ["push"], false, true, true); await setMode(f, "ask");
  const observed = launchFixedAction(f.actor, f.expected(), f.action("push"), "Push revised work").then(() => null, (error: Error) => error);
  const until = Date.now() + 10_000;
  while (!state.pendingApprovals.size && Date.now() < until) await new Promise(ok => setTimeout(ok, 10));
  const card = [...state.pendingApprovals.values()][0]; if (!card) await observed;
  assert.ok(card, "revised push consent card must be FOUND");
  try { assert.match(card.summary, /Approve push to .*remote.git, remote origin, branch main from main/, "the first card must name the destination, without a generic approval before it"); }
  finally { handleMessage(f.ws, JSON.stringify({ type: "answerApproval", requestId: "revised-ask-push", tabId: f.tab.id, approvalId: card.approvalId, allow: false })); }
  assert.match((await observed)!.message, /owner denied/);
  assert.equal(f.git("ls-remote", f.remote, "refs/heads/main"), "");
});


for (const drift of ["remote", "branch"]) test(`push refuses transient ${drift} discovery even when live offer returns to approved destination`, async (t) => {
  const f = await ready(t);
  f.git("push", "-u", "origin", "main");
  f.git("remote", "add", "elsewhere", f.remote);
  let injected = false, restored = false, pushed = false;
  const command = (_folder: string, args: string[]) => {
    if (args.includes("--format=%(upstream:remotename)%00%(upstream:remoteref)")) {
      f.git("config", drift === "remote" ? "branch.main.remote" : "branch.main.merge", drift === "remote" ? "elsewhere" : "refs/heads/other");
      injected = true;
    }
    if (args[0] === "rev-list" && injected && !restored) {
      f.git("config", "branch.main.remote", "origin"); f.git("config", "branch.main.merge", "refs/heads/main");
      restored = true;
    }
    if (args[0] === "push") pushed = true;
    return f.git(...args);
  };
  await assert.rejects(() => executeFixedGit(f.actor, f.get(), f.action("push"), command),
    /push destination changed during discovery/, "transient destination must be compared with the final offer");
  assert.equal(injected, true, "intermediate destination discovery must observe real changed Git configuration");
  assert.equal(restored, true, "live Git configuration must return to the approved destination before the last recheck");
  assert.equal(pushed, false, "transient destination must never reach push");
  assert.equal(f.git("ls-remote", f.remote, "refs/heads/other"), "");
});

test("unapproved bound push in Ask uses only the destination consent card", async (t) => {
  const f = await ready(t); await setMode(f, "ask");
  f.store.changeTabPolicy(f.expected(), "scope-approval", false, confirmation("scope-approval"), f.actors.owner);
  assert.equal(f.get().ownerScopeApproval, null);
  const observed = launchFixedAction(f.actor, f.expected(), f.action("push"), "Push unapproved work").then(() => null, (error: Error) => error);
  const until = Date.now() + 10_000;
  while (!state.pendingApprovals.size && Date.now() < until) await new Promise(ok => setTimeout(ok, 10));
  const card = [...state.pendingApprovals.values()][0]; if (!card) await observed;
  assert.ok(card, "unapproved bound push consent card must be FOUND");
  try { assert.match(card.summary, /Approve push to/, "unapproved push must show destination consent first"); }
  finally { handleMessage(f.ws, JSON.stringify({ type: "answerApproval", requestId: "unapproved-ask-push", tabId: f.tab.id, approvalId: card.approvalId, allow: false })); }
  assert.match((await observed)!.message, /owner denied/);
});

test("push refuses permission changed while destination consent is open", async (t) => {
  const { syncBuiltinESMExports } = await import("node:module");
  const fs = (await import("node:fs")).default;
  const f = await ready(t, ["push"], false, true); await setMode(f, "accept");
  const pending = await pushConsent(f);
  const leader = state.leaders.get(f.tab.id)!;
  assert.equal(await leader.setPermissionMode("bypass"), true, "real live permission setter changes mode while consent is open");
  // Restore the transient permission at the next content read, after the consent
  // guard. Without that guard, later Git checks see the original permission.
  const read = fs.openSync;
  const mock = t.mock.method(fs, "openSync", ((file: any, ...args: any[]) => {
    if (String(file) === join(f.project, "a.txt")) void leader.setPermissionMode("accept");
    return (read as any)(file, ...args);
  }) as typeof read); syncBuiltinESMExports();
  try {
    pending.answer(true);
    const error = await pending.observed;
    if (!error) assert.equal(f.git("--git-dir", f.remote, "rev-parse", "refs/heads/main"), f.git("rev-parse", "HEAD"), "mutation reached a real push");
    assert.ok(error, "stale consent must refuse push");
    assert.match(error.message, /The task or permission changed while approving shipping\./);
    assert.equal(f.git("ls-remote", f.remote, "refs/heads/main"), "", "stale consent never pushes");
  } finally { mock.mock.restore(); syncBuiltinESMExports(); }
});
