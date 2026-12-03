import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { readyShell, shellHarness, within, source } from "./electron-helpers.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const quitMenu = (h) => h.trays[0].menu.find((item) => item.label === "Quit").click();

test("cctray hide preserves the live window, page, work and server", async () => {
  const { h, asks } = await readyShell({ lifecycle: true });
  const loads = [...h.loaded], spawns = h.spawns.length;
  h.win.webContents.unsentText = "unfinished draft";
  for (const close of [() => h.win.close(), () => h.ipcHandlers.get("cc:window-close")({ sender: h.win.webContents })]) {
    h.win.show(); close();
    assert.equal(h.win.isVisible(), false, "actual close listener must hide");
    assert.equal(h.win.isDestroyed(), false);
    assert.equal(asks(), 0); assert.deepEqual(h.sent, []);
    assert.equal(h.notices.length, 0);
    assert.ok(h.files.has("test-data/window-bounds.json"));
  }
  assert.equal(h.win.webContents.unsentText, "unfinished draft");
  assert.deepEqual(h.loaded, loads); assert.equal(h.spawns.length, spawns);
});

test("cctray every reopen reveals the same focused main window", async () => {
  const { h } = await readyShell({ lifecycle: true });
  assert.equal(h.trays.length, 1);
  assert.deepEqual([...h.trays[0].menu].map((item) => item.label ?? item.type), ["Open", "separator", "Quit"]);
  const loads = [...h.loaded];
  for (const open of [() => h.trays[0].emit("click"), () => h.trays[0].emit("double-click"), () => h.trays[0].emit("balloon-click"), () => h.trays[0].menu[0].click(), () => h.app.emit("second-instance")]) {
    h.win.close(); h.setMinimized(true); open();
    assert.equal(h.win.isVisible(), true);
    assert.deepEqual(h.order.slice(-3), ["restore", "show", "focus"]);
    assert.equal(h.win.isDestroyed(), false);
  }
  assert.equal(h.windowOptions.length, 1); assert.equal(h.spawns.length, 1);
  assert.deepEqual(h.loaded, loads); assert.deepEqual(h.relaunches, []);
});

test("cctray tray Quit asks, Keep open resets intent, approved Quit drains", async () => {
  const { h, answer, asks, askTimers } = await readyShell({ lifecycle: true });
  h.win.close(); quitMenu(h);
  assert.equal(asks(), 1); assert.equal(askTimers().length, 1);
  h.win.close(); // Pending intent must never approve destruction.
  assert.equal(h.win.isDestroyed(), false); assert.deepEqual(h.sent, []);
  answer("hold");
  assert.equal(h.win.isVisible(), true, "work question must be reachable from hidden window");
  assert.equal(askTimers().length, 0);
  answer("close", {}); assert.deepEqual(h.sent, []);
  answer("keep"); h.win.close();
  assert.equal(h.win.isVisible(), false); assert.deepEqual(h.sent, []);
  quitMenu(h); assert.equal(asks(), 2, "cancelled quit allows a fresh Quit");
  answer("close"); assert.equal(h.win.isDestroyed(), true);
  assert.deepEqual(h.sent, ["shutdown"]);
  assert.equal(h.trays[0].destroyed, false, "tray retained until final quit");
  h.proc.exitCode = 0; h.proc.emit("exit", 0); await tick();
  assert.equal(h.trays[0].destroyed, true);
  assert.equal(h.quitEvents.filter((value) => value === "allowed").length, 1);
});

test("cctray installer hook requests guarded Quit and suppresses relaunch", async () => {
  const { h, answer, asks } = await readyShell({ lifecycle: true });
  assert.deepEqual([...h.hooks.keys()], [0x8434]);
  h.win.close(); h.hooks.get(0x8434)();
  assert.equal(asks(), 1); assert.deepEqual(h.sent, []);
  answer("hold"); answer("keep");
  assert.equal(h.win.isDestroyed(), false); assert.deepEqual(h.sent, []);
  h.win.close();
  assert.equal(h.win.isVisible(), false, "X hides after installer Keep open");
  h.app.emit("second-instance");
  assert.equal(h.win.isVisible(), true, "Keep open clears installer intent for second launch");
  h.hooks.get(0x8434)(); answer("close");
  assert.deepEqual(h.sent, ["shutdown"]);
  h.app.emit("second-instance");
  h.proc.exitCode = 0; h.proc.emit("exit", 0); await tick();
  assert.deepEqual(h.relaunches, []);
});

for (const event of ["session-end"]) test(`cctray ${event} alone starts silent shutdown once`, async () => {
  const { h, asks } = await readyShell({ lifecycle: true, noticeTesting: true });
  h.win.close();
  h.win.emit(event, { preventDefault() { assert.fail("must not prevent Windows session ending"); } });
  assert.deepEqual(h.sent, ["shutdown"], "event itself must start shutdown");
  h.win.emit(event); h.app.emit("second-instance");
  assert.deepEqual(h.sent, ["shutdown"]); assert.equal(asks(), 0);
  assert.equal([...h.timers.values()].filter(({ ms }) => ms === 1500).length, 0);
  h.proc.exitCode = 0; h.proc.emit("exit", 0); await tick();
  assert.equal(h.win.isDestroyed(), true); assert.deepEqual(h.relaunches, []);
  assert.equal(h.messageBoxes.length, 0); assert.equal(h.notices.length, 0);
});

test("cctray native explanation is one-time and failure cannot prevent hiding", async () => {
  const { h } = await readyShell({ lifecycle: true });
  assert.equal(h.win.isVisible(), true); assert.equal(h.trays[0].balloons.length, 0);
  h.win.close(); h.win.show(); h.win.close();
  assert.equal(h.trays[0].balloons.length, 1);
  assert.equal(h.files.has("test-data/tray-notice.json"), true, "the one-time notice is remembered on disk");
  assert.deepEqual(JSON.parse(h.files.get("test-data/tray-notice.json")), { shown: true });
  const old = await readyShell({ lifecycle: true, trayNotice: true });
  old.h.win.close(); assert.equal(old.h.trays[0].balloons.length, 0);
  const fault = await readyShell({ lifecycle: true, trayNoticeFault: true });
  assert.doesNotThrow(() => fault.h.win.close());
  assert.equal(fault.h.win.isVisible(), false); assert.deepEqual(fault.h.sent, []);
  const writeFault = await readyShell({ lifecycle: true });
  const context = writeFault.h.stopServer.constructor("return globalThis")();
  context.writeFileSync = () => { throw new Error("read-only marker"); };
  assert.doesNotThrow(() => writeFault.h.win.close());
  assert.equal(writeFault.h.win.isVisible(), false);
});

test("cctray failed tray stays reachable with native Retry and guarded Quit", async () => {
  const { h, asks } = await readyShell({ lifecycle: true, trayFault: true, pendingMessageBox: true });
  await tick();
  assert.equal(h.win.isVisible(), true); assert.equal(h.trays.length, 0);
  assert.deepEqual([...h.messageBoxes[0].options.buttons], ["Retry", "Quit"]);
  h.win.close(); assert.equal(h.win.isVisible(), true); assert.equal(h.win.isDestroyed(), false);
  h.answerMessageBox(0); await tick(); // Retry failure keeps it reachable.
  h.win.close(); await tick();
  assert.equal(h.win.isVisible(), true);
  h.answerMessageBox(1); await tick();
  assert.equal(asks(), 1); assert.deepEqual(h.sent, []);
});

test("cctray smoke creates no tray and asset is an exact icon copy", async () => {
  assert.deepEqual(readFileSync("electron/tray.ico"), readFileSync("build/icon.ico"));
  const h = shellHarness({}, { lifecycle: true, smokeReadyFile: "ready", smokeStopFile: "stop" });
  const ready = h.ready(); await Promise.resolve();
  h.proc.stdout.emit("data", Buffer.from("Command Center running at http://127.0.0.1:51234\n"));
  await within(ready, "smoke ready");
  assert.equal(h.trays.length, 0); assert.equal(h.windowOptions.length, 0);
  h.files.set("stop", "stop"); [...h.intervals.values()][0].fn();
  assert.deepEqual(h.sent, ["shutdown"]);
  h.proc.exitCode = 0; h.proc.emit("exit", 0); await tick();
  assert.equal(h.quitEvents.filter((value) => value === "allowed").length, 1);
});


test("cctray session ending cancels a pending question and a slow-close notice", async () => {
  for (const approved of [false, true]) {
    const { h, answer, askTimers } = await readyShell({ lifecycle: true, noticeTesting: true });
    quitMenu(h);
    if (approved) answer("close"); else answer("hold");
    h.app.emit("second-instance");
    h.win.emit("session-end"); await tick();
    assert.equal(askTimers().length, 0);
    assert.equal([...h.timers.values()].filter(({ ms }) => ms === 1500).length, 0);
    assert.deepEqual(h.sent, ["shutdown"]);
    h.proc.exitCode = 0; h.proc.emit("exit", 0); await tick();
    assert.deepEqual(h.relaunches, []); assert.equal(h.notices.length, 0);
  }
});

test("cctray cancellable shutdown query leaves work running and X still hides", async () => {
  const { h } = await readyShell({ lifecycle: true });
  h.win.emit("query-session-end"); await tick();
  assert.deepEqual(h.sent, [], "query must not stop the server");
  assert.equal(h.quits(), 0);
  h.win.close();
  assert.equal(h.win.isVisible(), false); assert.equal(h.win.isDestroyed(), false);
  h.app.emit("second-instance");
  assert.equal(h.win.isVisible(), true, "query must not latch session ending");
});

test("cctray installer in progress ignores second launch before and during stop", async () => {
  const { h, answer } = await readyShell({ lifecycle: true });
  h.win.close(); h.hooks.get(0x8434)(); answer("hold"); h.win.close();
  h.app.emit("second-instance");
  assert.equal(h.win.isVisible(), false, "installer question must not reopen on second launch");
  answer("close"); h.app.emit("second-instance");
  h.proc.exitCode = 0; h.proc.emit("exit", 0); await tick();
  assert.deepEqual(h.relaunches, [], "installer stop must not queue relaunch");
});

test("cctray installer closure suppresses an already queued relaunch", async () => {
  const { h, answer } = await readyShell({ lifecycle: true });
  quitMenu(h); answer("close"); h.app.emit("second-instance");
  h.hooks.get(0x8434)();
  // A second launch during the installer stop must remain suppressed too.
  h.app.emit("second-instance");
  h.proc.exitCode = 0; h.proc.emit("exit", 0); await tick();
  assert.deepEqual(h.relaunches, []);
});

test("cctray Not now after an unconfirmed installer stop restores hide and brings the stop warning back on second launch",async () => {
  const { h } = await readyShell({ lifecycle: true, pendingMessageBox: true });
  h.loaded.push("file:///test-root/electron/loading.html"); // No page question: keep the window alive during the stop.
  h.hooks.get(0x8434)();
  for (let attempt = 0; attempt < 2; attempt++) {
    const backstop = [...h.timers.values()].find(({ ms }) => ms === 125000);
    assert.ok(backstop, "each stop attempt has its backstop");
    backstop.fn(); h.killer.emit("close", 1);
    const confirmation = [...h.timers.values()].find(({ ms }) => ms === 2000);
    assert.ok(confirmation, "failed kill waits for exit confirmation");
    confirmation.fn(); await tick();
  }
  assert.equal(h.messageBoxes.length, 1);
  h.answerMessageBox(1); await tick();
  h.win.close();
  assert.equal(h.win.isVisible(), false); assert.equal(h.win.isDestroyed(), false);
  h.app.emit("second-instance");
  assert.equal(h.messageBoxes.length, 1); // Dialog opens on the next microtask.
  await tick();
  assert.equal(h.messageBoxes.length, 2, "installer flag cleared so the held-stop warning is reachable");
});

test("cctray final stop callback refuses stale relaunch intent during installer closure", async () => {
  // Seed stale intent to exercise the final defensive guard independently of
  // secondInstance and requestQuit, which also prevent this combination.
  const stop = source.match(/^  function runQuitStop\(\) \{[^]*?^  }/m);
  assert.ok(stop, "real runQuitStop function FOUND");
  const calls = [];
  runInNewContext(`let quitPending, quitHeld, quitReady, silenceNotice;
    const sessionEnding = false, installerClosing = true, relaunchAfterQuit = true;
    ${stop[0]}
    runQuitStop();`, {
    confirmedStop: (fn) => Promise.resolve(fn()), stopServer: () => Promise.resolve(true),
    showClosingNoticeUntil() {}, showStopWarning() { assert.fail("confirmed stop"); },
    app: { relaunch: () => calls.push("relaunch"), quit: () => calls.push("quit") },
    process: { env: {} },
  });
  await tick();
  assert.deepEqual(calls, ["quit"], "final installer guard suppresses stale relaunch intent");
});

test("cctray empty or invalid icon is unavailable and X keeps the window visible", async () => {
  const { h } = await readyShell({ lifecycle: true, trayIconEmpty: true, pendingMessageBox: true });
  await tick();
  assert.equal(h.trays.length, 0, "empty native image must not create a tray");
  assert.equal(h.trayAvailable(), false, "invalid icon makes available() false");
  h.win.close();
  assert.equal(h.win.isVisible(), true); assert.equal(h.win.isDestroyed(), false);
  assert.deepEqual([...h.messageBoxes[0].options.buttons], ["Retry", "Quit"]);
});

test("cctray session ending clears a question the page has not answered yet", async () => {
  const { h, asks, askTimers } = await readyShell({ lifecycle: true });
  quitMenu(h);
  assert.equal(asks(), 1); assert.equal(askTimers().length, 1, "the no-answer timer is running");
  h.win.emit("session-end"); await tick();
  assert.equal(askTimers().length, 0, "session end clears the pending question's timer");
  assert.deepEqual(h.sent, ["shutdown"]);
});
