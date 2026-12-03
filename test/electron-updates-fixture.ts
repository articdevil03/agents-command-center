import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { readyShell } from "./electron-helpers.ts";

export const tick = async () => { for (let n = 0; n < 20; n++) await Promise.resolve(); };
export async function fixture(options: any = {}) {
  let imports = 0, checks = 0, installs: boolean[] = [], cancel = 0;
  const bytes = "valid installer";
  const info = { version: "1.2.0", files: [{ url: "update.exe", size: Buffer.byteLength(bytes), sha512: createHash("sha512").update(bytes).digest("base64") }] };
  let resolveCheck: any;
  const updater = Object.assign(new EventEmitter(), {
    setFeedURL(value) { this.feed = value; },
    async checkForUpdates() {
      checks++;
      if (options.pendingCheck) await new Promise((resolve) => { resolveCheck = resolve; });
      if (options.error) throw options.error;
      return { isUpdateAvailable: true, updateInfo: info, cancellationToken: options.token ?? { cancel() { cancel++; } }, downloadPromise: options.download?.() ?? Promise.resolve(["update.exe"]) };
    },
    quitAndInstall(silent, restart) {
      if (options.installError) { updater.emit("error", options.installError); return; }
      assert.equal(silent, true); installs.push(restart);
      assert.equal(h.proc.exitCode, 0, "installer can only start after clean owned-server exit");
      // NSIS may send its closure message before BaseUpdater calls app.quit later.
      h.hooks.get(0x8434)();
      Promise.resolve().then(() => h.app.quit());
    },
  });
  const { h, answer, asks } = await readyShell({ lifecycle: true, updateTesting: options.eligible !== false, updateMarker: options.marker !== false, updateNoticed: options.noticed === true, updatePreference: options.preference, updateStream: options.stream,
    updateLoader: async () => { imports++; return { NsisUpdater: function () { return updater; } }; } });
  h.files.set("update.exe", bytes);
  await tick();
  const event = { sender: h.win.webContents, senderFrame: h.win.webContents.mainFrame };
  const ipc = (name, value?, caller = event) => h.ipcHandlers.get("cc:updates")(caller, name, value);
  const accept = (code = 0, signal = null) => {
    const request = h.sent.findLast((item) => item?.type === "cc-update-drain");
    assert.ok(request, "owned-server drain request must exist");
    h.proc.emit("message", { type: "cc-update-drain-result", id: request.id, accepted: true });
    h.proc.exitCode = code; h.proc.signalCode = signal; h.proc.emit("exit", code, signal);
  };
  return { h, updater, info, ipc, event, accept, answer, asks, imports: () => imports, checks: () => checks, installs, canceled: () => cancel, resolveCheck: () => resolveCheck?.() };
}
