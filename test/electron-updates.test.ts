import test from "node:test";
import assert from "node:assert/strict";
import { fixture, tick } from "./electron-updates-fixture.ts";
import { plain } from "./electron-helpers.ts";

test("real successful startup schedules without focus; dev and unmarked startup never import updater", async () => {
  for (const options of [{ eligible: false }, { marker: false }]) {
    const f = await fixture(options);
    assert.equal(f.imports(), 0);
    assert.equal((await f.ipc("status")).supported, false);
  }
  const f = await fixture();
  assert.equal(f.imports(), 1);
  assert.equal(f.checks(), 0);
  assert.ok([...f.h.timers.values()].some((item) => item.ms === 30_000));
  assert.ok([...f.h.intervals.values()].some((item) => item.ms === 21_600_000));
  const before = [...f.h.order];
  await f.ipc("check-now");
  assert.deepEqual(f.h.order, before);
  assert.equal((await f.ipc("status")).status, "ready");
  assert.equal(f.h.trays[0].balloons.length, 1);
  await f.ipc("check-now");
  assert.equal(f.h.trays[0].balloons.length, 1);
  f.h.win.close();
  assert.equal(f.installs.length, 0);
  await f.ipc("later");
  assert.equal((await f.ipc("status")).readyVersion, "1.2.0");
  assert.equal((await f.ipc("status")).dismissed, true);
});

test("real update IPC rejects foreign senders, subframes, origins, actions and non-booleans", async () => {
  const f = await fixture();
  assert.equal(await f.ipc("check-now", undefined, { ...f.event, sender: {} }), undefined);
  assert.equal(await f.ipc("check-now", undefined, { ...f.event, senderFrame: { url: f.event.senderFrame.url } }), undefined);
  f.event.senderFrame.url = "https://evil.example/";
  assert.equal(await f.ipc("check-now"), undefined);
  f.event.senderFrame.url = "http://127.0.0.1:51234/";
  assert.equal((await f.ipc("set-feed", "https://evil.example")).ok, false);
  assert.equal((await f.ipc("set-automatic", "false")).ok, false);
  assert.equal(f.checks(), 0);
  const redirect = (url) => { let result; f.h.permissionHandlers.updates({ url }, (value) => { result = value.cancel; }); return result; };
  assert.equal(redirect("http://github.com/articdevil03/agents-command-center/releases/latest"), true);
  assert.equal(redirect("https://evil.example/redirect"), true);
  assert.equal(redirect("https://release-assets.githubusercontent.com/asset"), false);
});

test("automatic off cancels automatic download, removes schedules, and manual checking still works", async () => {
  let resolveDownload;
  const f = await fixture({ download: () => new Promise((resolve) => { resolveDownload = resolve; }) });
  [...f.h.timers.values()].find((item) => item.ms === 30_000).fn();
  await tick();
  await f.ipc("check-now");
  assert.equal(f.checks(), 1, "one active operation");
  await f.ipc("set-automatic", false);
  assert.equal(f.canceled(), 1);
  assert.equal([...f.h.intervals.values()].some((item) => item.ms === 21_600_000), false);
  assert.equal(JSON.parse(f.h.files.get("test-data/automatic-updates.json")).automatic, false);
  resolveDownload(["update.exe"]); await tick();
  assert.equal((await f.ipc("status")).readyVersion, null);
  const check = f.ipc("check-now"); await tick(); resolveDownload(["update.exe"]); await check;
  assert.equal(f.checks(), 2);
  f.h.app.quit(); await tick();
  assert.equal(f.h.sent.some((item) => item?.type === "cc-update-drain"), false, "off prevents Quit installation");
});

test("busy authoritative reply refuses Update now and leaves the real window usable", async () => {
  const f = await fixture(); await f.ipc("check-now");
  const pending = f.ipc("update-now"); await tick();
  const request = f.h.sent.find((item) => item?.type === "cc-update-drain");
  f.h.proc.emit("message", { type: "cc-update-drain-result", id: request.id, accepted: false });
  assert.deepEqual(plain(await pending), { ok: false, message: "Your work is still running. The update will wait." });
  assert.equal(f.installs.length, 0);
  assert.equal(f.h.win.isDestroyed(), false);
  assert.equal(f.h.messageBoxes.length, 0);
});

test("Update now arms real before-quit before library deferred quit, restarts once, and suppresses second launch", async () => {
  const f = await fixture(); await f.ipc("check-now");
  const pending = f.ipc("update-now"); await tick();
  f.accept(); await pending; await tick();
  assert.deepEqual(f.installs, [true]);
  assert.equal(f.asks(), 0);
  assert.deepEqual(f.h.quitEvents, ["allowed"]);
  f.h.app.emit("second-instance");
  assert.deepEqual(f.h.relaunches, []);
});

test("ordinary idle Quit installs closed; busy Quit Close anyway skips update", async () => {
  const idle = await fixture(); await idle.ipc("check-now");
  idle.h.app.quit(); await tick(); idle.accept(); await tick();
  assert.deepEqual(idle.installs, [false]);
  const busy = await fixture(); await busy.ipc("check-now");
  busy.h.app.quit(); await tick();
  const request = busy.h.sent.find((item) => item?.type === "cc-update-drain");
  busy.h.proc.emit("message", { type: "cc-update-drain-result", id: request.id, accepted: false }); await tick();
  busy.answer("hold"); busy.answer("close"); await tick();
  assert.equal(busy.installs.length, 0);
  assert.equal(busy.h.sent.includes("shutdown"), true);
});

for (const outcome of ["failed", "signal", "timeout", "unaccepted"]) test(`update requires accepted clean drain: ${outcome}`, async () => {
  const f = await fixture(); await f.ipc("check-now");
  const pending = f.ipc("update-now"); await tick();
  if (outcome === "timeout") [...f.h.timers.values()].find((item) => item.ms === 125_000).fn();
  else if (outcome === "unaccepted") f.h.proc.emit("exit", 0, null);
  // Signal case: a zero code with a signal must still never count as clean, so the signal guard is exercised on its own.
  else f.accept(outcome === "failed" ? 1 : outcome === "signal" ? 0 : null, outcome === "signal" ? "SIGTERM" : null);
  assert.equal((await pending).ok, false);
  assert.equal(f.installs.length, 0);
  assert.equal(f.h.spawns.some((args) => args[0].endsWith("taskkill.exe")), false);
});

for (const reason of ["installer", "session"]) test(`${reason} closure never installs or relaunches`, async () => {
  const f = await fixture(); await f.ipc("check-now");
  if (reason === "installer") f.h.hooks.get(0x8434)(); else f.h.win.emit("session-end");
  f.h.app.emit("second-instance"); await tick();
  f.answer("close"); await tick(); f.h.proc.emit("exit", 0); await tick();
  assert.equal(f.installs.length, 0);
  assert.equal(f.h.relaunches.length, 0);
});

test("offline and corrupt downloads never become ready; cached bytes are checked again before shutdown", async () => {
  const offline = await fixture({ error: { code: "ENOTFOUND", message: "private path and signed url" } });
  await offline.ipc("check-now");
  assert.equal((await offline.ipc("status")).status, "offline");
  assert.equal(offline.h.messageBoxes.length, 0);
  const corrupt = await fixture(); corrupt.h.files.set("update.exe", "evil installer!");
  await corrupt.ipc("check-now");
  assert.equal((await corrupt.ipc("status")).readyVersion, null);
  const cached = await fixture(); await cached.ipc("check-now"); cached.h.files.set("update.exe", "evil installer!");
  // The drain is checked before awaiting: without the checksum the request waits for a drain reply and would hang instead of failing.
  const refused = cached.ipc("update-now"); await tick();
  assert.equal(cached.h.sent.some((item) => item?.type === "cc-update-drain"), false);
  assert.equal((await refused).ok, false);
  assert.equal(cached.installs.length, 0);
});

test("turning automatic off during ordinary Quit drain still prevents installation", async () => {
  const f = await fixture(); await f.ipc("check-now");
  f.h.app.quit(); await tick();
  await f.ipc("set-automatic", false);
  f.accept(); await tick();
  assert.equal(f.installs.length, 0);
});

test("an automatic check canceled before it returns consumes its rejected download promise", async () => {
  const f = await fixture({ pendingCheck: true, download: () => Promise.reject({ code: "ERR_CANCELLED" }) });
  [...f.h.timers.values()].find((item) => item.ms === 30_000).fn(); await tick();
  await f.ipc("set-automatic", false); f.resolveCheck(); await tick();
  assert.equal((await f.ipc("status")).readyVersion, null);
  assert.equal((await f.ipc("status")).status, "idle");
});

test("a renderer crash stops scheduled activity and forbids later installation in that session", async () => {
  const f = await fixture(); await f.ipc("check-now");
  f.h.win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  assert.equal([...f.h.intervals.values()].some((item) => item.ms === 21_600_000), false);
  assert.equal((await f.ipc("update-now")).ok, false);
  assert.equal(f.installs.length, 0);
});

test("a notice already recorded for this version is not repeated after another startup", async () => {
  const f = await fixture({ noticed: true }); await f.ipc("check-now");
  assert.equal((await f.ipc("status")).readyVersion, "1.2.0");
  assert.equal(f.h.trays[0].balloons.length, 0);
});

test("an ordinary forced stop can never masquerade as the updater's clean exit", async () => {
  const f = await fixture(); await f.ipc("check-now");
  const pending = f.ipc("update-now"); await tick();
  const request = f.h.sent.find((item) => item?.type === "cc-update-drain");
  f.h.proc.emit("message", { type: "cc-update-drain-result", id: request.id, accepted: true });
  const ordinary = f.h.stopServer();
  [...f.h.timers.values()].filter((item) => item.ms === 125_000).at(-1).fn();
  assert.equal(f.h.spawns.some((args) => args[0].endsWith("taskkill.exe")), true);
  f.h.proc.exitCode = 0; f.h.proc.emit("exit", 0, null);
  assert.equal(await ordinary, true, "ordinary Quit keeps its existing exit confirmation");
  assert.equal((await pending).ok, false, "the update path rejects that same forced exit");
  assert.equal(f.installs.length, 0);
});

test("real startup preserves unreadable preferences, disables schedules, and retains manual Check now", async () => {
  const f = await fixture({ preference: "unreadable" });
  assert.equal((await f.ipc("status")).automatic, false);
  assert.equal([...f.h.timers.values()].some((item) => item.ms === 30_000), false);
  await f.ipc("check-now");
  assert.equal((await f.ipc("status")).status, "ready");
  assert.equal((await f.ipc("set-automatic", true)).ok, false);
  assert.equal(f.h.files.get("test-data/automatic-updates.json"), "unreadable");
});
