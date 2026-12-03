import test from "node:test";
import assert from "node:assert/strict";
import { scratchDir } from "./temp-root.ts";
import { loadServer, loadFixed, connect, tick } from "./round2-helpers.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setAppKey } from "../server/security.ts";
import { EventEmitter } from "node:events";

const request = { type: "cc-update-drain", id: "a".repeat(32) };
async function fixture() {
  const testRoot = scratchDir();
  return loadServer({ testRoot, skipHealth: true });
}

test("real server owned IPC refuses busy work without closing admission", async () => {
  const server = await fixture();
  const ws = connect(server);
  ws.message({ type: "chat", tabId: "alpha-dev", text: "start work" });
  server.processHandlers.message(request);
  assert.equal(server.updateReplies.at(-1).accepted, false);
  assert.equal(server.updatesClosing(), false);
  assert.equal(server.exitCodes.length, 0);
  await tick();
});

test("real IPC atomically closes admission and clean shutdown rejects late messages from both windows", async () => {
  const server = await fixture();
  const first = connect(server), second = connect(server);
  first.terminate = () => first.emit("close"); second.terminate = () => second.emit("close");
  assert.equal(server.updateWorkPending(), false);
  server.processHandlers.message(request);
  assert.equal(server.updatesClosing(), true, "closed synchronously before the next message");
  assert.equal(server.updateReplies.at(-1).accepted, true);
  first.message({ type: "chat", tabId: "alpha-dev", text: "too late" });
  second.message({ type: "chat", tabId: "alpha-dev", text: "also too late" });
  first.message({ type: "approval", approvalId: "late", allow: true });
  await tick(); await tick();
  assert.equal(server.chats.length, 0);
  assert.deepEqual(server.exitCodes, [0]);
});

for (const kind of ["git", "background", "retired", "uncertain", "settings", "save", "steer", "unknown"]) test(`authoritative server defers for ${kind}`, async () => {
  const server = await fixture();
  if (kind === "git") server.fixedGitOperations.register("held", "alpha-dev", {});
  if (kind === "background") server.leaderJobs.set("alpha-dev", [{ id: "job", description: "running", startedAt: 1 }]);
  if (kind === "retired") server.retiredLeaders.set("alpha-dev", new Set([{ process: () => ({ running: true }) }]));
  if (kind === "uncertain") server.safety().uncertain.push({ seatId: "alpha-dev.coder", pid: 123 });
  if (kind === "settings") server.settingsService.state.uploads.fixture = { status: "running" };
  if (kind === "save") server.savingTabs.set("alpha-dev", 1);
  if (kind === "steer") server.lateSteers.set("alpha-dev", [{ text: "waiting" }]);
  if (kind === "unknown") server.leaders.set("alpha-dev", { process() { throw new Error("Unknown"); }, stop() {}, isDead: () => false });
  server.processHandlers.message(request);
  assert.equal(server.updateReplies.at(-1).accepted, false, `${kind} must be refused`);
  assert.equal(server.updatesClosing(), false);
  assert.equal(server.exitCodes.length, 0);
  // Release only the synthetic hold created by this test.
  server.leaders.clear(); server.retiredLeaders.clear(); server.savingTabs.clear(); server.lateSteers.clear(); server.leaderJobs.clear();
});

test("malformed IPC cannot start update shutdown", async () => {
  const server = await fixture();
  for (const value of [null, "cc-update-drain", { type: "cc-update-drain", id: "wrong" }, { type: "other", id: request.id }]) server.processHandlers.message(value);
  assert.equal(server.updateReplies.length, 0);
  assert.equal(server.updatesClosing(), false);
});

test("in-flight real HTTP ingress blocks shutdown even before its response finishes", async () => {
  const server = await fixture();
  const res = Object.assign(new EventEmitter(), { setHeader() {}, writeHead() {}, end() {} });
  await server.server.request({ headers: { host: "not-the-app" }, method: "GET", url: "/" }, res);
  server.processHandlers.message(request);
  assert.equal(server.updateReplies.at(-1).accepted, false);
  assert.equal(server.updatesClosing(), false);
  res.emit("finish");
  assert.equal(server.updateWorkPending(), false);
});

test("update shutdown waits for real leader stop callbacks to confirm process end", async () => {
  const server = await fixture();
  let running = true;
  server.leaders.set("alpha-dev", { process: () => ({ running, killFailed: false }), isDead: () => false, stop() {} });
  server.processHandlers.message(request);
  assert.equal(server.updateReplies.at(-1).accepted, true);
  await tick();
  assert.deepEqual(server.exitCodes, [], "root has not confirmed exit");
  running = false;
  await tick(80);
  assert.deepEqual(server.exitCodes, [0]);
});

test("acceptance is flushed before shutdown and a failed acknowledgment cannot yield a clean exit", async () => {
  const server = await loadServer({ testRoot: scratchDir(), skipHealth: true, holdUpdateAck: true });
  server.processHandlers.message(request);
  assert.equal(server.updatesClosing(), true);
  await tick();
  assert.deepEqual(server.exitCodes, [], "no exit before the IPC callback");
  server.flushUpdateAck(new Error("IPC failed"));
  await tick();
  assert.deepEqual(server.exitCodes, [1], "failed acknowledgment never authorizes install");
});

test("removing an idle tab cannot hide its still-exiting retired leader from the update guard", async () => {
  const server = await fixture(), ws = connect(server);
  server.leaders.set("alpha-dev", { process: () => ({ running: true, killFailed: false }), isDead: () => false, stop() {} });
  ws.message({ type: "removeTab", tabId: "alpha-dev" });
  await tick();
  assert.equal(server.tabs.has("alpha-dev"), false, "the real removal path must run");
  assert.equal(server.retiredLeaders.has("alpha-dev"), true, "the retired process still exists");
  server.processHandlers.message(request);
  assert.equal(server.updateReplies.at(-1).accepted, false);
  assert.equal(server.updatesClosing(), false);
  server.retiredLeaders.clear();
});

test("an acknowledgment that never flushes fails the server drain within its budget", async () => {
  const server = await loadServer({ testRoot: scratchDir(), skipHealth: true, holdUpdateAck: true });
  server.processHandlers.message(request);
  await tick(5_100);
  assert.deepEqual(server.exitCodes, [1]);
});

test("a real fixed reservation blocks installation before any worker starts", async () => {
  const server = await loadFixed({ testRoot: scratchDir(), skipHealth: true }), ws = connect(server);
  ws.message({ type: "chat", tabId: "alpha-dev", text: "create leader" });
  await tick();
  assert.equal(server.activeLeaderTurns.size, 0);
  server.leaders.get("alpha-dev").process = () => ({ running: true, killFailed: false });
  assert.equal(server.updateWorkPending(), false);
  const reserved = server.reserveFixedExecution(server.currentActor("alpha-dev"), "planning");
  assert.equal(reserved.execution.status, "reserved");
  assert.equal(server.launched.length, 0);
  server.processHandlers.message(request);
  assert.equal(server.updateReplies.at(-1).accepted, false);
  assert.equal(server.updatesClosing(), false);
});

test("valid HTTP and upgrade work before acceptance, then 503 and destroyed without dispatch", async () => {
  const server = await fixture();
  mkdirSync(join(server.testRoot, "public"), { recursive: true }); writeFileSync(join(server.testRoot, "public/index.html"), "positive HTTP control");
  const key = "synthetic-update-key"; setAppKey(key);
  const req = { headers: { host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317" }, method: "GET", url: "/" };
  const response = () => Object.assign(new EventEmitter(), { code: 0, body: "", setHeader() {}, writeHead(code) { this.code = code; }, end(body) { this.body = body; this.emit("finish"); } });
  const before = response(); await server.server.request(req, before);
  assert.equal(before.code, 200, "valid HTTP positive control");
  let upgrades = 0;
  server.wss.handleUpgrade = () => { upgrades++; };
  const socket = () => ({ destroyed: false, writes: [], write(value) { this.writes.push(value); }, destroy() { this.destroyed = true; } });
  const upgrade = { ...req, url: "/?key=" + key };
  const first = socket(); server.server.emit("upgrade", upgrade, first, Buffer.alloc(0));
  assert.equal(upgrades, 1, "valid upgrade dispatched before acceptance"); assert.equal(first.destroyed, false);
  server.processHandlers.message(request);
  assert.equal(server.updateReplies.at(-1).accepted, true, "real IPC accepted");
  const late = response(); await server.server.request(req, late);
  assert.equal(late.code, 503, "late valid HTTP refused"); assert.equal(late.body, "Application is closing.");
  const second = socket(); server.server.emit("upgrade", upgrade, second, Buffer.alloc(0));
  assert.equal(second.destroyed, true, "late valid upgrade destroyed"); assert.equal(upgrades, 1, "no upgrade dispatch after acceptance");
  await tick();
});
