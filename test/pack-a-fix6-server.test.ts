import test, { after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, lstatSync, unlinkSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { disableFixtureCrewOnly, fixtureLeaderOptions } from "./crew-only-fixture.ts";

// Vendor transport is faked. Server tools, approval handlers, task storage and Leader turns are real. The Leader sees the blocked
// notice and the live gate facts. Only the vendor process is faked; admission, the task store and the turn are the real modules.
const root = mkdtempSync(join(tmpdir(), "cc-fix6-"));
const previous = { data: process.env.CC_DATA_DIR, packaged: process.env.CC_TEST_FORCE_PACKAGED };
process.env.CC_DATA_DIR = root; process.env.CC_TEST_FORCE_PACKAGED = "1";
after(() => {
  if (previous.data === undefined) delete process.env.CC_DATA_DIR; else process.env.CC_DATA_DIR = previous.data;
  if (previous.packaged === undefined) delete process.env.CC_TEST_FORCE_PACKAGED; else process.env.CC_TEST_FORCE_PACKAGED = previous.packaged;
  const folders = [root];
  for (const folder of folders) {
    assert.equal(lstatSync(folder).isSymbolicLink(), false, folder);
    for (const name of readdirSync(folder)) {
      const path = join(folder, name), info = lstatSync(path);
      assert.equal(info.isSymbolicLink(), false, path);
      if (info.isDirectory()) folders.push(path); else unlinkSync(path);
    }
  }
  for (const folder of folders.reverse()) { assert.deepEqual(readdirSync(folder), []); rmdirSync(folder); }
});

const paths = await import("../server/config-files.ts");
assert.equal(resolve(paths.dataRoot), resolve(root));
const state = await import("../server/main/state.ts");
const turns = await import("../server/main/leader-turn.ts");
const sessions = await import("../server/main/leader-session.ts");
const { SettingsService } = await import("../server/settings.ts");
const { ChatStore } = await import("../server/chat-store.ts");
const { RequestsStore } = await import("../server/requests.ts");
const { readClientPrefs } = await import("../server/config.ts");
const { createTaskStore } = await import("../server/fixed-crew/task-store.ts");
const { fixedProject, fixedTab, fixedWorkspaces } = await import("./fixed-server-fixture.ts");
const tick = () => new Promise<void>((ok) => setImmediate(ok));

function codexPeer() {
  const stdout = new PassThrough(), stderr = new PassThrough(), starts: any[] = [];
  const emit = (message: any) => stdout.write(JSON.stringify(message) + "\n");
  const child: any = Object.assign(new EventEmitter(), { stdout, stderr, exitCode: null, signalCode: null });
  child.stdin = new Writable({ write(chunk, _encoding, done) {
    for (const line of String(chunk).trim().split("\n")) {
      const request = JSON.parse(line);
      if (!request.method || request.id === undefined) continue;
      let result = {};
      if (request.method === "thread/start") result = { thread: { id: "fake-thread" } };
      if (request.method === "turn/start") { starts.push(request); result = { turn: { id: "turn-1" } }; }
      queueMicrotask(() => emit({ id: request.id, result }));
    }
    done();
  } });
  return { child, starts, complete: () => emit({ method: "turn/completed", params: { turn: { id: "turn-1", status: "completed" } } }),
    close: () => { child.stdin.destroy(); stdout.destroy(); stderr.destroy(); } };
}

const { fixture } = await import("./fixed-crew-task-plan.test.ts");
const { saveJournal, executionJournal } = await import("../server/fixed-crew/task-execution.ts");
const { fixedLeaderSpecs, verifyFixedEvidence } = await import("../server/main/fixed-task-tools.ts");
const { fixedTaskMessages } = await import("../server/main/messages/fixed-tasks.ts");
const { settingsMessages } = await import("../server/main/messages/settings.ts");
const { approvalMessages } = await import("../server/main/messages/approvals.ts");
const { askLeaderApproval } = await import("../server/main/approvals.ts");
const { createPermissionHandler } = await import("../server/leader-opencode/permission-handler.ts");
const { buildLeaderOptions } = await import("../server/leader/claude-options.ts");

async function setup(t: any, overrides = {}) {
  const cleanups: Array<() => void> = [];
  const f = fixture({ after: (fn) => cleanups.push(fn) }, overrides);
  const tab = fixedTab("tab1", f.project, { leader: { cli: "codex", model: "gpt-6-sol", effort: "low" } });
  disableFixtureCrewOnly(f.root, [tab.id]);
  const peers: ReturnType<typeof codexPeer>[] = [], replies: any[] = [];
  const ws: any = { readyState: 1, bufferedAmount: 0, send: (raw: string) => replies.push(JSON.parse(raw)) };
  state.setDataRoot(f.root); state.setWorkspaces(fixedWorkspaces([fixedProject("fix6", f.project, [tab])]));
  state.setFixedTasks(f.store); state.setSelectedTabId(tab.id); state.tabs.clear(); state.clients.clear(); state.clients.add(ws);
  state.setBlockedSeatKeys(new Set()); state.setUnconfirmedRunIds(new Set());
  state.setLaunchSafety({ blocked: [], uncertain: [], released: [], notices: [] });
  state.setChatStore(new ChatStore(join(f.root, "chats"))); state.setRequestsStore(new RequestsStore(f.root));
  state.setClientPrefs(readClientPrefs()); state.setAcpClis([]);
  state.setFolderActivity({ beginOwn: () => 0, endOwn() {}, watchFolders() {}, noteSession() {}, pending: () => [] } as any);
  state.setCliRunner(async () => ({ code: 1, stdout: "", stderr: "not a repository" }));
  state.setSettingsService(new SettingsService({ dataRoot: f.root, runCli: state.cliRunner }));
  state.settingsService.state.tools.codex.installed = true;
  state.setLeaderSpawn((() => { const peer = codexPeer(); peers.push(peer); return peer.child; }) as any);
  t.after(async () => {
    sessions.stopLeaderSession(tab.id, true); state.clients.clear(); state.setLeaderSpawn(undefined);
    state.activeLeaderTurns.clear(); state.runRecords.clear(); for (const peer of peers) peer.close(); await tick(); await tick();
    for (const cleanup of cleanups) cleanup();
  });
  const first = turns.sendLeaderTurn(tab.id, "hello");
  for (let n = 0; n < 200 && !peers[0]?.starts.length; n++) await tick();
  assert.equal(peers[0]?.starts.length, 1, JSON.stringify(replies.filter((r) => r.type === "chatError")));
  peers[0].complete(); assert.equal(await first, true);
  const actor = { tabId: tab.id, instance: state.leaderInstances.get(tab.id)!, sessionId: "fix6-leader" };
  const specs = fixedLeaderSpecs(tab.id, actor.instance);
  const tool = async (name: string, args = {}) => {
    const spec = specs.find((entry) => entry.name === name)!;
    const parsed = (await import("zod")).z.object(spec.shape).parse(args);
    return JSON.parse((await spec.handler(parsed)).content[0].text);
  };
  const journalRun = (id: string) => {
    const run = f.get().executions.find((e) => e.id === id)!;
    const record: any = { id, tabId: tab.id, taskId: f.get().id, planVersion: 1, kind: run.kind, role: run.role,
      selectedSlot: run.role, assignment: f.seats[run.role], selectionReason: "Assigned position", status: "done", processEnded: true, consumed: false, logPath: null };
    const journal = executionJournal(f.root, tab.id); journal.executions.push(record); saveJournal(f.root, tab.id, journal);
    return record;
  };
  const reportRun = (evidence: string[]) => {
    const id = f.action("check"); f.apply({ type: "start", executionId: id });
    const record = journalRun(id), log = join(f.root, `${id}.log`);
    const report = { version: 1, runId: id, taskId: f.get().id, planVersion: 1, evidence, plan: null, findings: [], resolved: [], baseFinal: null, unchanged: [], decisions: [] };
    writeFileSync(log, `CC_REPORT_BEGIN\n${JSON.stringify(report)}\nCC_REPORT_END\n`);
    record.logPath = log;
    const journal = executionJournal(f.root, tab.id); Object.assign(journal.executions.find((r) => r.id === id)!, record); saveJournal(f.root, tab.id, journal);
    state.runRecords.set(id, { tabId: tab.id, seatKey: `${tab.id}.leader`, status: "done", logPath: log } as any);
    return id;
  };
  return { ...f, tab, ws, peers, replies, actor, tool, journalRun, reportRun };
}

test("K2 the real task tool bounds long history, preserves decisions and latest runs, and reads a full run by id", async (t) => {
  const checkName = "check" + "x".repeat(96);
  const f = await setup(t, { checks: [checkName] }); f.approve();
  const small = await f.tool("get_fixed_task");
  assert.deepEqual(small, { task: f.get(), executions: [], nextStep: "Read get_fixed_task and run the next required action through its gates." }, "small tool content retains history and names the next step");
  for (let index = 0; index < 80; index++) {
    const id = f.action("check"); f.apply({ type: "start", executionId: id });
    const run = f.get().executions.at(-1)!;
    f.apply({ type: "result", executionId: id, taskId: f.get().id, planVersion: 1, role: run.role, success: true,
      processEnd: "confirmed", evidence: [`checks/${"e".repeat(450)}-${index}.txt`] }, f.store.actor(run.role, run.sessionId));
    f.verify(id, { checkName }); f.journalRun(id);
  }
  const full = f.get(), journal = executionJournal(f.root, "tab1");
  assert.ok(JSON.stringify({ task: full, executions: journal.executions }).length > 96_500);
  const result = await f.tool("get_fixed_task");
  console.log("K2 bounded characters:", JSON.stringify(result).length);
  assert.ok(JSON.stringify(result).length < 40_000, "bounded task output stays under 40,000 characters");
  for (const key of ["stage", "plan", "ownerScopeApproval", "ownerRoughApproval", "roughRevision", "policySnapshot", "findings", "triage"])
    assert.deepEqual(result.task[key], (full as any)[key], key);
  assert.equal(result.task.revision.digest, full.revision.digest);
  assert.deepEqual(result.task.revision.files, { count: Object.keys(full.revision.files).length, fieldPath: ["task", "revision", "files"] });
  assert.deepEqual((await f.tool("get_fixed_task", { fieldPath: result.task.revision.files.fieldPath })).value, full.revision.files);
  assert.deepEqual(result.task.executions.at(-1), full.executions.at(-1), "latest run is full");
  assert.deepEqual(result.executions.at(-1), journal.executions.at(-1), "latest journal run is full");
  assert.match(JSON.stringify(result), /CUT:.*fieldPath/);
  assert.ok(result.task.checks.every((check: any) => check.name === checkName), "planned check names remain complete");
  const byId = await f.tool("get_fixed_task", { runId: full.executions[0].id });
  assert.deepEqual(byId.taskExecution, full.executions[0]); assert.deepEqual(byId.execution, journal.executions[0]);
  assert.deepEqual((await f.tool("get_fixed_task", { fieldPath: ["task", "checks", "0", "evidence"] })).value, full.checks[0].evidence);
  assert.deepEqual(f.get(), full, "tool compaction never changes storage");
});

test("K3 one bound check run records three checks atomically, rejecting missing, unplanned, duplicate, stale and reused evidence", async (t) => {
  const f = await setup(t, { checks: ["syntax", "diff", "unit"] }); f.approve();
  const id = f.reportRun(["checks/syntax.txt", "checks/diff.txt", "checks/unit.txt"]);
  for (const checkNames of [["syntax", "missing"], ["syntax", "syntax"]]) {
    await assert.rejects(f.tool("verify_task_evidence", { expected: f.expected(), runId: id, checkName: null, checkNames }), /planned check/);
    assert.equal(f.get().checks.length, 0); assert.equal(executionJournal(f.root, "tab1").executions[0].consumed, false);
  }
  // A planned name not mentioned in the bound report cannot be claimed.
  const reportFile = join(f.root, `${id}.log`), original = readFileSync(reportFile, "utf8");
  writeFileSync(reportFile, original.replace('"checks/unit.txt"', '"checks/notunit.txt"'));
  await assert.rejects(f.tool("verify_task_evidence", { expected: f.expected(), runId: id, checkName: null, checkNames: ["syntax", "unit"] }), /missing.*bound report/);
  assert.equal(f.get().checks.length, 0); writeFileSync(reportFile, original);
  const accepted = await f.tool("verify_task_evidence", { expected: f.expected(), runId: id, checkName: null, checkNames: ["syntax", "diff", "unit"] });
  assert.deepEqual(accepted.checks.map((c: any) => c.name), ["syntax", "diff", "unit"], "one run records all three checks");
  await assert.rejects(f.tool("verify_task_evidence", { expected: f.expected(), runId: id, checkName: null, checkNames: ["unit"] }), /already accepted/);
  const stale = f.reportRun(["checks/unit.txt"]); writeFileSync(join(f.project, "a.txt"), "changed");
  await assert.rejects(f.tool("verify_task_evidence", { expected: f.expected(), runId: stale, checkName: null, checkNames: ["unit"] }), /stale/);
  assert.equal(f.get().checks.length, 3);
});

test("K4 owner plan and rough approval each deliver one real Leader turn; repeats, busy and disconnected do not start another", async (t) => {
  const f = await setup(t, { visibleWork: true });
  const handlers = new Map(fixedTaskMessages());
  const requests = new Map();
  const approve = (type: string, requestId: string) => {
    if (!requests.has(requestId)) requests.set(requestId, { type, ...f.expected(requestId),
      ...(type === "approveFixedRough" ? { roughRevision: f.get().roughRevision } : {}) });
    handlers.get(type)!(f.ws, requests.get(requestId));
  };
  const notice = async (count: number, kind: string) => {
    for (let n = 0; n < 200 && f.peers[0].starts.length < count; n++) await tick();
    assert.equal(f.peers[0].starts.length, count, "approval delivers exactly one Leader turn");
    assert.match(f.peers[0].starts.at(-1).params.input[0].text, /Next step: /, "the actual Leader turn carries its next required step");
    assert.match(f.peers[0].starts.at(-1).params.input[0].text, new RegExp(`owner approved the ${kind} for task .* revision .*Read get_fixed_task`));
    f.peers[0].complete(); for (let n = 0; n < 20 && state.activeLeaderTurns.has("tab1"); n++) await tick();
  };
  approve("approveFixedPlan", "approval-one"); await notice(2, "plan");
  approve("approveFixedPlan", "approval-one"); approve("approveFixedPlan", "approval-two");
  assert.equal(f.peers[0].starts.length, 2);
  f.run("rough"); f.run("visualCheck"); f.run("inspect");
  approve("approveFixedRough", "rough-one"); await notice(3, "rough");
  approve("approveFixedRough", "rough-two"); assert.equal(f.peers[0].starts.length, 3);
  f.apply({ type: "plan", plan: { ...f.plan, scope: "New scope" } }, f.actors.planner);
  state.activeLeaderTurns.add("tab1"); assert.doesNotThrow(() => approve("approveFixedPlan", "busy-approval"));
  assert.match(f.replies.find((r) => r.requestId === "busy-approval").approvalNotice, /Write to the Leader/);
  state.activeLeaderTurns.delete("tab1");
  f.apply({ type: "plan", plan: { ...f.plan, scope: "Disconnected scope" } }, f.actors.planner);
  sessions.stopLeaderSession("tab1", true); assert.doesNotThrow(() => approve("approveFixedPlan", "disconnected-approval"));
  assert.match(f.replies.find((r) => r.requestId === "disconnected-approval").approvalNotice, /Write to the Leader/);
  assert.equal(f.peers[0].starts.length, 3);
});

test("K5 actual mode and approval handlers clear pending Claude and OpenCode edits before Plan only; Ask allows the first answer", async (t) => {
  const f = await setup(t), modes = new Map(settingsMessages()), answers = new Map(approvalMessages());
  let sequence = 0, writes = 0;
  const setMode = async (mode: string) => {
    const requestId = `mode-${++sequence}`;
    modes.get("setPermissionMode")!(f.ws, { type: "setPermissionMode", requestId, tabId: "tab1", mode });
    for (let n = 0; n < 200 && !f.replies.some((r) => r.requestId === requestId); n++) await tick();
    assert.equal(state.settingsService.permissionMode("tab1"), mode);
  };
  const ask = (tool: string, input: any, signal?: AbortSignal) => askLeaderApproval("tab1", f.actor.instance, tool, input, signal);
  const options = fixtureLeaderOptions(buildLeaderOptions)({ model: "fake", effort: "low" }, f.project, null, undefined, "ask", ask);
  const hook = () => options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: "PreToolUse", permission_mode: "default", tool_name: "Write", tool_input: { file_path: join(f.project, "edit.txt"), content: "hello" } }, "tool", { signal: new AbortController().signal });
  for (const vendor of ["claude", "opencode"]) {
    for (const plan of [true, false]) {
      await setMode("ask");
      const posted: any[] = [];
      const handler = createPermissionHandler(new Set(), () => state.settingsService.permissionMode("tab1"), () => null, ask,
        async (_method, _path, body) => { posted.push(body); if ((body as any).reply === "once") writes++; }, assert.fail, () => false);
      const waiting = vendor === "claude" ? hook().then((result: any) => { if (result.hookSpecificOutput.permissionDecision === "allow") writes++; })
        : handler({ id: "edit", permission: "edit", patterns: [join(f.project, "edit.txt")] });
      const card = [...state.pendingApprovals.values()][0]; assert.ok(card, `${vendor} pending card exists`);
      const before = writes;
      if (plan) {
        await setMode("plan");
        assert.equal(state.pendingApprovals.size, 0, "Plan-only mode change visibly clears the pending edit card");
        await waiting;
        assert.throws(() => answers.get("answerApproval")!(f.ws, { type: "answerApproval", requestId: `answer-${++sequence}`, tabId: "tab1", approvalId: card.approvalId, allow: true }), /no longer available/);
        assert.equal(writes, before, "Allow on an old card never permits a Plan-only write");
      } else {
        answers.get("answerApproval")!(f.ws, { type: "answerApproval", requestId: `answer-${++sequence}`, tabId: "tab1", approvalId: card.approvalId, allow: true });
        await waiting; assert.equal(writes, before + 1, "Ask control permits the first Allow");
      }
    }
  }
});

