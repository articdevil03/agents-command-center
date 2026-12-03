const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("cc", {
  // This run's secret for the server: sent on the WebSocket (?key=) and as X-App-Key on every POST. Only the app page gets it.
  appKey: () => ipcRenderer.invoke("cc:app-key"),
  pickFolder: () => ipcRenderer.invoke("cc:pick-folder"),
  openObsidian: (url) => ipcRenderer.invoke("cc:open-obsidian", url),
  // The page's own minimize, maximize/restore and close buttons (the window has no native ones).
  minimizeWindow: () => ipcRenderer.invoke("cc:window-minimize"),
  toggleMaximizeWindow: () => ipcRenderer.invoke("cc:window-toggle-maximize"),
  closeWindow: () => ipcRenderer.invoke("cc:window-close"),
  isWindowMaximized: () => ipcRenderer.invoke("cc:window-is-maximized"),
  // Only the true/false reaches the page, never the IPC event.
  onWindowMaximized: (callback) => { ipcRenderer.on("cc:window-maximized", (_event, maximized) => callback(maximized === true)); },
  // Closing the app asks the page first: it answers "close", "hold" (its warning is showing) or "keep" (Keep open).
  onCloseRequested: (callback) => { ipcRenderer.on("cc:close-requested", () => callback()); },
  answerClose: (answer) => ipcRenderer.invoke("cc:close-answer", answer),
  // Memory export: true only inside the desktop app (a plain browser has no cc, so the page says export needs the desktop app).
  // saveMemoryExport({tab} or {all: true}) -> {ok, reason?, name?, canceled?, alreadyOpen?}; the main process does the work and never returns a full path.
  canSaveMemoryExport: true,
  saveMemoryExport: (request) => ipcRenderer.invoke("cc:save-memory-export", request),
  updateStatus: () => ipcRenderer.invoke("cc:updates", "status"),
  checkForUpdates: () => ipcRenderer.invoke("cc:updates", "check-now"),
  setAutomaticUpdates: (value) => ipcRenderer.invoke("cc:updates", "set-automatic", value),
  updateNow: () => ipcRenderer.invoke("cc:updates", "update-now"),
  updateLater: () => ipcRenderer.invoke("cc:updates", "later"),
  onUpdateStatus: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("cc:update-status", listener);
    return () => ipcRenderer.removeListener("cc:update-status", listener);
  },
});
