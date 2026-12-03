import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CancellationToken } from "builder-util-runtime";
import { fixture, tick } from "./electron-updates-fixture.ts";

const neutralRefusal = "The update cannot start right now. Try again shortly.";
const assertNoDrainOrInstall = (f: any) => {
  assert.equal(f.h.sent.some((row) => row?.type === "cc-update-drain"), false, "no unauthorized drain");
  assert.deepEqual(f.installs, [], "no unauthorized installer");
};
test("pending check, download and hash refuse IPC update with neutral wording", async () => {
  for (const stage of ["check", "download", "hash"]) {
    let release: any;
    const f = await fixture({ pendingCheck: stage === "check",
      download: stage === "download" ? () => new Promise((done) => { release = () => done(["update.exe"]); }) : undefined,
      stream: stage === "hash" ? async function* (_file, files) { await new Promise((done) => { release = done; }); yield Buffer.from(files.get("update.exe")); } : undefined });
    const checking = f.ipc("check-now"); await tick();
    assert.deepEqual(JSON.parse(JSON.stringify(await f.ipc("update-now"))), { ok: false, message: neutralRefusal }, stage);
    assertNoDrainOrInstall(f);
    if (stage === "check") f.resolveCheck(); else { assert.equal(typeof release, "function"); release(); }
    await checking; assertNoDrainOrInstall(f);
  }
});

test("ordinary Quit hash reentry is neutral and revoked permission cannot drain", async () => {
  let held = false, release: any;
  const f = await fixture({ stream: async function* (_file, files) { if (held) await new Promise((done) => { release = done; }); yield Buffer.from(files.get("update.exe")); } });
  await f.ipc("check-now"); held = true; f.h.app.quit(); await tick();
  assert.equal((await f.ipc("status")).status, "ready");
  assert.deepEqual(JSON.parse(JSON.stringify(await f.ipc("update-now"))), { ok: false, message: neutralRefusal });
  assertNoDrainOrInstall(f);
  await f.ipc("set-automatic", false); release(); await tick(); assertNoDrainOrInstall(f);
});

test("permission revoked during lifecycle hash returns neutral refusal before drain", async () => {
  let held = false, release: any, permitted = true;
  const f = await fixture({ stream: async function* (_file, files) { if (held) await new Promise((done) => { release = done; }); yield Buffer.from(files.get("update.exe")); } });
  await f.ipc("check-now"); held = true;
  const pending = f.h.getUpdates().installOnQuit(() => permitted);
  await tick(); assert.equal(typeof release, "function"); permitted = false; release(); await tick(); assertNoDrainOrInstall(f);
  assert.deepEqual(JSON.parse(JSON.stringify(await pending)), { ok: false, message: neutralRefusal }); assertNoDrainOrInstall(f);
});

test("ready cache survives scheduled checks and valid failed rechecks; same version preserves Later", async () => {
  const options: any = {}, f = await fixture(options); await f.ipc("check-now"); await f.ipc("later");
  const before = f.checks();
  [...f.h.intervals.values()].find((item) => item.ms === 21_600_000).fn(); await tick();
  assert.equal(f.checks(), before, "scheduled check preserves existing ready cache");
  await f.ipc("check-now");
  assert.equal((await f.ipc("status")).dismissed, true, "same-version manual check preserves Later");
  options.error = { code: "ENOTFOUND" }; await f.ipc("check-now");
  assert.equal((await f.ipc("status")).readyVersion, "1.2.0");
  assert.equal((await f.ipc("status")).status, "ready");
  f.h.app.quit(); await tick(); f.accept(); await tick(); assert.deepEqual(f.installs, [false], "cached valid update remains Quit eligible");
  const corrupt = await fixture(options); options.error = null; await corrupt.ipc("check-now");
  corrupt.h.files.set("update.exe", "evil installer!"); options.error = { code: "ENOTFOUND" }; await corrupt.ipc("check-now");
  assert.equal((await corrupt.ipc("status")).readyVersion, null, "invalid cached bytes are discarded");
});

test("real CancellationToken rejection and a canceled check epoch stay quiet after off", async () => {
  const token = new CancellationToken(); let rejection: any;
  const f = await fixture({ token, download: () => token.createPromise((resolve, reject, onCancel) => { rejection = reject; onCancel(() => {}); }) });
  [...f.h.timers.values()].find((item) => item.ms === 30_000).fn(); await tick();
  await f.ipc("set-automatic", false); await tick();
  assert.equal(token.cancelled, true);
  assert.equal((await f.ipc("status")).status, "idle", "cancellation rejection never publishes failure");
  assert.equal((await f.ipc("status")).readyVersion, null);
  assert.equal(JSON.parse(f.h.files.get("test-data/automatic-updates.json")).automatic, false);
  assert.equal(f.h.files.get("test-data/updates.log") ?? "", "");
  rejection?.(new Error("already canceled"));
});

test("post-drain corruption or emitted installer rejection rolls back lifecycle and leaves Quit usable", async () => {
  for (const reason of ["checksum", "installer-error", "handoff-rejected"]) {
    const f = await fixture({ installError: reason === "installer-error" ? { code: "ERR_INSTALLER" } : null }); await f.ipc("check-now");
    const pending = f.ipc("update-now"); await tick();
    if (reason === "checksum") f.h.files.set("update.exe", "evil installer!");
    if (reason === "handoff-rejected") f.h.getLifecycle().updateHandoff = () => false;
    f.accept(); const result = await pending; await tick();
    assert.equal(result.ok, false, reason); assert.equal(f.installs.length, 0);
    assert.ok(f.h.loaded.at(-1).startsWith("data:"), "stopped server gets a recovery screen");
    assert.equal(f.h.toPage.findLast(([channel]) => channel === "cc:update-status")[1].readyVersion, null);
    f.h.trays[0].menu.find((item) => item.label === "Quit").click(); await tick(); assert.ok(f.h.quitEvents.includes("allowed"), "tray Quit functional after failure");
  }
});

test("accepted update drain uses delayed progress feedback", async () => {
  const f = await fixture(); await f.ipc("check-now");
  const pending = f.ipc("update-now"); await tick();
  const delayed = [...f.h.timers.values()].find((item) => item.ms === 1500);
  assert.ok(delayed, "existing delayed closing notice timer FOUND"); delayed.fn(); await tick();
  assert.equal(f.h.notices.length, 1); f.accept(); await pending;
});

test("second launch during ordinary Quit drain requests one installer restart", async () => {
  const f = await fixture(); await f.ipc("check-now"); f.h.app.quit(); await tick();
  f.h.app.emit("second-instance"); f.h.app.emit("second-instance"); f.accept(); await tick();
  assert.deepEqual(f.installs, [true]); assert.deepEqual(f.h.relaunches, []);
  f.h.app.emit("second-instance"); assert.deepEqual(f.h.relaunches, [], "handoff suppresses duplicate relaunch");
});

test("stopped updates publish no ready control and an honest reopen result", async () => {
  const f = await fixture(); await f.ipc("check-now"); f.h.win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  const state = await f.ipc("status"); assert.equal(state.status, "stopped"); assert.equal(state.readyVersion, null);
  assert.match((await f.ipc("update-now")).message, /open Command Center again/);
  assert.equal(f.h.toPage.findLast(([channel]) => channel === "cc:update-status")[1].status, "stopped");
  f.h.app.quit(); await tick(); assert.equal(f.h.sent.some((row) => row?.type === "cc-update-drain"), false);
});

test("streaming verification excludes reentry and rechecks stop and permission after each await", async () => {
  for (const stage of ["download", "before-drain", "after-drain"]) {
    let paused = false, release: any;
    const f = await fixture({ stream: async function* (_file, files) { if (paused) await new Promise((done) => { release = done; }); yield Buffer.from(files.get("update.exe")); } });
    if (stage === "download") {
      paused = true; const check = f.ipc("check-now"); await tick();
      assert.equal((await f.ipc("status")).readyVersion, null);
      f.h.win.webContents.emit("render-process-gone", {}, { reason: "crashed" }); release(); await check;
      assert.equal((await f.ipc("status")).status, "stopped"); continue;
    }
    await f.ipc("check-now"); paused = stage === "before-drain";
    const install = f.ipc("update-now"); await tick();
    const duplicate = await f.ipc("update-now"); assert.equal(duplicate.ok, false, "install exclusion acquired before first hash await");
    if (stage === "before-drain") assert.equal(f.h.sent.some((row) => row?.type === "cc-update-drain"), false, "incomplete verification cannot drain");
    else { paused = true; f.accept(); await tick(); }
    f.h.win.webContents.emit("render-process-gone", {}, { reason: "crashed" }); release(); await tick();
    if (stage === "before-drain") assert.equal(f.h.sent.some((row) => row?.type === "cc-update-drain"), false, "stopped hash cannot start drain");
    await install;
    assert.equal(f.installs.length, 0, "stopped after hash cannot install");
  }
});

test("off then on cannot revive an older automatic operation epoch", async () => {
  let resolve: any;
  const f = await fixture({ download: () => new Promise((done) => { resolve = done; }) });
  [...f.h.timers.values()].find((item) => item.ms === 30_000).fn(); await tick();
  await f.ipc("set-automatic", false); await f.ipc("set-automatic", true);
  resolve(["update.exe"]); await tick();
  assert.equal((await f.ipc("status")).readyVersion, null, "stale epoch never publishes readiness");
});

test("handoff refuses session, installer, pending stop and held stop; reentry starts only one drain", async () => {
  for (const reason of ["session", "installer", "pending", "held"]) {
    const f = await fixture();
    if (reason === "session") f.h.win.emit("session-end");
    else if (reason === "installer") f.h.hooks.get(0x8434)();
    else f.h.app.quit();
    if (reason === "pending" || reason === "held") { if (reason === "held") f.h.setMessageChoice(1); f.answer("close"); await tick(); }
    if (reason === "held") {
      for (let n = 0; n < 2; n++) {
        const backstop = [...f.h.timers.values()].find((item) => item.ms === 125_000);
        assert.ok(backstop, "held-stop backstop FOUND"); backstop.fn(); f.h.killer.emit("close", 1);
        const confirmation = [...f.h.timers.values()].find((item) => item.ms === 2000);
        assert.ok(confirmation, "held-stop confirmation FOUND"); confirmation.fn(); await tick();
      }
      assert.equal(f.h.messageBoxes.length, 1, "held-stop warning reached after both unconfirmed stops");
    }
    assert.equal(f.h.getLifecycle().updateHandoff(), false, reason + " forbids handoff");
  }
  const f = await fixture(); await f.ipc("check-now"); f.h.app.quit(); f.h.app.quit(); await tick();
  assert.equal(f.h.sent.filter((row) => row?.type === "cc-update-drain").length, 1, "Quit update attempt excludes reentry");
  assert.equal(f.asks(), 0, "reentrant Quit cannot ask the page during update drain");
  f.accept(); await tick(); assert.deepEqual(f.installs, [false]);
});

test("ordinary Quit permission is checked before and after streamed hashes and session stop cancels checks", async () => {
  let held = false, release: any;
  const f = await fixture({ stream: async function* (_file, files) { if (held) await new Promise((done) => { release = done; }); yield Buffer.from(files.get("update.exe")); } });
  await f.ipc("check-now"); held = true; f.h.app.quit(); await tick();
  await f.ipc("set-automatic", false); release(); await tick();
  assert.equal(f.h.sent.some((row) => row?.type === "cc-update-drain"), false, "revoked permission before drain");
  const session = await fixture(); await session.ipc("check-now"); session.h.win.emit("session-end");
  assert.equal(session.h.getUpdates().status().status, "stopped", "session calls updater stop");
  assert.equal(session.h.getUpdates().canInstallOnQuit(), false);
});

test("revocation after drain prevents any further hash and a queued check cannot outlive stop", async () => {
  let reads = 0;
  const f = await fixture({ stream: async function* (_file, files) { reads++; yield Buffer.from(files.get("update.exe")); } });
  await f.ipc("check-now"); f.h.app.quit(); await tick(); assert.equal(reads, 2);
  await f.ipc("set-automatic", false); f.accept(); await tick();
  assert.equal(reads, 2, "revoked post-drain permission prevents revalidation"); assert.equal(f.installs.length, 0);
  const stopped = await fixture();
  const checking = stopped.ipc("check-now"); stopped.h.win.webContents.emit("render-process-gone", {}, { reason: "crashed" }); await checking;
  assert.equal(stopped.h.getUpdates().status().status, "stopped"); assert.equal(stopped.checks(), 0, "queued work stops before network request");
});

test("a late emitted installer error rolls back tray Quit even after the void API returned", async () => {
  const f = await fixture(); await f.ipc("check-now");
  // Match the real void API without scheduling its successful app.quit branch.
  f.updater.quitAndInstall = () => {};
  const pending = f.ipc("update-now"); await tick(); f.accept(); assert.equal((await pending).ok, true);
  f.updater.emit("error", { code: "ERR_INSTALLER" }); await tick();
  assert.equal(f.h.getUpdates().status().status, "stopped"); assert.ok(f.h.loaded.at(-1).startsWith("data:"));
  f.h.trays[0].menu.find((item) => item.label === "Quit").click(); await tick();
  assert.ok(f.h.quitEvents.includes("allowed"), "late installer rejection leaves tray Quit functional");
});

test("real BaseUpdater void handoff reports emitted rejection and restores tray Quit", async () => {
  const { BaseUpdater } = createRequire(import.meta.url)("electron-updater/out/BaseUpdater.js");
  const f = await fixture(); await f.ipc("check-now");
  f.updater._logger = { info() {} };
  f.updater.install = () => { f.updater.emit("error", new Error("No update filepath provided")); return false; };
  f.updater.quitAndInstall = BaseUpdater.prototype.quitAndInstall;
  const pending = f.ipc("update-now"); await tick(); f.accept();
  assert.equal((await pending).ok, false, "real void-returning API rejection is detected through error event");
  assert.equal(f.updater.quitAndInstallCalled, false, "real library resets rejected handoff");
  f.h.trays[0].menu.find((item) => item.label === "Quit").click(); await tick();
  assert.ok(f.h.quitEvents.includes("allowed"));
});

test("a completed handoff excludes another install, check, or Quit install until exit", async () => {
  const f = await fixture(); await f.ipc("check-now"); let handoffs = 0;
  f.updater.quitAndInstall = () => { handoffs++; };
  const installing = f.ipc("update-now"); await tick(); f.accept(); assert.equal((await installing).ok, true);
  assert.equal((await f.ipc("update-now")).ok, false, "completed handoff still excludes reentry");
  assert.equal(handoffs, 1); assert.equal(f.h.getUpdates().status().status, "ready", "reentry cannot trigger recovery during accepted handoff");
  assert.equal(f.h.getUpdates().canInstallOnQuit(), false, "completed handoff not Quit eligible");
  const checks = f.checks(); await f.ipc("check-now"); assert.equal(f.checks(), checks, "completed handoff cannot start another check");
});

test("a genuinely newer ready version resets Later and produces its own notice", async () => {
  const f = await fixture(); await f.ipc("check-now"); await f.ipc("later");
  f.info.version = "1.3.0"; await f.ipc("check-now");
  const state = await f.ipc("status"); assert.equal(state.readyVersion, "1.3.0"); assert.equal(state.dismissed, false, "new version resets dismissal");
  assert.equal(f.h.trays[0].balloons.length, 2, "one notice per distinct version");
});

// A second launch during the update attempt queues one restart; these cases pin where that queued restart must and must not survive.
async function busyRefusalWithQueuedLaunch(options: any = {}) {
  const f = await fixture(options); await f.ipc("check-now"); f.h.app.quit(); await tick();
  f.h.app.emit("second-instance");
  const request = f.h.sent.findLast((row) => row?.type === "cc-update-drain");
  f.h.proc.emit("message", { type: "cc-update-drain-result", id: request.id, accepted: false }); await tick();
  assert.equal(f.asks(), 1, "busy refusal falls back to the Close anyway question");
  return f;
}
const exitServer = (f: any) => { f.h.proc.exitCode = 0; f.h.proc.emit("exit", 0); };

test("Keep open after a busy refusal drops the queued restart: a later idle Quit installs without one", async () => {
  const f = await busyRefusalWithQueuedLaunch(); f.answer("keep"); await tick();
  f.h.app.quit(); await tick(); f.accept(); await tick();
  assert.deepEqual(f.installs, [false], "stale queued restart is not passed to the installer");
  assert.deepEqual(f.h.relaunches, [], "no ordinary relaunch from the stale intent");
});

test("Keep open after a busy refusal drops the queued restart: a later ordinary Quit with automatic updates off does not relaunch", async () => {
  const f = await busyRefusalWithQueuedLaunch(); f.answer("keep"); await tick();
  await f.ipc("set-automatic", false); f.h.app.quit(); await tick(); f.answer("close"); await tick(); exitServer(f); await tick();
  assert.deepEqual(f.installs, [], "no installer with automatic updates off");
  assert.ok(f.h.quitEvents.includes("allowed"), "the ordinary Quit completed");
  assert.deepEqual(f.h.relaunches, [], "no relaunch from the stale intent");
});

test("Close anyway after a busy refusal keeps the queued restart for that same exit (control)", async () => {
  const f = await busyRefusalWithQueuedLaunch(); f.answer("close"); await tick(); exitServer(f); await tick();
  assert.equal(f.h.relaunches.length, 1, "the requested restart happens once on this exit");
});

test("a queued launch survives an immediate installer rejection: the fallback Quit relaunches once", async () => {
  const f = await fixture({ installError: { code: "ERR_INSTALLER" } }); await f.ipc("check-now"); f.h.app.quit(); await tick();
  f.h.app.emit("second-instance"); f.accept(); await tick();
  assert.equal(f.installs.length, 0, "installer rejected");
  assert.ok(f.h.loaded.at(-1).startsWith("data:"), "recovery screen shown");
  assert.equal(f.h.relaunches.length, 1, "fallback Quit performs exactly one ordinary relaunch");
});

test("a queued launch survives a late installer rejection: the tray Quit relaunches once", async () => {
  const f = await fixture(); await f.ipc("check-now");
  f.updater.quitAndInstall = () => {};
  f.h.app.quit(); await tick(); f.h.app.emit("second-instance"); f.accept(); await tick();
  assert.deepEqual(f.h.relaunches, [], "handoff itself does not relaunch");
  f.updater.emit("error", { code: "ERR_INSTALLER" }); await tick();
  assert.ok(f.h.loaded.at(-1).startsWith("data:"), "recovery screen shown");
  f.h.trays[0].menu.find((item) => item.label === "Quit").click(); await tick();
  assert.equal(f.h.relaunches.length, 1, "tray Quit performs exactly one ordinary relaunch");
});
