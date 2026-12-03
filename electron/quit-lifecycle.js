import { app, dialog } from "electron";
import { serverProcess, serverStopping, stopServer } from "./server-process.js";
import { openMainWindow } from "./tray.js";
import { showingFailure } from "./shell-page.js";
import { classifyNavigation } from "./navigation.js";
import { showClosingNoticeUntil } from "./closing-notice.js";

export function createQuitLifecycle(getWindow, getOrigin, getUpdates = () => null) {
  let relaunchAfterQuit = false;
  let installerClosing = false;
  let quitRequested = false;
  let silenceNotice = () => {};
  let updateAttempt = false;
  let updateExit = false;
  // ---- closing while a tab is working -----------------------------------------
  // Only an explicit Quit asks the app page first. It answers "close" (nothing is
  // working, or Close anyway), "hold" (its warning is showing) or "keep" (Keep open). A page that does not answer within CLOSE_ASK_MS
  // (frozen, crashed, still loading) never traps the user: the window closes as it always did. The loading and error pages close at once.
  const CLOSE_ASK_MS = 2_000;
  let closeApproved = false;
  let sessionEnding = false;
  let closeAsk = null; // { timer } from the ask until the page answers "close" or "keep"

  function closeNeedsAsking(win) {
    return !closeApproved && !sessionEnding && getOrigin() !== null && !win.isDestroyed() && classifyNavigation(win.webContents.getURL(), getOrigin()) === "in-window";
  }
  function askBeforeClose(win) {
    if (closeAsk) clearTimeout(closeAsk.timer);
    closeAsk = { timer: setTimeout(() => closeNow(win), CLOSE_ASK_MS) };
    win.webContents.send("cc:close-requested");
  }
  // close(), never destroy(): the window's "close" handler saves its bounds, then "closed" and window-all-closed stop the server.
  function closeNow(win) {
    if (closeAsk) clearTimeout(closeAsk.timer);
    closeAsk = null;
    closeApproved = true;
    if (!win.isDestroyed()) win.close();
  }

  // One stop attempt: a rejection or a throw is an unconfirmed stop, never a reason to quit.
  function confirmedStop(stop) {
    try { return Promise.resolve(stop()).then((confirmed) => confirmed === true, () => false); } catch { return Promise.resolve(false); }
  }
  const stopConfirmed = () => confirmedStop(stopServer);

  function answerClose(win, answer) {
    if (!win || !closeAsk) return;
    if (answer === "close") closeNow(win);
    else if (answer === "keep") { clearTimeout(closeAsk.timer); closeAsk = null; quitRequested = false; installerClosing = false; relaunchAfterQuit = false; }
    else if (answer === "hold") {
      clearTimeout(closeAsk.timer);
      // The warning must be seen: a close from the taskbar can come while the window is minimized.
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  }
  function secondInstance() {
    if (installerClosing || sessionEnding) return;
    if (updateExit) return;
    if (updateAttempt) { relaunchAfterQuit = true; return; }
    // A stop that could not be confirmed keeps the app open: a second launch only brings the warning back and relaunches once the stop is confirmed.
    if (quitHeld) { relaunchAfterQuit = true; showStopWarning(); return; }
    if (serverStopping && (quitPending || !showingFailure)) { relaunchAfterQuit = true; return; }
    openMainWindow(getWindow);
  }
  let quitReady = false;
  let quitPending = false;
  let quitHeld = false; // two stop attempts were not confirmed: the app stays open, with its warning, until the owner retries
  let warningOpen = false;
  // The warning names the owned server so the owner can end it by hand. It has no parent: by now the app's window is gone.
  function showStopWarning() {
    if (warningOpen) return;
    warningOpen = true;
    const pid = serverProcess?.pid;
    Promise.resolve().then(() => dialog.showMessageBox({
      type: "warning", title: "Command Center", message: "Command Center could not confirm its server has stopped",
      detail: `The background server (process ${pid ?? "unknown"}) may still be running, so Command Center stays open instead of leaving it behind. Try again, or end that process in Task Manager.`,
      buttons: ["Try again", "Not now"], defaultId: 0, cancelId: 1, noLink: true,
    })).then((choice) => choice?.response === 0, () => false).then((retry) => {
      warningOpen = false;
      if (sessionEnding) return;
      if (retry) runQuitStop();
      else { quitPending = false; installerClosing = false; closeApproved = false; } // "Not now": a later quit makes a fresh attempt
    });
  }
  function runQuitStop() {
    quitPending = true;
    quitHeld = false;
    const stopped = confirmedStop(() => stopServer().then((confirmed) => confirmed || stopServer()));
    // Keep disposal subscribed before final quit, while allowing Windows to silence the notice early.
    const noticeStop = { then(finish, fail) { silenceNotice = finish; stopped.then(finish, fail); } };
    if (!sessionEnding) showClosingNoticeUntil(noticeStop);
    stopped.then((confirmed) => {
      // A Windows sign-out or shutdown is never held up by the warning; it never relaunches over an unconfirmed server either.
      if (!confirmed && !sessionEnding) { quitHeld = true; showStopWarning(); return; }
      quitReady = true;
      // A portable build runs from a temp folder that goes away with it: PORTABLE_EXECUTABLE_FILE (set by electron-builder) is the exe to start again.
      if (confirmed && relaunchAfterQuit && !installerClosing && !sessionEnding) app.relaunch(process.env.PORTABLE_EXECUTABLE_FILE ? { execPath: process.env.PORTABLE_EXECUTABLE_FILE } : undefined);
      app.quit();
    });
  }
  app.on("before-quit", (event) => {
    if (quitReady) return;
    event.preventDefault();
    if (quitPending) return;
    // File > Quit asks the page like a close does; its "close" closes the window, and window-all-closed comes back here to quit.
    requestQuit();
  });
  function requestQuit(installer = false, checkedUpdate = false) {
    if (installer) { installerClosing = true; relaunchAfterQuit = false; getUpdates()?.stop(); }
    if (updateExit || updateAttempt) return;
    if (!checkedUpdate && !installer && !quitRequested && !sessionEnding && !quitPending && getOrigin() !== null && getUpdates()?.canInstallOnQuit()) {
      updateAttempt = true;
      const permitted = () => !sessionEnding && !installerClosing;
      getUpdates().installOnQuit(permitted, () => relaunchAfterQuit).then((result) => {
        updateAttempt = false;
        if (!result.ok && !sessionEnding && !installerClosing) { requestQuit(false, true); }
        else if (!result.ok && installerClosing) requestQuit(true);
      }, () => { updateAttempt = false; requestQuit(false, true); });
      return;
    }
    if (quitPending || sessionEnding || (quitRequested && !closeAsk && !quitHeld && !closeApproved)) return;
    quitRequested = true;
    const win = getWindow();
    if (win && closeNeedsAsking(win)) { askBeforeClose(win); return; }
    closeApproved = true;
    runQuitStop();
  }
  function endSession() {
    if (sessionEnding) return;
    sessionEnding = true;
    silenceNotice();
    getUpdates()?.stop();
    relaunchAfterQuit = false;
    closeApproved = true;
    if (closeAsk) clearTimeout(closeAsk.timer);
    closeAsk = null;
    if (!quitPending || quitHeld) runQuitStop();
  }
  function bindWindow(win) {
    win.hookWindowMessage(0x8434, () => requestQuit(true));
    // query-session-end can be cancelled by Windows, so only the final event stops work.
    win.on("session-end", () => endSession());
  }
  const bypassHide = () => closeApproved || sessionEnding || quitReady;
  function updateHandoff() {
    if (sessionEnding || installerClosing || quitPending || quitHeld) return false;
    updateExit = true; quitReady = updateExit; closeApproved = true;
    if (closeAsk) clearTimeout(closeAsk.timer);
    closeAsk = null;
    return true;
  }
  function rollbackUpdateHandoff() { updateExit = false; quitReady = false; closeApproved = false; }
  return { rollbackUpdateHandoff, bindWindow, bypassHide, requestQuit, stopConfirmed, answerClose, secondInstance, updateHandoff };

}
