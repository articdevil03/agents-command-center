import { app, Tray, Menu, dialog, nativeImage } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./config.js";

export function openMainWindow(getWindow) {
  const win = getWindow();
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Retained for the lifetime of this primary instance, including while its window is hidden.
export function createTray(getWindow, requestQuit) {
  let tray = null, retrying = false, explained = false;
  const noticePath = join(app.getPath("userData"), "tray-notice.json");
  try { explained = JSON.parse(readFileSync(noticePath, "utf8")).shown === true; } catch { /* First run or unreadable marker. */ }
  const open = () => openMainWindow(getWindow);
  function install() {
    let candidate;
    try {
      const icon = nativeImage.createFromPath(join(root, "electron", "tray.ico"));
      if (icon.isEmpty()) throw new Error("Invalid tray icon");
      candidate = new Tray(icon);
      candidate.setToolTip("Command Center");
      candidate.setContextMenu(Menu.buildFromTemplate([
        { label: "Open", click: open }, { type: "separator" }, { label: "Quit", click: () => requestQuit() },
      ]));
      candidate.on("click", open);
      candidate.on("double-click", open);
      candidate.on("balloon-click", open);
      tray = candidate;
      return true;
    } catch {
      try { candidate?.destroy(); } catch { /* Best effort after failed tray setup. */ }
      return false;
    }
  }
  function retry() {
    open();
    if (retrying) return;
    retrying = true;
    Promise.resolve().then(() => dialog.showMessageBox(getWindow(), {
      type: "warning", title: "Command Center", message: "The tray icon could not be created",
      detail: "Command Center will stay visible. Retry the tray icon, or quit safely.",
      buttons: ["Retry", "Quit"], defaultId: 0, cancelId: 0, noLink: true,
    })).then((choice) => {
      if (choice?.response === 1) requestQuit();
      else install();
    }).catch(() => {}).finally(() => { retrying = false; });
  }
  function explain() {
    if (explained || !tray) return;
    try {
      tray.displayBalloon({ title: "Command Center is still running", content: "Closing the window keeps your work running in the tray. Use Open to return, or Quit to stop Command Center." });
      explained = true;
      writeFileSync(noticePath, JSON.stringify({ shown: true }) + "\n");
    } catch { /* Notification or marker IO never prevents hiding. */ }
  }
  app.on("will-quit", () => { try { tray?.destroy(); } finally { tray = null; } });
  if (!install()) retry();
  function updateReady(version) {
    if (!tray) return false;
    try { tray.displayBalloon({ title: "Command Center", content: `Command Center ${version} is ready. Open Settings to update now or choose Later.` }); return true; }
    catch { return false; }
  }
  return { available: () => tray !== null, explain, retry, updateReady };
}
