import test, { after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { mkdtempSync, mkdirSync, readdirSync, lstatSync, unlinkSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { disableFixtureCrewOnly } from "./crew-only-fixture.ts";

// A blocked task (unreadable file) must not stop the Leader turn: the owner's message still reaches the Leader, which sees the blocked
// notice and the live gate facts. Only the vendor process is faked; admission, the task store and the turn are the real modules.
const root = mkdtempSync(join(tmpdir(), "cc-p5-blocked-"));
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

test("a tab whose task is blocked still gets its Leader turn, carrying the blocked notice and the live gate facts", async () => {
  const folder = join(root, "case"); mkdirSync(folder);
  const tab = fixedTab("blocked", folder, { leader: { cli: "codex", model: "gpt-6-sol", effort: "low" } });
  disableFixtureCrewOnly(folder, [tab.id]);
  const peers: ReturnType<typeof codexPeer>[] = [], replies: any[] = [];
  const ws: any = { readyState: 1, bufferedAmount: 0, send: (raw: string) => replies.push(JSON.parse(raw)) };
  state.setDataRoot(folder); state.setWorkspaces(fixedWorkspaces([fixedProject("p5", folder, [tab])]));
  state.setFixedTasks(createTaskStore(folder, () => state.workspaces.projects[0]));
  state.setSelectedTabId(""); state.tabs.clear(); state.clients.clear(); state.clients.add(ws);
  state.setBlockedSeatKeys(new Set()); state.setUnconfirmedRunIds(new Set());
  state.setLaunchSafety({ blocked: [], uncertain: [], released: [], notices: [] });
  state.setChatStore(new ChatStore(join(folder, "chats"))); state.setRequestsStore(new RequestsStore(folder));
  state.setClientPrefs(readClientPrefs()); state.setAcpClis([]);
  state.setFolderActivity({ beginOwn: () => 0, endOwn() {}, watchFolders() {}, noteSession() {}, pending: () => [] } as any);
  state.setCliRunner(async () => ({ code: 1, stdout: "", stderr: "not a repository" }));
  state.setSettingsService(new SettingsService({ dataRoot: folder, runCli: state.cliRunner }));
  state.settingsService.state.tools.codex.installed = true;
  state.setLeaderSpawn((() => { const peer = codexPeer(); peers.push(peer); return peer.child; }) as any);
  try {
    mkdirSync(join(folder, "tasks"), { recursive: true });
    writeFileSync(join(folder, "tasks", `${tab.id}.json`), "{ not json");
    assert.throws(() => state.fixedTasks.get(tab.id), /blocked/, "the unreadable task file blocks the tab");
    assert.equal((state.fixedTasks.summary(tab.id) as any).blocked, true);
    let reply = "";
    const started = turns.sendLeaderTurn(tab.id, "hello", [], [], undefined, (text) => { reply = text; });
    for (let n = 0; n < 200 && !peers[0]?.starts.length; n++) await tick();
    assert.equal(peers[0]?.starts.length, 1, `the Leader turn started: ${reply} ${JSON.stringify(replies.filter((row) => row.type === "chatError"))}`);
    const sent: string = peers[0].starts[0].params.input[0].text;
    assert.match(sent, /Task blocked/, "the Leader is told the task is blocked");
    assert.match(sent, /crew-only=OFF/, "the live gate facts are present");
    assert.match(sent, /Current message:\nhello/, "the owner's message arrives");
    peers[0].complete(); await started;
  } finally {
    sessions.stopLeaderSession(tab.id, true);
    state.clients.clear(); state.setLeaderSpawn(undefined);
    for (const peer of peers) peer.close();
    await tick(); await tick();
  }
});
