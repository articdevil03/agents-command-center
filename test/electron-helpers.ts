import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { EventEmitter } from "node:events";
import { pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { createHash } from "node:crypto";

// electron/main.js and the modules it imports, joined in ESM evaluation order (an imported module before its importer, main.js last), so
// the harness below runs them as ONE program. Their imports are stripped there, so every import sits on one line and every export is a declaration.
function joinedSource(file = "main.js", seen = new Set<string>()): string {
  if (seen.has(file)) return "";
  seen.add(file);
  const text = readFileSync(`electron/${file}`, "utf8").replaceAll("\r\n", "\n");
  return [...text.matchAll(/^import .* from "(\.\/[\w./-]+\.js)";$/gm)].map((m) => joinedSource(resolve("electron", dirname(file), m[1]).slice(resolve("electron").length + 1).replaceAll("\\", "/"), seen)).join("") + text + "\n";
}
export const source = joinedSource();
// Execute the real pure functions only. No Electron app, window, or process spawn.
export function body(name) {
  const match = source.match(new RegExp(`(?:export )?function ${name}\\([^]*?^}`, "m"));
  assert.ok(match, `${name} must exist`);
  return match[0].replace("export function", "function");
}
// vm.runInNewContext objects come from a different realm, so assert/strict's
// deepEqual (which is deepStrictEqual) rejects them as "not reference-equal"
// despite identical structure; round-tripping through JSON brings them home.
export const plain = (value) => JSON.parse(JSON.stringify(value));
// A wait on a promise the code under test should settle, bounded so a change that stops it settling fails with this message instead of
// hanging until the runner's own timeout (the harness fakes only the timers inside main.js, so this one is real).
export async function within(promise, label, ms = 3000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new assert.AssertionError({ message: `${label} did not settle within ${ms}ms` })), ms); })]);
  } finally { clearTimeout(timer); }
}

export const { parseServerPort, sanitizeWindowBounds, readWindowBounds, writeWindowBounds, classifyNavigation, isAllowedObsidianUrl, isSafeExternalUrl, buildServerCommandArgs } = runInNewContext(
  `${source.match(/(?:export )?const (?:DEFAULT_WINDOW_BOUNDS|MIN_WIDTH|MIN_HEIGHT) = .*;/g).join("\n").replaceAll("export ", "")}
  ${["parseServerPort", "sanitizeWindowBounds", "readWindowBounds", "writeWindowBounds", "classifyNavigation", "isAllowedObsidianUrl", "isSafeExternalUrl", "buildServerCommandArgs"].map(body).join("\n")}
  ;({ parseServerPort, sanitizeWindowBounds, readWindowBounds, writeWindowBounds, classifyNavigation, isAllowedObsidianUrl, isSafeExternalUrl, buildServerCommandArgs });`,
  { pathToFileURL, URL }
);

// Execute the production wiring with event/IO dependencies, no DOM or Electron runner.
export let keyCount = 0;
export function shellHarness(savedBounds = {}, { lockAcquired = true, smokeReadyFile, smokeStopFile, smokeDataDir, inheritedDiscoverySkip = false, noticeTesting = false, lifecycle = false, noticeFault = "", pendingNoticeLoad = false, pendingMessageBox = false, trayFault = false, trayIconEmpty = false, trayNotice = false, trayNoticeFault = false, openExternal, updateTesting = false, updateLoader, updateMarker = true, updateNoticed = false, updatePreference, updateStream }: { [key: string]: any } = {}) {
  const timers = new Map();
  const intervals = new Map();
  const files = new Map();
  if (updatePreference !== undefined) files.set("test-data/automatic-updates.json", updatePreference);
  if (updateNoticed) files.set("test-data/updates.log", JSON.stringify({ operation: "notice", version: "1.2.0", result: "shown" }) + "\n");
  const userDataPaths = [];
  let userDataPath = "test-data";
  let quitAccepted = false;
  let visible = true;
  const trays = [];
  const hooks = new Map();
  if (trayNotice) files.set("test-data/tray-notice.json", JSON.stringify({ shown: true }));
  const order = [];
  const app = Object.assign(new EventEmitter(), {
    getPath: () => userDataPath, isPackaged: updateTesting, getVersion: () => "1.1.0",
    setPath: (key, value) => { userDataPaths.push([key, value]); if (key === "userData") userDataPath = value; },
    whenReady: () => ({ then: (fn) => { ready = fn; return { catch: (fn) => { startupFailure = fn; } }; } }),
    quit: () => {
      quits++;
      if (!lifecycle) return;
      let prevented = false;
      app.emit("before-quit", { preventDefault() { prevented = true; } });
      quitEvents.push(prevented ? "prevented" : "allowed");
      if (!prevented) {
        quitAccepted = true;
        for (const window of BrowserWindowMock.getAllWindows()) window.close();
        app.emit("will-quit");
        app.emit("quit");
      }
    },
    requestSingleInstanceLock: () => { order.push("lock"); return lockAcquired; },
    relaunch: (options) => { relaunches.push(options); },
  });
  const relaunches = [];
  const quitEvents = [];
  const notices = [];
  let noticeAttempts = 0;
  let windowGone = false;
  let ready;
  let startupFailure;
  let quits = 0;
  let minimized = false;
  const sent = [];
  const proc = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(), connected: true, exitCode: null, pid: 1234,
    send: (message, callback) => { sent.push(message); callback(); },
    kill: () => assert.fail("Windows signals must not replace IPC shutdown"),
  });
  const killer = new EventEmitter();
  const spawns = [];
  const external = [];
  const loaded = [];
  const windowOptions = [];
  const ipcHandlers = new Map();
  const permissionHandlers = {};
  // keyCount is module-level so separate harnesses (separate server starts) get different keys
  const dialogCalls = [], parents = [], messageBoxes = [];
  let messageChoice = 0;
  const messageResolvers: Array<(value: { response: number }) => void> = [];
  let folderDialogResult = { canceled: false, filePaths: ["C:/Chosen"] };
  const env = { CC_TEST_FORCE_PACKAGED: "1", NODE_TEST_CONTEXT: "child-v8" };
  if (noticeTesting || updateTesting) delete env.NODE_TEST_CONTEXT;
  if (updateTesting) delete env.CC_TEST_FORCE_PACKAGED;
  if (updateTesting && updateMarker) files.set("C:/bundled/.cc-nsis-install.ini", "[CommandCenter]\nAppId=com.agents.command-center\nInstallDir=C:/bundled\n");
  if (smokeStopFile) env.CC_SMOKE_STOP_FILE = smokeStopFile;
  if (inheritedDiscoverySkip) env.CC_SKIP_DISCOVERY = "1";
  if (smokeReadyFile) Object.assign(env, {
    CC_SMOKE_READY_FILE: smokeReadyFile,
    CC_SMOKE_STOP_FILE: smokeStopFile,
    CC_DATA_DIR: smokeDataDir,
    CC_SKIP_DISCOVERY: "1",
  });
  const menus = [];
  const toPage = [];
  let maximized = false;
  // close() fires "close", then "closed" unless a "close" listener prevented it, like Electron's; destroy() skips "close".
  const win = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: (fn) => { popup = fn; }, send: (channel, ...args) => toPage.push([channel, ...args]), getURL: () => loaded.at(-1) ?? "", reload: () => order.push("reload") }),
    loadURL: (url) => { loaded.push(url); }, isDestroyed: () => lifecycle && windowGone,
    isMinimized: () => minimized, restore: () => { minimized = false; order.push("restore"); }, focus: () => order.push("focus"),
    isVisible: () => visible, show: () => { visible = true; order.push("show"); }, hide: () => { visible = false; order.push("hide"); },
    hookWindowMessage: (message, callback) => hooks.set(message, callback),
    setMenuBarVisibility: (visible) => order.push(`menuBar:${visible}`),
    minimize: () => order.push("minimize"), isMaximized: () => maximized,
    maximize: () => { order.push("maximize"); maximized = true; win.emit("maximize"); },
    unmaximize: () => { order.push("unmaximize"); maximized = false; win.emit("unmaximize"); },
    getBounds: () => ({ width: 1500, height: 950, x: 30, y: 20 }),
    // a maximized window's own bounds are its screen edges; its restored size is the normal bounds
    getNormalBounds: () => ({ width: 1200, height: 800, x: 100, y: 60 }),
    close: () => { order.push("close"); let held = false; win.emit("close", { preventDefault() { held = true; } }); if (held) order.push("close-held"); else win.emit("closed"); },
    destroy: () => { order.push("destroy"); win.emit("closed"); },
  });
  win.webContents.mainFrame = { url: "http://127.0.0.1:51234/" };
  let popup;
  const allClosed = () => { if (lifecycle && !quitAccepted && !BrowserWindowMock.getAllWindows().length) app.emit("window-all-closed"); };
  win.on("closed", () => { windowGone = true; });
  function BrowserWindowMock(options) {
    if (options.webPreferences?.preload) { order.push("window"); windowOptions.push(plain(options)); return win; }
    noticeAttempts++;
    if (noticeFault === "constructor") throw new Error("notice constructor");
    let destroyed = false;
    const calls = [];
    const notice = Object.assign(new EventEmitter(), {
      options: plain(options), calls, webContents: new EventEmitter(), url: "",
      resolveLoad: () => {}, rejectLoad: (_error) => {},
      isDestroyed: () => destroyed,
      loadURL: (url) => {
        notice.url = url;
        if (noticeFault === "load-sync") throw new Error("notice load");
        if (noticeFault === "load-reject") return Promise.reject(new Error("notice load"));
        if (!pendingNoticeLoad) return Promise.resolve();
        return new Promise((resolve, reject) => { notice.resolveLoad = resolve; notice.rejectLoad = reject; });
      },
      showInactive: () => { calls.push("showInactive"); if (noticeFault === "show") throw new Error("notice show"); },
      focus: () => calls.push("focus"),
      hide: () => { calls.push("hide"); if (noticeFault === "hide") throw new Error("notice hide"); },
      destroy: () => {
        calls.push("destroy");
        if (["destroy", "hide"].includes(noticeFault)) throw new Error("notice destroy");
        if (destroyed) return;
        destroyed = true; notice.emit("closed"); allClosed();
      },
      close: () => { calls.push("close"); destroyed = true; notice.emit("closed"); allClosed(); },
    });
    notices.push(notice);
    return notice;
  }
  BrowserWindowMock.getAllWindows = () => [...(windowOptions.length && !windowGone ? [win] : []), ...notices.filter((notice) => !notice.isDestroyed())];
  BrowserWindowMock.fromWebContents = (sender) => BrowserWindowMock.getAllWindows().find((window) => window.webContents === sender) ?? (sender === win.webContents && !lifecycle ? win : null);
  // Registered before production's closed listener, but invoked after all of them have run.
  const originalEmit = win.emit.bind(win);
  win.emit = (event, ...args) => { const result = originalEmit(event, ...args); if (event === "closed") allClosed(); return result; };
  const api = runInNewContext(source.replaceAll('import("electron-updater")', "loadUpdaterModule()").replace(/^import .*;$/gm, "")
    .replace(/const root = .*;/, 'const root = "test-root";').replaceAll("export ", "") +
    ";({ startServer, stopServer, MIN_WIDTH, MIN_HEIGHT, wireNavigationPolicy, getProcess: () => serverProcess, getUpdates: () => updates, getLifecycle: () => lifecycle, trayAvailable: () => trayController?.available() ?? false })", {
    app, console: { error() {} }, BrowserWindow: BrowserWindowMock,
    nativeImage: { createFromPath: () => ({ isEmpty: () => trayIconEmpty }) },
    Tray: function(path) {
      if (trayFault) throw new Error("tray unavailable");
      const tray = Object.assign(new EventEmitter(), {
        path, destroyed: false, menu: [], balloons: [],
        setToolTip(value) { this.tooltip = value; }, setContextMenu(menu) { this.menu = menu; },
        destroy() { this.destroyed = true; },
        displayBalloon(value) { if (trayNoticeFault) throw new Error("notification unavailable"); this.balloons.push(value); },
      });
      trays.push(tray); return tray;
    },
    Menu: { setApplicationMenu: (menu) => menus.push(menu), buildFromTemplate: (template) => template },
    screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] }, shell: { openExternal: openExternal ? (url) => { external.push(url); return openExternal(url); } : (url) => external.push(url) },
    ipcMain: { handle: (channel, handler) => ipcHandlers.set(channel, handler) },
    session: { fromPartition: () => ({ webRequest: { onBeforeRequest: (_filter, handler) => { permissionHandlers.updates = handler; } } }), defaultSession: { setPermissionRequestHandler: (fn) => { permissionHandlers.request = fn; }, setPermissionCheckHandler: (fn) => { permissionHandlers.check = fn; } } },
    randomBytes: (size) => ({ toString: (encoding) => (assert.ok([16, 32].includes(size)) ?? assert.equal(encoding, "hex") ?? String(++keyCount).padStart(2, "0").repeat(size)) }),
    dialog: {
      showOpenDialog: async (parent, options) => { dialogCalls.push(options); parents.push(parent); return folderDialogResult; },
      // showMessageBox(parent, options) or, with no parent window, showMessageBox(options). A pending box waits for answerMessageBox.
      showMessageBox: async (first, second) => {
        messageBoxes.push({ parent: second === undefined ? undefined : first, options: second ?? first });
        return pendingMessageBox ? new Promise((resolve) => { messageResolvers.push(resolve); }) : { response: messageChoice };
      },
    },
    createReadStream: (file) => updateStream ? updateStream(file, files) : (async function* () { yield Buffer.from(files.get(file) ?? ""); })(),
    pathToFileURL, URL, dirname, resolve, createHash, loadUpdaterModule: updateLoader,
    lstatSync: (file) => { if (!files.has(file)) throw Object.assign(new Error("Missing"), { code: "ENOENT" }); return { isFile: () => true, isSymbolicLink: () => false, size: Buffer.byteLength(files.get(file)) }; },
    realpathSync: (file) => file.replaceAll("\\", "/"), appendFileSync: (file, data) => files.set(file, (files.get(file) ?? "") + data),
    join: (...parts) => parts.join("/"), readFileSync: (file) => files.has(file) ? files.get(file) : file.endsWith("tray-notice.json") ? "{}" : JSON.stringify(savedBounds),
    writeFileSync: (file, data, options) => {
      if (options?.flag === "wx" && files.has(file)) throw Object.assign(new Error(`EEXIST: file already exists, open '${file}'`), { code: "EEXIST" });
      files.set(file, data);
    }, existsSync: (file) => files.has(file),
    process: { env, platform: "win32", execPath: "C:/bundled/electron.exe" },
    spawn: (...args) => { order.push(`spawn:${args[0]}`); spawns.push(args); return String(args[0]).endsWith("taskkill.exe") ? killer : proc; },
    createServer: () => Object.assign(new EventEmitter(), {
      listen: (_port, _host, cb) => cb(), address: () => ({ port: 51234 }), close: (cb) => cb(),
    }),
    setTimeout: (fn, ms) => { const entry = { fn, ms, unrefed: false }; const id = { unref: () => { entry.unrefed = true; } }; timers.set(id, entry); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = {}; intervals.set(id, { fn, ms }); return id; },
    clearInterval: (id) => intervals.delete(id),
  });
  return { ...api, trays, hooks, app, proc, killer, spawns, sent, timers, intervals, files, userDataPaths, external, win, loaded, windowOptions, order, ipcHandlers, permissionHandlers, dialogCalls, parents, messageBoxes, relaunches, env, menus, toPage, notices, quitEvents, noticeAttempts: () => noticeAttempts,
    ready: () => ready().catch(startupFailure), quits: () => quits, popup: (url) => popup({ url }),
    setMinimized: (value) => { minimized = value; }, setMaximized: (value) => { maximized = value; }, setMessageChoice: (value) => { messageChoice = value; }, answerMessageBox: (response) => messageResolvers.shift()?.({ response }), setFolderDialogResult: (value) => { folderDialogResult = value; } };
}

// Closing the app while a tab is still working asks first. The page answers "close" (nothing working, or Close anyway), "hold" (its
// warning is showing) or "keep" (Keep open); only "close", or no answer within 2 s, closes, and always through the normal close path.
export async function readyShell(options: { [key: string]: any } = {}) {
  const h = shellHarness({}, options);
  const ready = h.ready();
  await Promise.resolve();
  h.proc.stdout.emit("data", Buffer.from("Command Center running at http://127.0.0.1:51234\n"));
  await within(ready, "ready");
  assert.equal(h.loaded.at(-1), "http://127.0.0.1:51234", "the app page is showing");
  const answer = (value, sender = h.win.webContents) => h.ipcHandlers.get("cc:close-answer")({ sender }, value);
  const asks = () => h.toPage.filter(([channel]) => channel === "cc:close-requested").length;
  const askTimers = () => [...h.timers.values()].filter(({ ms }) => ms === 2000);
  const closed = () => h.sent.includes("shutdown") && h.files.has("test-data/window-bounds.json");
  return { h, answer, asks, askTimers, closed };
}
