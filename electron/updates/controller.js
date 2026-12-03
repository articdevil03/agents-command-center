import { updateEligible, allowedUpdateUrl, configureUpdater, verifyInstaller, updateFailure, UPDATE_BUSY } from "./policy.js";
import { updateSettings, updateLog, noticedUpdateVersions } from "./settings.js";

export function createUpdates({ app, session, getWindow, getOrigin, drain, handoff, rollback = () => {}, recovery = () => {}, notice, runtime = process, smoke = false, load = () => import("electron-updater") }) {
  let updater = null, settings = null, timer = null, interval = null;
  let operation = null, automaticOperation = false, token = null, installing = false, stopped = false, generation = 0;
  let readyInfo = null, readyFile = null, handoffError = null, handoffActive = false;
  const notified = new Set();
  const state = { supported: false, version: app.getVersion?.() ?? "", automatic: false, status: "unavailable", readyVersion: null, dismissed: false };
  const status = () => ({ ...state });
  const canInstallOnQuit = () => Boolean(settings?.get() && readyInfo && !stopped && !installing && !handoffActive && !operation);
  function publish() {
    try {
      const win = getWindow();
      if (win && !win.isDestroyed() && getOrigin() && win.webContents.mainFrame?.url?.startsWith(getOrigin() + "/")) win.webContents.send("cc:update-status", status());
    } catch { /* A closing renderer cannot break the updater's operation. */ }
  }
  function log(operation, result, error) { updateLog(app.getPath("userData"), operation, readyInfo?.version ?? state.version, result, error); }
  function fail(error) {
    readyInfo = null; readyFile = null; state.readyVersion = null;
    state.status = updateFailure(error); log("update", state.status, error); publish();
  }
  const canceled = (manual, epoch) => stopped || (!manual && (!settings.get() || epoch !== generation));
  async function check(manual = true) {
    if (!updater || !state.supported || stopped || installing || handoffActive || operation || (!manual && !settings.get())) return status();
    if (!manual && readyInfo) return status();
    automaticOperation = !manual;
    const epoch = generation;
    const work = async () => {
      if (canceled(manual, epoch)) return;
      state.status = "checking"; publish();
      try {
        const result = await updater.checkForUpdates();
        if (!result) throw Object.assign(new Error("No metadata"), { code: "ERR_UPDATER_LATEST_VERSION_NOT_FOUND" });
        token = result.cancellationToken;
        if (canceled(manual, epoch)) { result.downloadPromise?.catch(() => {}); token?.cancel(); return; }
        if (!result.isUpdateAvailable) { state.status = readyInfo ? "ready" : "up-to-date"; return; }
        state.status = "downloading"; publish();
        const paths = await (result.downloadPromise ?? updater.downloadUpdate(token));
        if (canceled(manual, epoch)) return;
        const info = result.updateInfo;
        const file = paths?.find((path) => path.endsWith(".exe"));
        if (!await verifyInstaller(file, info)) throw Object.assign(new Error("Invalid installer"), { code: "ERR_UPDATER_CHECKSUM_MISMATCH" });
        if (canceled(manual, epoch)) return;
        if (state.readyVersion !== info.version) state.dismissed = false;
        readyInfo = info; readyFile = file;
        state.status = "ready"; state.readyVersion = info.version;
        log("download", "ready");
        if (!notified.has(info.version)) { notified.add(info.version); if (notice(info.version) !== false) log("notice", "shown"); }
      } catch (error) {
        if (canceled(manual, epoch)) return;
        const valid = readyInfo && await verifyInstaller(readyFile, readyInfo);
        if (canceled(manual, epoch)) return;
        if (valid) { state.status = "ready"; log("check", updateFailure(error), error); }
        else fail(error);
      }
      finally { token = null; automaticOperation = false; publish(); }
    };
    operation = Promise.resolve().then(work);
    try { await operation; } finally { operation = null; }
    return status();
  }
  function clearSchedule() { clearTimeout(timer); clearInterval(interval); timer = null; interval = null; }
  function schedule() {
    clearSchedule();
    if (!settings?.get() || stopped) return;
    timer = setTimeout(() => { void check(false); }, 30_000);
    interval = setInterval(() => { void check(false); }, 6 * 60 * 60 * 1000);
    timer.unref?.(); interval.unref?.();
  }
  async function start() {
    if (stopped || !updateEligible(app, runtime, smoke)) return status();
    try {
      settings = updateSettings(app.getPath("userData"));
      for (const version of noticedUpdateVersions(app.getPath("userData"))) notified.add(version);
      const netSession = session.fromPartition("electron-updater", { cache: false });
      netSession.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => callback({ cancel: stopped || !allowedUpdateUrl(details.url) }));
      const module = await load();
      if (stopped) return status();
      updater = new (module.NsisUpdater ?? module.default.NsisUpdater)();
      configureUpdater(updater, settings.get());
      // The library emits errors as well as rejecting its promises. Never let an EventEmitter error crash startup.
      updater.on("error", (error) => { if (installing) handoffError = error;
        else if (handoffActive) { handoffActive = false; rollback(); stop(); recovery(); }
        else if (!operation && !stopped) fail(error); });
      state.supported = true; state.automatic = settings.get(); state.status = "idle";
      schedule(); publish();
    } catch (error) { log("startup", "unavailable", error); }
    return status();
  }
  function stop() {
    stopped = true; generation++; clearSchedule(); token?.cancel();
    readyInfo = null; readyFile = null; state.readyVersion = null; state.status = "stopped"; publish();
  }
  async function install(restart, permitted = () => true) {
    if (stopped) return { ok: false, message: "Updates are stopped. Choose Quit from the tray menu, then open Command Center again." };
    if (!updater || !state.supported || installing || handoffActive || operation || !readyInfo || !permitted()) return { ok: false, message: "The update cannot start right now. Try again shortly." };
    installing = true;
    let drained = false, armed = false;
    const epoch = generation;
    const allowed = () => !stopped && permitted() && generation === epoch;
    const recover = () => {
      if (armed) { handoffActive = false; rollback(); }
      stop(); recovery();
      return { ok: false, message: "The update could not finish. Choose Quit from the tray menu, then open Command Center again." };
    };
    try {
      if (!await verifyInstaller(readyFile, readyInfo)) { fail({ code: "ERR_UPDATER_CHECKSUM_MISMATCH" }); return { ok: false, message: "The update could not be checked. Check for updates again." }; }
      if (!allowed()) return { ok: false, message: "The update cannot start right now. Try again shortly." };
      const result = await drain();
      drained = result !== "busy";
      if (result !== "clean" || !allowed()) {
        log("install", result === "busy" ? "busy" : "drain-unconfirmed");
        return drained ? recover() : { ok: false, message: UPDATE_BUSY };
      }
      if (!await verifyInstaller(readyFile, readyInfo)) return recover();
      if (!allowed()) return recover();
      // Arm the real lifecycle before the library can spawn an installer or schedule app.quit().
      const shouldRestart = typeof restart === "function" ? restart() : restart;
      if (!handoff()) return recover();
      armed = true; handoffActive = true; handoffError = null; clearSchedule();
      updater.quitAndInstall(true, shouldRestart);
      // The real API returns void. Known rejection is reported by its error event.
      if (handoffError) return recover();
      return { ok: true };
    } catch (error) { log("install", updateFailure(error), error); return drained ? recover() : { ok: false, message: "The update could not be installed." }; }
    finally { installing = false; }
  }
  async function action(name, value) {
    if (name === "status" && value === undefined) return status();
    if (name === "check-now" && value === undefined) return check(true);
    if (name === "update-now" && value === undefined) return install(true);
    if (name === "later" && value === undefined) { state.dismissed = true; publish(); return status(); }
    if (name !== "set-automatic" || typeof value !== "boolean" || !settings || !updater) return { ok: false };
    if (!settings.set(value)) return { ok: false, message: "The update setting could not be saved." };
    generation++; state.automatic = value; updater.autoDownload = value;
    if (!value && automaticOperation) { token?.cancel(); state.status = readyInfo ? "ready" : "idle"; }
    schedule(); publish(); return status();
  }
  function register(ipcMain) {
    ipcMain.handle("cc:updates", (event, name, value, ...extra) => {
      const win = getWindow();
      if (!win || win.isDestroyed() || event?.sender !== win.webContents || !event.senderFrame || event.senderFrame !== win.webContents.mainFrame || !getOrigin()) return undefined;
      try { if (new URL(event.senderFrame.url).origin !== getOrigin()) return undefined; } catch { return undefined; }
      if (extra.length || typeof name !== "string") return { ok: false };
      return action(name, value);
    });
  }
  return { start, stop, register, status, action, canInstallOnQuit, installOnQuit: (permitted, restart = () => false) => settings?.get() && readyInfo ? install(restart, () => settings.get() && permitted()) : Promise.resolve({ ok: false }) };
}
