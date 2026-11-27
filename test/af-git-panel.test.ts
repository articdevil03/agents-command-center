import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { readGitChanges, readTabNotes } from "../server/changes.ts";
import { changeGeneration, changesByTab, notesByTab } from "../server/main/state.ts";
import type { RunCli } from "../server/settings.ts";

// Audit findings 13 and 14: the Git panel says only what was measured. Each case runs the real refresh (workspace.ts), the real reader (changes.ts),
// the real state message (broadcast.ts) and the real panel renderer (08a-sidebar-details.js); only the far edges (git itself, the other state) are fakes.
const TAB = "t1";
const folder = "C:/temporary/af-git-project";

function loadSource(file: string, context: Record<string, unknown>, expression: string) {
  const raw = file.endsWith(".ts") ? stripTypeScriptTypes(readFileSync(file, "utf8")) : readFileSync(file, "utf8");
  const imported = [...raw.matchAll(/^import\s+((?:.|\r?\n)*?)from\s+"[^"]+";/gm)].flatMap((m) => m[1].replace(/[{}]/g, "").split(",").map((n) => n.trim().replace(/^type\s+/, "")).filter(Boolean));
  const stubs: Record<string, unknown> = {};
  for (const name of imported) stubs[name] = () => ({});
  const source = raw.replace(/^import\s+(?:.|\r?\n)*?from\s+"[^"]+";\r?\n/gm, "").replaceAll("export async function", "async function").replaceAll("export function", "function");
  return runInNewContext(`${source};${expression}`, { ...stubs, ...context });
}
const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function stateContext(): Record<string, any> {
  const workspaces = { projects: [{ id: "p", name: "P", folder, tabs: [{ id: TAB, name: "T", folder }] }] };
  const settingsService = {
    state: { permissionActions: {}, vault: { path: "" }, catalogTools: {}, uploads: {} }, snapshot: () => ({ tools: {} }),
    models: { busy: false }, login: { busy: false }, installer: { busy: false }, refreshProjectInstructions() {},
  };
  return {
    workspaces, settingsService, selectedTabId: TAB, tabs: new Map(), changesByTab, notesByTab, changeGeneration,
    clone: (v: unknown) => JSON.parse(JSON.stringify(v)), runtimeFor: () => ({ state: { runs: [], seats: [] }, stalledRuns: new Set() }), runtimeCrew: () => [],
    duplicateNameHint: () => ({}), fixedCrewState: () => ({}), leaders: new Map(), hasAcpLeader: () => false, effectiveMode: () => "ask", pendingApprovals: new Map(),
    requestsStore: { pendingCount: () => 0, list: () => [] }, chatStore: { counters: () => ({ revision: 0, savedRevision: 0 }) },
    getWorkingSeats: () => [], getRunViews: () => [], isBusy: () => false, tabHasActiveWork: () => false, saveEligibility: () => ({}), saveReceipts: new Map(),
    taskGateState: () => ({ offGates: [] }), firstRunRequired: () => false, FIXED_CREW: [], acpClis: [], launchSafety: { blocked: [], uncertain: [], released: [], notices: [] },
    clientPrefs: {}, requestActions: {}, clients: new Set(), laggingClients: new Set(), activeLeaderTurns: new Set(), savingTabs: new Map(), vaultCopyAttention: new Set(),
    leaderActivity: new Map(), leaderJobs: new Map(), leaderModels: new Map(), leaderUsage: new Map(), runOutput: new Map(), runUsage: new Map(), reportedChatProblems: new Set(),
    describeError: String, isRunning: () => false, dataRoot: "unused", memoryStoreFor: () => ({ handoverSuppressed: () => false }),
    tabLocation: (id: string) => (id === TAB ? { tab: workspaces.projects[0].tabs[0] } : undefined),
    readTabNotes, readGitChanges, console,
  };
}

// The page, with the real renderer: what the owner would read in the Git panel for the tab in this state message.
function panel(tab: any): string {
  const els: Record<string, { innerHTML: string }> = { lowerBody: { innerHTML: "" } };
  const render = loadSource("public/app/08a-sidebar-details.js", { $: (id: string) => (els[id] ??= { innerHTML: "" }), currentTab: () => tab, esc }, "renderChanges");
  render();
  return els.lowerBody.innerHTML;
}
// One refresh: the fake runner answers status (and the last-commit log); the tab as the next state message carries it comes back with its rendered panel.
async function refreshed(answer: RunCli | null, ctx: Record<string, any> = stateContext()) {
  const sent: unknown[] = [];
  Object.assign(ctx, { broadcast: (message: unknown) => sent.push(message), cliRunner: answer });
  if (answer) await loadSource("server/main/workspace.ts", ctx, "refreshTabDetails")(TAB);
  const message: any = loadSource("server/main/broadcast.ts", ctx, "stateMessage")();
  const tab = message.projects[0].tabs[0];
  return { tab, html: panel(tab), broadcasts: sent.length };
}
const status = (stdout: string, code = 0, stderr = ""): RunCli => async (_bin, args) => (args.includes("status") ? { code, stdout, stderr } : { code: 0, stdout: "abc123\0a commit\n", stderr: "" });
const remoteRow = (html: string) => html.match(/data-change-row="remote"><span>Remote<\/span><span[^>]*>([^<]*)</)?.[1] ?? null;
const header = (line: string) => `${line}\0 M a.txt\0`;
const NOT_A_REPO_STDERR = "fatal: not a git repository (or any of the parent directories): .git";

function reset() { changesByTab.clear(); notesByTab.clear(); changeGeneration.clear(); }

test("af-git 1: before any refresh the panel is unknown (null), never an empty non-repository", async () => {
  reset();
  const { tab, html } = await refreshed(null);
  assert.equal(tab.changes, null);
  assert.match(html, /data-change-unavailable/);
  assert.doesNotMatch(html, /data-change-not-repo|Up to date/);
});

for (const [name, runner] of [
  ["a runner that throws", (async () => { throw new Error("spawn failed"); }) as RunCli],
  ["a timeout (code 124)", status("", 124)],
  ["a failed spawn (code -1)", status("", -1)],
  ["a missing git (code 127)", status("", 127)],
  ["status that fails for another reason (dubious ownership)", status("", 128, "fatal: detected dubious ownership in repository")],
  ["a missing folder", status("", 128, "fatal: cannot change to 'x': No such file or directory")],
  ["empty output with exit 0", status("")],
  ["output with no branch header", status(" M a.txt\0")],
  ["a malformed count bracket", status("## main...origin/main [sideways 3]\0")],
  ["an empty upstream name", status("## main...\0")],
] as Array<[string, RunCli]>) {
  test(`af-git 2: ${name} is unavailable (null) through refresh, broadcast and render`, async () => {
    reset();
    const { tab, html } = await refreshed(runner);
    assert.equal(tab.changes, null);
    assert.equal(changesByTab.get(TAB), null, "the stored value is null, not a made-up empty repository");
    assert.match(html, /data-change-unavailable/);
    assert.doesNotMatch(html, /data-change-not-repo|Up to date|data-change-row/);
  });
}

test("af-git 3: a failed refresh replaces an earlier good answer with unknown instead of keeping a stale one", async () => {
  reset();
  const ctx = stateContext();
  const good = await refreshed(status(header("## main...origin/main")), ctx);
  assert.equal(good.tab.changes.repo, true);
  const failed = await refreshed(status("", 124), ctx);
  assert.equal(failed.tab.changes, null);
  assert.match(failed.html, /data-change-unavailable/);
});

test("af-git 4: only a positive 'not a git repository' answer is a non-repository", async () => {
  reset();
  const { tab, html } = await refreshed(status("", 128, NOT_A_REPO_STDERR));
  assert.deepEqual(tab.changes, { repo: false, branch: null, ahead: 0, behind: 0, upstream: "none", lastCommit: null, uncommittedFiles: [] });
  assert.match(html, /data-change-not-repo/);
  assert.doesNotMatch(html, /data-change-unavailable/);
});

const CASES: Array<[string, string, { upstream: string; ahead: number; behind: number }, RegExp, boolean]> = [
  ["no upstream", "## main", { upstream: "none", ahead: 0, behind: 0 }, /^No upstream branch/, false],
  ["a branch with no commits yet", "## No commits yet on main", { upstream: "none", ahead: 0, behind: 0 }, /^No upstream branch/, false],
  ["a detached head", "## HEAD (no branch)", { upstream: "none", ahead: 0, behind: 0 }, /^No upstream branch/, false],
  ["a gone upstream", "## main...origin/main [gone]", { upstream: "gone", ahead: 0, behind: 0 }, /^Upstream branch is gone/, false],
  ["ahead", "## main...origin/main [ahead 1]", { upstream: "present", ahead: 1, behind: 0 }, /^1 commit not pushed$/, false],
  ["behind", "## main...origin/main [behind 2]", { upstream: "present", ahead: 0, behind: 2 }, /^2 commits behind$/, false],
  ["diverged", "## main...origin/main [ahead 3, behind 2]", { upstream: "present", ahead: 3, behind: 2 }, /^3 commits not pushed · 2 behind \(diverged\)$/, false],
  ["equal tracking branches", "## main...origin/main", { upstream: "present", ahead: 0, behind: 0 }, /^Up to date$/, true],
];
for (const [name, line, expected, text, upToDate] of CASES) {
  test(`af-git 5: ${name} shows its own measured state`, async () => {
    reset();
    const { tab, html } = await refreshed(status(header(line)));
    assert.equal(tab.changes.repo, true);
    assert.deepEqual({ upstream: tab.changes.upstream, ahead: tab.changes.ahead, behind: tab.changes.behind }, expected);
    assert.match(remoteRow(html) ?? "", text);
    assert.equal(/Up to date/.test(html), upToDate, "Up to date only when a tracking branch is confirmed equal");
  });
}

test("af-git 6: the reader itself returns null and the exact upstream states (no repository is not the same as no answer)", async () => {
  assert.equal(await readGitChanges("", status("")), null, "no folder is no evidence of a non-repository");
  assert.equal(await readGitChanges(folder, status("", 124)), null);
  assert.equal((await readGitChanges(folder, status("## main...origin/main [gone]\0")))?.upstream, "gone");
  assert.equal((await readGitChanges(folder, status("", 128, NOT_A_REPO_STDERR)))?.repo, false);
});

test("af-git 7: a repository payload with no upstream state is shown as unavailable remote, never Up to date", () => {
  const html = panel({ folder, changes: { repo: true, branch: "main", ahead: 0, behind: 0, lastCommit: null, uncommittedFiles: [] } });
  assert.match(remoteRow(html) ?? "", /^Remote status unavailable$/);
  assert.doesNotMatch(html, /Up to date/);
});

// Audit round 1, finding 8: the Last commit row says what was measured: the hash, no commit yet, or that the lookup failed.
const commitRow = (html: string) => html.match(/data-change-row="commit"><span>Last commit<\/span><span[^>]*>([^<]*)</)?.[1] ?? null;
const logAnswer = (log: { code: number; stdout: string; stderr: string } | "throw", header = "## main"): RunCli => async (_bin, args) => {
  if (args.includes("status")) return { code: 0, stdout: header + "\0", stderr: "" };
  if (log === "throw") throw new Error("spawn failed");
  return log;
};
for (const [name, runner, shown, value] of [
  ["a timed-out log", logAnswer({ code: 124, stdout: "", stderr: "" }), "Last commit unavailable right now", "unavailable"],
  ["a failed log", logAnswer({ code: 128, stdout: "", stderr: "fatal: bad object" }), "Last commit unavailable right now", "unavailable"],
  ["a throwing log", logAnswer("throw"), "Last commit unavailable right now", "unavailable"],
  ["an unborn branch", logAnswer({ code: 128, stdout: "", stderr: "fatal: does not have any commits yet" }, "## No commits yet on main"), "No commit recorded", null],
  ["a normal commit", logAnswer({ code: 0, stdout: "abc123\0a commit\n", stderr: "" }), "abc123", { hash: "abc123", subject: "a commit" }],
] as Array<[string, RunCli, string, unknown]>) {
  test(`af-git 8: ${name} shows "${shown}" through refresh, broadcast and render`, async () => {
    reset();
    const { tab, html } = await refreshed(runner);
    assert.deepEqual(tab.changes.lastCommit, value);
    assert.equal(commitRow(html), shown);
  });
}

// Audit round 2, finding 9: a payload with no lastCommit field at all (an older cached one) is missing data, never "No commit recorded".
test("af-git 9: a repository payload with no lastCommit field says unavailable, only an explicit null says no commit", () => {
  const base = { repo: true, branch: "main", ahead: 0, behind: 0, upstream: "none", uncommittedFiles: [] };
  assert.equal(commitRow(panel({ folder, changes: { repo: true } })), "Last commit unavailable right now");
  assert.equal(commitRow(panel({ folder, changes: { ...base } })), "Last commit unavailable right now");
  assert.equal(commitRow(panel({ folder, changes: { ...base, lastCommit: null } })), "No commit recorded");
});
