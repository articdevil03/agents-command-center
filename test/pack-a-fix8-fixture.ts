import "./pack-b-isolation.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { mkdtempSync, readdirSync, lstatSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { disableFixtureCrewOnly } from "./crew-only-fixture.ts";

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
const { fixedLeaderSpecs } = await import("../server/main/fixed-task-tools.ts");
const { fixedTaskMessages } = await import("../server/main/messages/fixed-tasks.ts");
const { settingsMessages } = await import("../server/main/messages/settings.ts");
const { approvalMessages } = await import("../server/main/messages/approvals.ts");
const { askLeaderApproval } = await import("../server/main/approvals.ts");

export async function setup(t: any, overrides = {}) {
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
  return { ...f, tab, ws, peers, replies, actor, tool, journalRun };
}


export { state, turns, settingsMessages, approvalMessages, askLeaderApproval, fixedTaskMessages };
