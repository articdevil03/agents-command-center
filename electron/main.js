import { app, BrowserWindow, Menu, shell, screen, ipcMain, dialog, session } from "electron";
import { existsSync, readFileSync, writeFileSync, mkdirSync, promises as fsPromises } from "node:fs";
import { join, dirname } from "node:path";
import { root, smokeReadyFile, smokeStopFile } from "./config.js";
import { serverProcess, appKey, serverStopping, startServer, stopServer } from "./server-process.js";
import { MIN_WIDTH, MIN_HEIGHT, readWindowBounds, writeWindowBounds } from "./window-state.js";
import { classifyNavigation, isAllowedObsidianUrl, wireNavigationPolicy } from "./navigation.js";
import { showClosingNoticeUntil } from "./closing-notice.js";
import { shellPage, errorPage, showingFailure } from "./shell-page.js";
import { registerMemoryExport } from "./memory-export.js";

const SMOKE_STOP_TIMEOUT_MS = 30_000;
const BG_COLOR = "#0a0a0c";
const ICON_PATH = join(root, "build", "icon.ico");

if (smokeReadyFile) {
  if (!smokeStopFile) throw new Error("CC_SMOKE_STOP_FILE is required with CC_SMOKE_READY_FILE");
  if (process.env.CC_DATA_DIR) app.setPath("userData", process.env.CC_DATA_DIR);
}

// The pure, unit-tested logic lives in server-process.js, window-state.js and navigation.js (see test/electron-*.test.ts).

// ---- window ---------------------------------------------------------------

const boundsPath = join(app.getPath("userData"), "window-bounds.json");
let mainWindow = null; // the only window whose page may call the IPC handlers below

// loadURL rejects when a newer load supersedes it (ERR_ABORTED), which is expected; any other failed load is logged, never an unhandled rejection.
// onFail (the app page only): a page that cannot load must not leave the loading page up for ever.
function loadPage(win, url, onFail) {
  Promise.resolve(win.loadURL(url)).catch((error) => {
    if (error?.code === "ERR_ABORTED") return;
    console.error("page load failed:", error?.message ?? error);
    if (onFail) onFail(error);
  });
}

function createWindow() {
  const displays = screen.getAllDisplays().map((d) => d.workArea);
  const { maximized: wasMaximized, ...bounds } = readWindowBounds(readFileSync, boundsPath, displays);
  const win = mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    backgroundColor: BG_COLOR,
    // From source (npm run app) Electron's own icon would show on the taskbar: use the app's. The packaged app does not pack build/ (the exe already carries it), so it is only set when the file is there.
    ...(existsSync(ICON_PATH) ? { icon: ICON_PATH } : {}),
    // No title strip and no native buttons: the page's own top bar (#top) drags the window and ends in
    // its own minimize, maximize/restore and close buttons (cc:window-* below). The edges still resize.
    titleBarStyle: "hidden",
    webPreferences: { preload: join(root, "electron", "preload.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  // The menu stays set for its keyboard shortcuts, but no strip ever shows (not even on Alt).
  win.setMenuBarVisibility(false);
  if (wasMaximized) win.maximize();
  // The page's maximize button shows "restore" while the window is maximized.
  win.on("maximize", () => win.webContents.send("cc:window-maximized", true));
  win.on("unmaximize", () => win.webContents.send("cc:window-maximized", false));

  const saveBounds = () => {
    try {
      mkdirSync(dirname(boundsPath), { recursive: true });
    } catch {
      // best-effort
    }
    // A maximized window's own bounds are its screen edges (a negative origin the next launch would reject): keep the restored size and remember the flag.
    const maximized = win.isMaximized();
    writeWindowBounds(writeFileSync, boundsPath, { ...(maximized ? win.getNormalBounds() : win.getBounds()), maximized });
  };
  win.on("close", (event) => {
    if (closeNeedsAsking(win)) { event.preventDefault(); askBeforeClose(win); return; }
    saveBounds();
  });
  // A Windows sign-out or shutdown is never held up by the warning.
  win.on("session-end", () => { sessionEnding = true; });

  // The window has no native buttons, so a crashed page would leave it blank with nothing to click: reload it, and if it keeps
  // crashing show the error page (which has the window buttons). A page that stops answering offers Wait or Reload.
  let crashTimes = [], hangAsked = false, reloadingAfterCrash = false;
  win.webContents.on("render-process-gone", (_event, details) => {
    if (win.isDestroyed() || details?.reason === "clean-exit") return;
    const now = Date.now();
    crashTimes = [...crashTimes.filter((at) => now - at < 60_000), now];
    if (appOrigin === null || crashTimes.length > 2) loadPage(win, errorPage(`The window's page stopped (${details?.reason ?? "unknown reason"}). Close and reopen Command Center.`, true));
    else { reloadingAfterCrash = true; win.webContents.reload(); }
  });
  // A reload gives no promise to catch: a failed main-frame load after a crash shows the error page, once. ERR_ABORTED (-3) is a newer page
  // taking over (the server-exit or load-failure page), which already shows its own.
  win.webContents.on("did-finish-load", () => { reloadingAfterCrash = false; });
  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (!reloadingAfterCrash || isMainFrame === false || errorCode === -3 || win.isDestroyed()) return;
    reloadingAfterCrash = false;
    loadPage(win, errorPage(`The window's page could not be reloaded after it stopped (${errorDescription ?? errorCode}). Close and reopen Command Center.`, true));
  });
  win.webContents.on("unresponsive", () => {
    if (hangAsked || win.isDestroyed()) return;
    hangAsked = true;
    Promise.resolve(dialog.showMessageBox(win, { type: "warning", message: "Command Center is not responding", detail: "Its page has stopped answering. Wait for it, or reload the page. Your work in the tabs is not lost.", buttons: ["Wait", "Reload the page"], defaultId: 0, cancelId: 0, noLink: true }))
      .then((choice) => { if (choice?.response === 1 && !win.isDestroyed()) win.webContents.reload(); })
      .catch(() => {})
      .finally(() => { hangAsked = false; });
  });

  return win;
}

// ---- closing while a tab is working -----------------------------------------
// Every way of closing (the page's Close, Alt+F4, the taskbar, File > Quit) asks the app page first. It answers "close" (nothing is
// working, or Close anyway), "hold" (its warning is showing) or "keep" (Keep open). A page that does not answer within CLOSE_ASK_MS
// (frozen, crashed, still loading) never traps the user: the window closes as it always did. The loading and error pages close at once.
export const CLOSE_ASK_MS = 2_000;
let appOrigin = null; // this run's server page, once the window was sent there
let closeApproved = false;
let sessionEnding = false;
let closeAsk = null; // { timer } from the ask until the page answers "close" or "keep"

function closeNeedsAsking(win) {
  return !closeApproved && !sessionEnding && appOrigin !== null && !win.isDestroyed() && classifyNavigation(win.webContents.getURL(), appOrigin) === "in-window";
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

function buildMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "View",
        submenu: [
          { role: "reload" },
          { role: "forceReload" },
          { role: "toggleDevTools" },
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      { label: "File", submenu: [{ role: "quit" }] },
    ])
  );
}

// Notifications (the desktop notice) and the clipboard copy button are the only things the app page uses; everything else is denied,
// for any other page too.
const ALLOWED_PERMISSIONS = new Set(["notifications", "clipboard-sanitized-write"]);
function lockPermissions() {
  const allowed = (permission, url) => appOrigin !== null && ALLOWED_PERMISSIONS.has(permission) && classifyNavigation(url, appOrigin) === "in-window";
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => callback(allowed(permission, details?.requestingUrl)));
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => allowed(permission, requestingOrigin));
}

function registerFolderPicker() {
  // Every handler answers the main window's page only; a call from any other sender gets nothing and does nothing.
  const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => (
    mainWindow !== null && !mainWindow.isDestroyed() && event?.sender === mainWindow.webContents ? fn(event, ...args) : undefined
  ));
  // The key goes only to the page showing this run's own server, never to the loading page, the error page or anything else.
  handle("cc:app-key", (event) => (appKey !== null && appOrigin !== null && classifyNavigation(event.senderFrame?.url, appOrigin) === "in-window" ? appKey : null));
  handle("cc:pick-folder", async () => {
    // Parented to the window, so the picker is modal and cannot open behind the app.
    const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
    return result.canceled ? null : result.filePaths?.[0] ?? null;
  });
  // Save a memory export: the flow checks the caller is the app's own main frame and talks only to this run's server (electron/memory-export.js).
  // Everything is looked up when the owner exports, so nothing here runs at startup.
  registerMemoryExport(handle, () => ({
    window: mainWindow, appOrigin, appKey, dialog, now: () => new Date(),
    fetch: (...args) => fetch(...args), open: (...args) => fsPromises.open(...args), unlink: (...args) => fsPromises.unlink(...args), lstat: (...args) => fsPromises.lstat(...args),
  }));
  handle("cc:open-obsidian", async (_event, url) => {
    if (!isAllowedObsidianUrl(url)) return { ok: false, message: "Only obsidian links are allowed" };
    await shell.openExternal(url);
    return { ok: true };
  });
  // The page's own window buttons. Each acts only on the window that sent it.
  const senderWindow = (event) => BrowserWindow.fromWebContents(event.sender);
  handle("cc:window-minimize", (event) => { senderWindow(event)?.minimize(); });
  handle("cc:window-toggle-maximize", (event) => {
    const win = senderWindow(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
  });
  // close(), never destroy(): the window's "close" handler saves its bounds, then "closed" and window-all-closed stop the server.
  handle("cc:window-close", (event) => { senderWindow(event)?.close(); });
  handle("cc:window-is-maximized", (event) => senderWindow(event)?.isMaximized() === true);
  // The page's answer to a close it was asked about; nothing happens without a close waiting on it.
  handle("cc:close-answer", (event, answer) => {
    const win = senderWindow(event);
    if (!win || !closeAsk) return;
    if (answer === "close") closeNow(win);
    else if (answer === "keep") { clearTimeout(closeAsk.timer); closeAsk = null; }
    else if (answer === "hold") {
      clearTimeout(closeAsk.timer);
      // The warning must be seen: a close from the taskbar can come while the window is minimized.
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

function waitForSmokeStop() {
  let stopped = false;
  let poll;
  const timeout = setTimeout(() => finish(), SMOKE_STOP_TIMEOUT_MS);
  const finish = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(poll);
    clearTimeout(timeout);
    app.quit();
  };
  poll = setInterval(() => {
    if (existsSync(smokeStopFile)) finish();
  }, 25);
}

// ---- single instance --------------------------------------------------

// A second launch must never spawn its own server: it would fight the first
// instance over the shared data root (the workspaces, settings and requests
// files and the chat transcripts). Requested before
// anything else runs, so a refused instance creates no window and starts no
// server, even briefly, and just quits.
const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  // A launch that arrives while this instance is still shutting down loses the lock and quits, so this instance starts the app again once it is gone.
  let relaunchAfterQuit = false;
  app.on("second-instance", () => {
    // A stop that could not be confirmed keeps the app open: a second launch only brings the warning back and relaunches once the stop is confirmed.
    if (quitHeld) { relaunchAfterQuit = true; showStopWarning(); return; }
    if (serverStopping && (quitPending || !showingFailure)) { relaunchAfterQuit = true; return; }
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    registerFolderPicker();
    lockPermissions();
    if (!smokeReadyFile) buildMenu();
    const win = smokeReadyFile ? null : createWindow();
    if (win) {
      loadPage(win, shellPage(""));
      win.on("closed", () => { void stopConfirmed(); });
    }

    const result = await startServer((reason) => {
      if (smokeReadyFile) app.quit();
      else if (!win.isDestroyed()) loadPage(win, errorPage(reason, true));
    });
    if (!smokeReadyFile) {
      if (win.isDestroyed()) return;
    }
    if (result.ok) {
      if (smokeReadyFile) {
        writeFileSync(smokeReadyFile, `${JSON.stringify({ port: result.port, serverPid: serverProcess.pid })}\n`, { flag: "wx" });
        waitForSmokeStop();
      } else {
        wireNavigationPolicy(win, result.origin);
        appOrigin = result.origin;
        // A newer page (the server-failure page) supersedes this load with ERR_ABORTED, so one failure shows one error page.
        loadPage(win, result.origin, (error) => { if (!win.isDestroyed()) loadPage(win, errorPage(`The app page could not be loaded: ${error?.message ?? error}`)); });
      }
    } else {
      if (win) loadPage(win, errorPage(result.reason));
      else app.quit();
    }
  }).catch(async (error) => {
    console.error("Application startup failed:", error);
    await stopServer();
    app.quit();
  });

  app.on("window-all-closed", () => {
    void stopConfirmed();
    app.quit();
  });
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
      if (retry) runQuitStop(); else quitPending = false; // "Not now": a later quit makes a fresh attempt
    });
  }
  function runQuitStop() {
    quitPending = true;
    quitHeld = false;
    const stopped = confirmedStop(() => stopServer().then((confirmed) => confirmed || stopServer()));
    if (!sessionEnding) showClosingNoticeUntil(stopped);
    stopped.then((confirmed) => {
      // A Windows sign-out or shutdown is never held up by the warning; it never relaunches over an unconfirmed server either.
      if (!confirmed && !sessionEnding) { quitHeld = true; showStopWarning(); return; }
      quitReady = true;
      // A portable build runs from a temp folder that goes away with it: PORTABLE_EXECUTABLE_FILE (set by electron-builder) is the exe to start again.
      if (confirmed && relaunchAfterQuit) app.relaunch(process.env.PORTABLE_EXECUTABLE_FILE ? { execPath: process.env.PORTABLE_EXECUTABLE_FILE } : undefined);
      app.quit();
    });
  }
  app.on("before-quit", (event) => {
    if (quitReady) return;
    event.preventDefault();
    if (quitPending) return;
    // File > Quit asks the page like a close does; its "close" closes the window, and window-all-closed comes back here to quit.
    const win = BrowserWindow.getAllWindows()[0];
    if (win && closeNeedsAsking(win)) { askBeforeClose(win); return; }
    runQuitStop();
  });
}
