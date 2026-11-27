// Audit findings 6 and 19: the quit that cannot confirm the owned server stopped, and the rejected external link open.
export const afElectronMutations = [
  ["af-electron-quit-unconfirmed-quits", "electron/main.js",
    "if (!confirmed && !sessionEnding) { quitHeld = true; showStopWarning(); return; }",
    "if (false) { quitHeld = true; showStopWarning(); return; }"],
  ["af-electron-stop-rejection-confirmed", "electron/main.js",
    "} catch { return Promise.resolve(false); }",
    "} catch { return Promise.resolve(true); }"],
  ["af-electron-navigation-open-catch", "electron/navigation.js",
    "Promise.resolve(shell.openExternal(url)).catch(() => {});",
    "Promise.resolve(shell.openExternal(url));"],
];
// mutation name -> the test file that must go red
export const afElectronCatchMap = {
  "af-electron-quit-unconfirmed-quits": "test/af-electron.test.ts",
  "af-electron-stop-rejection-confirmed": "test/af-electron.test.ts",
  "af-electron-navigation-open-catch": "test/electron-shutdown.test.ts",
};
