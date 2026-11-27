import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { setup } from "./pack-a-fix8-fixture.ts";
import { shippingOffer } from "../server/fixed-crew/task-shipping.ts";
import { executeFixedGit } from "../server/main/fixed-task-actions.ts";
import { fixedTaskMessages } from "../server/main/messages/fixed-tasks.ts";
import { setEnv } from "./temp-root.ts";

// Findings 3 and 10: real scratch Git repositories, real index and refs. Only finite-command descendant observation is injected.
const restoreGitEnv = setEnv({ CC_TEST_FAKE_CLI: "1" });
const { setGitProcessBoundaryForTests } = await import("../server/fixed-crew/git-process.ts");
after(() => { setGitProcessBoundaryForTests(); restoreGitEnv(); });
const watch = () => ({ sweep: async () => 0, failed: 0 }) as any;

type Opts = { nested?: boolean; unborn?: boolean; legacy?: boolean; noRemote?: boolean; paths?: string[]; selected?: string[];
  base?: Record<string, string>; change?: (f: any) => void };
async function ready(t: any, o: Opts = {}) {
  t.after(setEnv({ CC_TEST_FAKE_CLI: "1" }));
  const paths = o.paths ?? ["a.txt"], selected = o.selected ?? ["commit", "push"];
  const f = await setup(t, { shipping: o.legacy ? selected : [], paths, blocks: [{ id: "b1", scope: "Task", paths }],
    risk: { level: "small", reason: "Contained", paths, verification: ["Focused check"] } });
  for (const [slot, assignment] of Object.entries(f.seats)) f.tab.fixedCrew!.preferences[slot].assignment = assignment;
  const top = o.nested ? f.root : f.project, sub = o.nested ? "project/" : "";
  const g = (...args: string[]) => execFileSync("git", args, { cwd: top, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const file = (name: string, text: string) => { mkdirSync(join(f.project, ...name.split("/").slice(0, -1)), { recursive: true }); writeFileSync(join(f.project, name), text); };
  const rm = (name: string) => unlinkSync(join(f.project, name));
  g("init", "-b", "main"); g("config", "user.name", "Shipping test"); g("config", "user.email", "ship@example.com");
  for (const [name, text] of Object.entries(o.base ?? {})) file(name, text);
  if (!o.unborn) { g("add", ...["a.txt", ...Object.keys(o.base ?? {})].map((n) => sub + n)); g("commit", "-m", "fixture"); }
  const remote = join(f.root, "remote.git"); mkdirSync(remote); g("init", "--bare", remote);
  if (!o.noRemote) g("remote", "add", "origin", remote);
  const fx: any = { ...f, g, file, rm, sub, remote, calls: [] as string[][], hook: { fn: undefined as undefined | ((args: string[]) => void) } };
  o.change?.(fx);
  setGitProcessBoundaryForTests({ watch, spawn: (program, args, options) => {
    const own = args.slice(args.indexOf("-C") + 2); fx.calls.push(own); fx.hook.fn?.(own);
    return spawn(program, args, options);
  } });
  t.after(() => setGitProcessBoundaryForTests());
  if (o.legacy) f.approve();
  else {
    const offer = await shippingOffer(f.tab.id, f.project);
    await new Map(fixedTaskMessages()).get("approveFixedPlan")!(f.ws, { type: "approveFixedPlan", ...f.expected(), shipping: selected, offerDigest: offer.digest });
  }
  f.run("build"); f.run("check", { checkName: "unit" }); f.run("review");
  fx.go = (kind: "checkpoint" | "commit" | "push") => executeFixedGit(f.actor, f.get(), { kind, route: "normal", change: "none" });
  fx.staged = () => g("diff", "--cached", "--name-only").split(/\r?\n/).filter(Boolean);
  fx.names = (rev = "HEAD") => g("show", "--name-only", "--format=", rev).split(/\r?\n/).filter(Boolean);
  fx.ran = (name: string) => fx.calls.filter((c: string[]) => c[0] === name);
  fx.terminal = () => {
    const lines = readFileSync(join(f.root, "execution-logs", `${f.get().executions.at(-1)!.id}.log`), "utf8").trim().split("\n");
    return JSON.parse(lines.at(-1)!);
  };
  return fx;
}
const dirty = (f: any) => f.file("a.txt", "two");

test("control: repo-root tab commits its owned change and leaves the index clean", async (t) => {
  const f = await ready(t, { change: dirty }), before = f.g("rev-parse", "HEAD");
  await f.go("commit");
  assert.equal(f.g("rev-parse", "HEAD~1"), before); assert.deepEqual(f.names(), ["a.txt"]); assert.deepEqual(f.staged(), []);
});

test("subfolder tab commit: Git sees repository-relative names, the pathspecs stay tab-relative", async (t) => {
  const f = await ready(t, { nested: true, change: dirty }), before = f.g("rev-parse", "HEAD");
  await f.go("commit");
  assert.equal(f.g("rev-parse", "HEAD~1"), before); assert.deepEqual(f.names(), ["project/a.txt"]); assert.deepEqual(f.staged(), []);
  assert.deepEqual(f.ran("add").at(-1), ["add", "--", "a.txt"]);
  assert.deepEqual(f.ran("commit").at(-1).slice(-2), ["--", "a.txt"], "commit pathspec is tab-relative");
  assert.equal(f.calls.some((c: string[]) => c.some((a) => a.startsWith("project/"))), false, "no operation uses a repository-relative pathspec");
  assert.equal(f.terminal().verification, "accepted");
});

test("subfolder tab checkpoint commits only the pack files", async (t) => {
  const f = await ready(t, { nested: true, change: (x) => { dirty(x); x.file("other.txt", "not owned"); } });
  await f.go("checkpoint");
  assert.deepEqual(f.names(), ["project/a.txt"]); assert.match(f.g("log", "-1", "--format=%B"), /Unreviewed local checkpoint/);
  assert.equal(f.g("status", "--porcelain", "--", "project/other.txt").trim(), "?? project/other.txt", "unowned file stays untouched");
});

test("subfolder tab push of owned outgoing commits reaches the real bare remote", async (t) => {
  const f = await ready(t, { nested: true, change: (x) => { dirty(x); x.g("add", "project/a.txt"); x.g("commit", "-m", "owned work"); } });
  await f.go("push");
  assert.equal(f.g("--git-dir", f.remote, "rev-parse", "refs/heads/main"), f.g("rev-parse", "HEAD"));
  assert.equal(f.g("rev-parse", "@{upstream}"), f.g("rev-parse", "HEAD"));
});

for (const [outside, where] of [["project/other.txt", "same folder"], ["outside.txt", "outside the tab"]]) {
  test(`subfolder tab push refuses an outgoing file in the ${where}`, async (t) => {
    const f = await ready(t, { nested: true, change: (x) => { writeFileSync(join(x.root, "outside.txt"), "x"); x.file("other.txt", "y"); x.g("add", outside); x.g("commit", "-m", "extra"); } });
    await assert.rejects(() => f.go("push"), (e: Error) => { assert.match(e.message, /outgoing commits include files outside this pack/); assert.ok(e.message.includes(outside.split("/").at(-1)!)); return true; });
    assert.equal(f.g("--git-dir", f.remote, "for-each-ref", "refs/heads").trim(), "", "nothing reached the remote");
    assert.equal(f.ran("push").length, 0, "push never ran");
  });
}

test("subfolder tab: pre-staged owned files are refused and stay staged, HEAD unchanged", async (t) => {
  const f = await ready(t, { nested: true, change: (x) => { dirty(x); x.g("add", "project/a.txt"); } }), before = f.g("rev-parse", "HEAD");
  await assert.rejects(() => f.go("commit"), /Pack files already have staged changes/);
  assert.equal(f.g("rev-parse", "HEAD"), before); assert.deepEqual(f.staged(), ["project/a.txt"]);
  assert.equal(f.ran("add").length + f.ran("commit").length, 0, "no index or history command ran");
});

test("subfolder tab: unrelated staged files stay staged and out of the commit", async (t) => {
  const f = await ready(t, { nested: true, change: (x) => { dirty(x); x.file("other.txt", "o"); writeFileSync(join(x.root, "outside.txt"), "x"); x.g("add", "project/other.txt", "outside.txt"); } });
  await f.go("commit");
  assert.deepEqual(f.names(), ["project/a.txt"]); assert.deepEqual(f.staged().sort(), ["outside.txt", "project/other.txt"]);
});

test("subfolder tab: a deleted owned file commits as a deletion", async (t) => {
  const f = await ready(t, { nested: true, change: (x) => x.rm("a.txt") });
  await f.go("commit");
  assert.equal(f.g("show", "--name-status", "--format=").trim(), "D\tproject/a.txt"); assert.deepEqual(f.staged(), []);
});

test("directory ownership honors component boundaries; lookalike siblings stay out", async (t) => {
  const f = await ready(t, { nested: true, paths: ["dir"], base: { "a.txt": "a", "dir/x.txt": "x", "dir2/z.txt": "z" }, change: (x) => {
    x.file("dir/x.txt", "x2"); x.file("dir/sub/y.txt", "y"); x.file("dir2/z.txt", "z2"); x.g("add", "project/dir2/z.txt"); x.file("dir-b.txt", "b");
  } });
  await f.go("commit");
  assert.deepEqual(f.names().sort(), ["project/dir/sub/y.txt", "project/dir/x.txt"]);
  assert.deepEqual(f.staged(), ["project/dir2/z.txt"], "the lookalike directory stays staged, untouched");
});

test("directory ownership: an outgoing lookalike directory commit refuses the push", async (t) => {
  const f = await ready(t, { nested: true, paths: ["dir"], base: { "dir/x.txt": "x", "dir2/z.txt": "z" }, change: (x) => { x.file("dir2/z.txt", "z2"); x.g("add", "project/dir2/z.txt"); x.g("commit", "-m", "lookalike"); } });
  await assert.rejects(() => f.go("push"), /outgoing commits include files outside this pack.*z\.txt/);
  assert.equal(f.ran("push").length, 0);
});

for (const kind of ["commit", "checkpoint"] as const) for (const nested of [false, true]) {
  test(`branch changed before launch: ${kind} (${nested ? "subfolder" : "root"}) refuses before any index change`, async (t) => {
    const f = await ready(t, { nested, change: dirty }), main = f.g("rev-parse", "main");
    f.g("checkout", "-b", "other");
    await assert.rejects(() => f.go(kind), /not the approved commit branch/);
    assert.equal(f.g("rev-parse", "main"), main); assert.equal(f.g("rev-parse", "other"), main); assert.deepEqual(f.staged(), []);
    assert.equal(f.ran("add").length + f.ran("commit").length + f.ran("reset").length, 0, "no index or history command ran");
    assert.equal(f.terminal().verification, "rejected"); assert.equal(f.terminal().finalized, true);
  });
}

test("branch changed during staging (same commit): no commit, staging restored, terminal record rejected", async (t) => {
  const f = await ready(t, { nested: true, change: dirty }), main = f.g("rev-parse", "main");
  let seenAdd = false, switched = false;
  f.hook.fn = (args: string[]) => { if (args[0] === "add") seenAdd = true; else if (seenAdd && !switched && args[0] === "symbolic-ref") { switched = true; f.g("checkout", "-b", "other"); } };
  await assert.rejects(() => f.go("commit"), /not the approved commit branch/);
  assert.equal(switched, true, "the switch ran after the add"); assert.equal(f.ran("add").length, 1); assert.equal(f.ran("commit").length, 0, "commit never ran");
  assert.equal(f.g("rev-parse", "main"), main); assert.equal(f.g("rev-parse", "other"), main); assert.deepEqual(f.staged(), [], "our staging was undone");
  assert.equal(f.ran("reset").length, 1); assert.equal(f.terminal().verification, "rejected"); assert.equal(f.terminal().finalized, true);
  assert.equal(f.get().executions.at(-1).status, "failed");
});

test("branch switched to a branch with a different commit during staging: staging undone against the new HEAD", async (t) => {
  const f = await ready(t, { nested: true, change: (x) => {
    x.g("branch", "other"); x.g("checkout", "other"); writeFileSync(join(x.root, "elsewhere.txt"), "e"); x.g("add", "elsewhere.txt"); x.g("commit", "-m", "other work");
    x.g("checkout", "main"); dirty(x);
  } });
  const main = f.g("rev-parse", "main"), other = f.g("rev-parse", "other");
  let seenAdd = false, switched = false;
  f.hook.fn = (args: string[]) => { if (args[0] === "add") seenAdd = true; else if (seenAdd && !switched && args[0] === "symbolic-ref") { switched = true; f.g("checkout", "other"); } };
  await assert.rejects(() => f.go("commit"), /not the approved commit branch/);
  assert.equal(switched, true); assert.equal(f.g("rev-parse", "main"), main); assert.equal(f.g("rev-parse", "other"), other); assert.deepEqual(f.staged(), []);
  assert.equal(f.ran("commit").length, 0); assert.equal(f.terminal().finalized, true);
  assert.equal(f.g("status", "--porcelain", "--", "project/a.txt").trim(), "M project/a.txt", "the owner's edit is still in the working tree");
});

test("commit with no remote: commit is allowed on the approved branch and refused after a branch change", async (t) => {
  const f = await ready(t, { nested: true, noRemote: true, selected: ["commit"], change: dirty });
  assert.equal(f.get().plan.shippingDestination.remote, null); assert.equal(f.get().plan.shippingDestination.localBranch, "main");
  f.g("checkout", "-b", "other");
  await assert.rejects(() => f.go("commit"), /not the approved commit branch/); assert.deepEqual(f.staged(), []);
  f.g("checkout", "main"); await f.go("commit");
  assert.deepEqual(f.names(), ["project/a.txt"]); assert.equal(f.g("symbolic-ref", "HEAD").trim(), "refs/heads/main");
});

test("legacy control: an old plan without a destination commits on the branch it launches on", async (t) => {
  const f = await ready(t, { legacy: true, change: dirty });
  assert.equal(f.get().plan.shippingDestination, undefined); f.g("checkout", "-b", "feature");
  await f.go("commit");
  assert.equal(f.g("symbolic-ref", "HEAD").trim(), "refs/heads/feature"); assert.deepEqual(f.names(), ["a.txt"]);
});

test("legacy plan: a branch change during staging is still refused", async (t) => {
  const f = await ready(t, { legacy: true, nested: true, change: dirty }), main = f.g("rev-parse", "main");
  let seenAdd = false, switched = false;
  f.hook.fn = (args: string[]) => { if (args[0] === "add") seenAdd = true; else if (seenAdd && !switched && args[0] === "symbolic-ref") { switched = true; f.g("checkout", "-b", "other"); } };
  await assert.rejects(() => f.go("commit"), /not the approved commit branch/);
  assert.equal(f.g("rev-parse", "main"), main); assert.deepEqual(f.staged(), []); assert.equal(f.ran("commit").length, 0);
});

test("unborn control: the first commit in a subfolder tab holds only the owned file", async (t) => {
  const f = await ready(t, { legacy: true, unborn: true, nested: true, selected: ["commit"], change: (x) => { dirty(x); x.file("other.txt", "o"); } });
  assert.throws(() => f.g("rev-parse", "--verify", "HEAD"), "HEAD starts unborn");
  await f.go("commit");
  assert.deepEqual(f.names(), ["project/a.txt"]); assert.equal(f.g("rev-list", "--count", "HEAD").trim(), "1");
  assert.equal(f.g("symbolic-ref", "HEAD").trim(), "refs/heads/main");
});

// Audit round 1, finding 4: a repository setting must not change which names the ownership guard sees.
test("diff.relative=true in the repository: a pre-staged owned file is still refused (names stay repository-relative)", async (t) => {
  const f = await ready(t, { nested: true, change: (x) => { x.g("config", "diff.relative", "true"); dirty(x); x.g("add", "project/a.txt"); } }), before = f.g("rev-parse", "HEAD");
  await assert.rejects(() => f.go("commit"), /Pack files already have staged changes/);
  assert.equal(f.g("rev-parse", "HEAD"), before); assert.deepEqual(f.staged(), ["project/a.txt"]);
  assert.equal(f.ran("add").length + f.ran("commit").length, 0, "no index or history command ran");
});

test("a staged rename that moves an owned file out of the pack is refused: both sides are checked", async (t) => {
  const f = await ready(t, { nested: true, change: (x) => { x.g("mv", "project/a.txt", "project/moved.txt"); } }), before = f.g("rev-parse", "HEAD");
  await assert.rejects(() => f.go("commit"), /Pack files already have staged changes/);
  assert.equal(f.g("rev-parse", "HEAD"), before); assert.equal(f.ran("add").length + f.ran("commit").length, 0, "no index or history command ran");
});

test("diff.relative=true: a staged rename out of the pack is refused too", async (t) => {
  const f = await ready(t, { nested: true, change: (x) => { x.g("config", "diff.relative", "true"); x.g("mv", "project/a.txt", "project/moved.txt"); } });
  await assert.rejects(() => f.go("commit"), /Pack files already have staged changes/);
  assert.equal(f.ran("add").length + f.ran("commit").length, 0);
});

test("diff.relative=true: a committed-names check and the outgoing check still name repository paths (push refuses a lookalike)", async (t) => {
  const f = await ready(t, { nested: true, paths: ["dir"], base: { "dir/x.txt": "x", "dir2/z.txt": "z" }, change: (x) => { x.g("config", "diff.relative", "true"); x.file("dir2/z.txt", "z2"); x.g("add", "project/dir2/z.txt"); x.g("commit", "-m", "lookalike"); } });
  await assert.rejects(() => f.go("push"), /outgoing commits include files outside this pack.*z\.txt/);
  assert.equal(f.ran("push").length, 0);
});
