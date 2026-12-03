import { app, BrowserWindow, Menu, shell, screen, ipcMain, dialog, session } from "electron";
import { existsSync, readFileSync, writeFileSync, mkdirSync, promises as fsPromises } from "node:fs";
import { join, dirname } from "node:path";
import { root, smokeReadyFile, smokeStopFile } from "./config.js";
import { serverProcess, appKey, startServer, stopServer, stopServerForUpdate } from "./server-process.js";
import { MIN_WIDTH, MIN_HEIGHT, readWindowBounds, writeWindowBounds } from "./window-state.js";
import { classifyNavigation, isAllowedObsidianUrl, wireNavigationPolicy } from "./navigation.js";
import { createTray } from "./tray.js";
import { createQuitLifecycle } from "./quit-lifecycle.js";
import { shellPage, errorPage } from "./shell-page.js";
import { registerMemoryExport } from "./memory-export.js";
import { showClosingNoticeUntil } from "./closing-notice.js";
import { createUpdates } from "./updates/controller.js";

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
let trayController = null;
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
    saveBounds();
    if (lifecycle.bypassHide()) return;
    event.preventDefault();
    if (trayController?.available()) {
      win.hide();
      trayController.explain();
    } else trayController?.retry();
  });
  lifecycle.bindWindow(win);


  // The window has no native buttons, so a crashed page would leave it blank with nothing to click: reload it, and if it keeps
  // crashing show the error page (which has the window buttons). A page that stops answering offers Wait or Reload.
  let crashTimes = [], hangAsked = false, reloadingAfterCrash = false;
  win.webContents.on("render-process-gone", (_event, details) => {
    if (win.isDestroyed() || details?.reason === "clean-exit") return;
    updates?.stop();
    const now = Date.now();
    crashTimes = [...crashTimes.filter((at) => now - at < 60_000), now];
    if (appOrigin === null || crashTimes.length > 2) loadPage(win, errorPage(`The window's page stopped (${details?.reason ?? "unknown reason"}). Choose Quit from the tray menu, then open Command Center again.`, true));
    else { reloadingAfterCrash = true; win.webContents.reload(); }
  });
  // A reload gives no promise to catch: a failed main-frame load after a crash shows the error page, once. ERR_ABORTED (-3) is a newer page
  // taking over (the server-exit or load-failure page), which already shows its own.
  win.webContents.on("did-finish-load", () => { reloadingAfterCrash = false; });
  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (!reloadingAfterCrash || isMainFrame === false || errorCode === -3 || win.isDestroyed()) return;
    reloadingAfterCrash = false;
    loadPage(win, errorPage(`The window's page could not be reloaded after it stopped (${errorDescription ?? errorCode}). Choose Quit from the tray menu, then open Command Center again.`, true));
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

let appOrigin = null;
let lifecycle;
let updates;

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
  // Ordinary close preserves the page and server; only explicit Quit can destroy the window.
  handle("cc:window-close", (event) => { senderWindow(event)?.close(); });
  handle("cc:window-is-maximized", (event) => senderWindow(event)?.isMaximized() === true);
  // The page's answer to a close it was asked about; nothing happens without a close waiting on it.
  handle("cc:close-answer", (event, answer) => lifecycle.answerClose(senderWindow(event), answer));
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
  lifecycle = createQuitLifecycle(() => mainWindow, () => appOrigin, () => updates);
  updates = createUpdates({ app, session, getWindow: () => mainWindow, getOrigin: () => appOrigin, smoke: Boolean(smokeReadyFile),
    drain: () => { const draining = stopServerForUpdate(); showClosingNoticeUntil(draining); return draining; },
    handoff: () => lifecycle.updateHandoff(), rollback: () => lifecycle.rollbackUpdateHandoff(),
    recovery: () => { if (mainWindow && !mainWindow.isDestroyed()) loadPage(mainWindow, errorPage("The update could not finish. Choose Quit from the tray menu, then open Command Center again.", true)); }, notice: (version) => trayController?.updateReady(version) });
  updates.register(ipcMain);
  // A launch that arrives while this instance is still shutting down loses the lock and quits, so this instance starts the app again once it is gone.
  app.on("second-instance", () => lifecycle.secondInstance());

  app.whenReady().then(async () => {
    registerFolderPicker();
    lockPermissions();
    if (!smokeReadyFile) buildMenu();
    const win = smokeReadyFile ? null : createWindow();
    if (win) {
      trayController = createTray(() => mainWindow, () => lifecycle.requestQuit());
      loadPage(win, shellPage(""));
      win.on("closed", () => { void lifecycle.stopConfirmed(); });
    }

    const result = await startServer((reason) => {
      updates.stop();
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
        void updates.start();
        // A newer page (the server-failure page) supersedes this load with ERR_ABORTED, so one failure shows one error page.
        loadPage(win, result.origin, (error) => { updates.stop(); if (!win.isDestroyed()) loadPage(win, errorPage(`The app page could not be loaded: ${error?.message ?? error}`)); });
      }
    } else {
      if (win) loadPage(win, errorPage(result.reason));
      else app.quit();
    }
  }).catch(async (error) => {
    updates.stop();
    console.error("Application startup failed:", error);
    await stopServer();
    app.quit();
  });

  app.on("window-all-closed", () => {
    void lifecycle.stopConfirmed();
    app.quit();
  });
}
