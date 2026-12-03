import test from "node:test";
import assert from "node:assert/strict";
import { readyShell } from "./electron-helpers.ts";

// Audit finding 6: a quit that cannot confirm the owned server stopped must never leave it behind. Everything here runs on the harness's
// owned fake server handle (pid 1234); no real server, window or dialog exists.
const BACKSTOP_MS = 125_000;
const CONFIRM_MS = 2_000;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const PREVENT = () => ({ preventDefault() {} });

// One stop attempt that cannot be confirmed: the grace backstop fires, taskkill closes, and the child never reports its exit.
async function failOneStop(h) {
  const timer = (ms) => [...h.timers.values()].find((entry) => entry.ms === ms);
  assert.ok(timer(BACKSTOP_MS), "a stop attempt is waiting on its backstop");
  timer(BACKSTOP_MS).fn();
  await tick();
  h.killer.emit("close", 0);
  await tick();
  assert.ok(timer(CONFIRM_MS), "the confirmation wait is running");
  timer(CONFIRM_MS).fn();
  await tick();
}

// The owner closes the window (the page says close), so the server is already stopping when the quit begins.
async function closedAndQuitting(options = {}) {
  const { h, answer } = await readyShell(options);
  const prevented = { count: 0 };
  h.app.emit("before-quit", { preventDefault: () => prevented.count++ });
  answer("close");
  return { h, prevented };
}
const shutdownsSent = (h) => h.sent.filter((message) => message === "shutdown").length;

test("af-electron 6: two unconfirmed stops hold the quit, warn natively with the owned pid, and never relaunch", async () => {
  const { h } = await closedAndQuitting({ pendingMessageBox: true });
  const prevented = { count: 0 };
  h.app.emit("before-quit", { preventDefault: () => prevented.count++ });
  assert.equal(prevented.count, 1, "the quit is held while the stop runs");
  await failOneStop(h);
  assert.equal(h.messageBoxes.length, 0, "one unconfirmed attempt is retried silently first");
  await failOneStop(h);
  assert.equal(shutdownsSent(h), 2, "exactly two stop attempts, each telling the owned server to shut down");
  assert.equal(h.messageBoxes.length, 1, "after the second unconfirmed attempt the owner sees one native warning");
  const box = h.messageBoxes[0];
  assert.equal(box.parent, undefined, "its window is gone, so the warning has no parent");
  assert.equal(box.options.type, "warning");
  assert.match(box.options.detail, /process 1234/, "it names the owned server's pid");
  assert.deepEqual([...box.options.buttons], ["Try again", "Not now"], "an explicit retry is offered");
  assert.equal(h.quits(), 0, "the app did not quit over a server that may still run");
  assert.deepEqual(h.relaunches, [], "and nothing relaunched");
  h.app.emit("second-instance");
  assert.equal(h.messageBoxes.length, 1, "a second launch while the warning is up opens no second warning");
  assert.deepEqual(h.relaunches, [], "a second launch never relaunches over an unconfirmed server");
  assert.equal(h.quits(), 0);
});

test("af-electron 6: a duplicate quit while the stop runs or the warning is up starts nothing new", async () => {
  const { h } = await closedAndQuitting({ pendingMessageBox: true });
  const prevented = { count: 0 };
  const quit = () => h.app.emit("before-quit", { preventDefault: () => prevented.count++ });
  quit();
  quit();
  assert.equal(prevented.count, 2, "both duplicate quits are held");
  await failOneStop(h);
  await failOneStop(h);
  const sentBefore = h.sent.length;
  quit();
  await tick();
  assert.equal(prevented.count, 3, "a quit while the warning is up is held too");
  assert.equal(h.sent.length, sentBefore, "no third stop attempt began");
  assert.equal(h.messageBoxes.length, 1, "still one warning");
  assert.equal(h.quits(), 0);
});

test("af-electron 6: Try again, then the server exits, quits and relaunches only once the stop is confirmed", async () => {
  const { h } = await closedAndQuitting({ pendingMessageBox: true });
  h.app.emit("before-quit", PREVENT());
  await failOneStop(h);
  await failOneStop(h);
  h.app.emit("second-instance"); // the launcher was clicked while the stop is uncertain
  assert.deepEqual(h.relaunches, [], "no relaunch while the stop is uncertain");
  h.answerMessageBox(0); // Try again
  await tick();
  assert.equal(shutdownsSent(h), 3, "the retry sent the server another shutdown");
  assert.equal(h.quits(), 0, "still not quit: the server has not exited");
  h.proc.exitCode = 0; h.proc.emit("exit", 0);
  await tick(); await tick();
  assert.equal(h.quits(), 1, "the confirmed stop lets the quit through");
  assert.equal(h.relaunches.length, 1, "the waiting second launch starts the app again, now that the old server is gone");
  assert.equal(h.messageBoxes.length, 1, "no further warning");
});

test("af-electron 6: Not now keeps the app open, and a later quit makes a fresh attempt", async () => {
  const { h } = await closedAndQuitting({ pendingMessageBox: true, lifecycle: true });
  h.app.emit("before-quit", PREVENT());
  await failOneStop(h);
  await failOneStop(h);
  h.answerMessageBox(1); // Not now
  await tick();
  assert.equal(h.quitEvents.filter((event) => event === "allowed").length, 0);
  const sentBefore = h.sent.length;
  h.app.emit("before-quit", PREVENT());
  await tick();
  assert.equal(h.sent.length, sentBefore + 1, "the next quit tried to stop the server again");
  h.proc.exitCode = 0; h.proc.emit("exit", 0);
  await tick(); await tick();
  assert.equal(h.quitEvents.filter((event) => event === "allowed").length, 1, "and quit once the stop was confirmed");
});

test("af-electron 6: one unconfirmed attempt then a confirmed one quits with no warning", async () => {
  const { h } = await closedAndQuitting();
  h.app.emit("before-quit", PREVENT());
  await failOneStop(h);
  h.proc.exitCode = 0; h.proc.emit("exit", 0);
  await tick(); await tick();
  assert.equal(h.quits(), 1);
  assert.equal(h.messageBoxes.length, 0, "the silent retry succeeded, so nothing was shown");
});

test("af-electron 6: a stop that rejects is an unconfirmed stop, not a quit", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const { h, answer } = await readyShell({ pendingMessageBox: true });
    h.proc.once = () => { throw new Error("stop rejected"); }; // the stop promise's executor throws: stopServer() rejects
    h.app.emit("before-quit", PREVENT());
    answer("close");
    h.app.emit("before-quit", PREVENT());
    await tick(); await tick();
    assert.equal(h.messageBoxes.length, 1, "a rejected stop on both attempts warns the owner");
    assert.match(h.messageBoxes[0].options.detail, /process 1234/);
    assert.equal(h.quits(), 0, "a rejected stop never quits");
    assert.deepEqual(h.relaunches, []);
    assert.deepEqual(unhandled, [], "no rejection escaped, including the one from the window's own close");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("af-electron 6: a stop that throws synchronously is an unconfirmed stop, not a quit", async () => {
  const { h, answer } = await readyShell({ pendingMessageBox: true });
  // stopServer() itself throws before it returns a promise. main.js's top-level function is a property of the harness's context global, reached through the context's own Function.
  const context = h.stopServer.constructor("return globalThis")();
  let calls = 0;
  context.stopServer = () => { calls++; throw new Error("stop threw"); };
  h.app.emit("before-quit", PREVENT());
  answer("close");
  h.app.emit("before-quit", PREVENT());
  await tick(); await tick();
  assert.ok(calls >= 1, "the quit stop went through the replaced stopServer");
  assert.equal(h.messageBoxes.length, 1, "a stop that throws warns the owner");
  assert.match(h.messageBoxes[0].options.detail, /process 1234/);
  assert.equal(h.quits(), 0, "a throwing stop never quits");
  assert.deepEqual(h.relaunches, [], "and nothing relaunches");
});

test("af-electron 6: a second stop attempt that rejects is an unconfirmed stop, not a quit", async () => {
  const { h } = await closedAndQuitting({ pendingMessageBox: true });
  h.app.emit("before-quit", PREVENT());
  const realOnce = h.proc.once.bind(h.proc); // the first attempt (begun by the window close) already used the real one
  let onceCalls = 0;
  h.proc.once = (...args) => { if (++onceCalls === 1) throw new Error("second stop rejected"); return realOnce(...args); };
  await failOneStop(h); // the first attempt is unconfirmed; the silent retry then rejects
  await tick(); await tick();
  assert.equal(onceCalls, 1, "the second attempt ran");
  assert.equal(h.messageBoxes.length, 1, "a rejected second attempt warns the owner");
  assert.match(h.messageBoxes[0].options.detail, /process 1234/);
  assert.equal(h.quits(), 0, "a rejected second attempt never quits");
  assert.deepEqual(h.relaunches, [], "and nothing relaunches");
});

test("af-electron 6: a Windows sign-out or shutdown is never held up by an unconfirmed stop or its warning", async () => {
  const { h } = await readyShell({ pendingMessageBox: true });
  h.win.emit("session-end", { preventDefault() { assert.fail("a sign-out is never held"); } });
  const prevented = { count: 0 };
  h.app.emit("before-quit", { preventDefault: () => prevented.count++ });
  assert.equal(prevented.count, 1, "the first quit is deferred until the stop attempts finish");
  await tick();
  await failOneStop(h);
  await failOneStop(h);
  assert.equal(h.messageBoxes.length, 0, "no warning during a session end");
  assert.equal(h.quits(), 1, "the session end quits even though the stop was not confirmed");
  assert.deepEqual(h.relaunches, [], "and never relaunches over an unconfirmed server");
});
