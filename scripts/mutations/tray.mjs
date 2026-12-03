import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

const unit = "test/electron-tray.test.ts", native = "test/installer-tray.test.ts", wording = "test/full-quit-wording.test.ts";
const entry = (name, file, from, to, catching = unit) => ["cctray-" + name, file, from, to, catching];
export const trayMutations = [
  entry("hide", "electron/main.js", "      win.hide();", ""),
  entry("bypass-false", "electron/main.js", "if (lifecycle.bypassHide()) return;", "if (false) return;"),
  entry("bypass-true", "electron/main.js", "if (lifecycle.bypassHide()) return;", "if (true) return;"),
  entry("installer-request", "electron/quit-lifecycle.js", "win.hookWindowMessage(0x8434, () => requestQuit(true));", "win.hookWindowMessage(0x8434, () => {});"),
  entry("installer-setter", "electron/quit-lifecycle.js", "installerClosing = true;", ""),
  entry("query-session-request", "electron/quit-lifecycle.js", 'win.on("session-end", () => endSession());', 'win.on("session-end", () => endSession());\n    win.on("query-session-end", () => endSession());'),
  entry("session-request", "electron/quit-lifecycle.js", 'win.on("session-end", () => endSession());', 'win.on("session-end", () => {});'),
  entry("session-setter", "electron/quit-lifecycle.js", "    sessionEnding = true;", ""),
  entry("second-instance", "electron/main.js", 'app.on("second-instance", () => lifecycle.secondInstance());', 'app.on("second-instance", () => {});'),
  entry("tray-quit", "electron/tray.js", '{ label: "Quit", click: () => requestQuit() }', '{ label: "Quit", click: () => {} }'),
  entry("cancel-reset", "electron/quit-lifecycle.js", "closeAsk = null; quitRequested = false;", "closeAsk = null;"),
  entry("native-delivery", "build/installer-process.ps1", "$delivered = [CCInstallPath]::RequestQuit($window, $id)", "$delivered = $false", native),
  entry("ownership", "build/installer-process.ps1", "$inside = $canonical.StartsWith($root + '\\', [StringComparison]::OrdinalIgnoreCase)", "$inside = $true", native),
  entry("failed-drain", "build/installer-process.ps1", "if ($servers.ContainsKey($id) -and $exitCode -eq 1) { throw 'Application drain failed' }", "if ($false) { throw 'Application drain failed' }", native),
  entry("installer-second-instance-guard", "electron/quit-lifecycle.js", "if (installerClosing || sessionEnding) return;", "if (sessionEnding) return;"),
  entry("installer-relaunch-guard", "electron/quit-lifecycle.js", "relaunchAfterQuit && !installerClosing && !sessionEnding", "relaunchAfterQuit && !sessionEnding"),
  entry("tray-click", "electron/tray.js", '      candidate.on("click", open);', ""),
  entry("tray-double-click", "electron/tray.js", '      candidate.on("double-click", open);', ""),
  entry("balloon-once", "electron/tray.js", "      explained = true;", ""),
  entry("balloon-click", "electron/tray.js", '      candidate.on("balloon-click", open);', ""),
  entry("keep-installer-clear", "electron/quit-lifecycle.js", "quitRequested = false; installerClosing = false; relaunchAfterQuit = false; }", "quitRequested = false; relaunchAfterQuit = false; }"),
  entry("not-now-approved-reset", "electron/quit-lifecycle.js", "installerClosing = false; closeApproved = false; } // \"Not now\"", "installerClosing = false; } // \"Not now\""),
  entry("not-now-installer-clear", "electron/quit-lifecycle.js", "quitPending = false; installerClosing = false; closeApproved = false; }", "quitPending = false; closeApproved = false; }"),
  entry("icon-validation","electron/tray.js", '      if (icon.isEmpty()) throw new Error("Invalid tray icon");', ""),
  entry("open-show", "electron/tray.js", "  win.show();\n  win.focus();", "  win.focus();"),
  entry("hold-show", "electron/quit-lifecycle.js", "      win.show();\n      win.focus();", "      win.focus();"),
  entry("notice-write", "electron/tray.js", '      writeFileSync(noticePath, JSON.stringify({ shown: true }) + "\\n");', ""),
  entry("session-silence-notice", "electron/quit-lifecycle.js", "sessionEnding = true;\n    silenceNotice();", "sessionEnding = true;"),
  entry("session-clear-ask", "electron/quit-lifecycle.js", "    if (closeAsk) clearTimeout(closeAsk.timer);\n    closeAsk = null;\n    if (!quitPending || quitHeld) runQuitStop();", "    if (!quitPending || quitHeld) runQuitStop();"),
  entry("wording-first-run", "public/first-run/cli-help.js", "Desktop: choose Quit from the tray, then open Command Center again. Browser: restart the server. Then press Check again.", "Close and reopen Command Center once, then press Check again.", wording),
];

// Explicit repoints retain the old guard names and meanings after extraction.
export function repointTrayCallers(row) {
  const [name, file, from, to] = row;
  const lifecycle = "electron/quit-lifecycle.js", tray = "electron/tray.js";
  const moved = new Set([
    "audit-p7-quit-retry", "audit-p7-failed-window-focus", "guard-quit-prevent", "guard-quit-ready",
    "af-electron-quit-unconfirmed-quits", "af-electron-stop-rejection-confirmed",
    "p28-call", "p28-stop-gate", "p28-quit-once", "p28-quit-setter", "p28-relaunch-priority", "p28-relaunch-setter", "p28-session", "p28-final-quit",
    "guard-topbar-close-warn-el-held", "guard-topbar-close-warn-el-asks", "guard-topbar-close-warn-el-timeout-closes", "guard-topbar-close-warn-el-timeout-2s",
    "guard-topbar-close-warn-el-one-timer", "guard-topbar-close-warn-el-answer-close", "guard-topbar-close-warn-el-close-path", "guard-topbar-close-warn-el-approved-once",
    "guard-topbar-close-warn-el-hold-stops-timer", "guard-topbar-close-warn-el-hold-restores", "guard-topbar-close-warn-el-keep", "guard-topbar-close-warn-el-answer-needs-ask",
    "guard-topbar-close-warn-el-quit-asks", "guard-topbar-close-warn-el-app-page-only", "guard-topbar-close-warn-el-session-end",
  ]);
  const fixes = {
    "guard-single-instance-second-instance-wiring": [file, 'app.on("second-instance", () => lifecycle.secondInstance());', ""],
    "guard-single-instance-focus-call": [tray, "  win.focus();", ""],
    "guard-single-instance-restore-call": [tray, "  if (win.isMinimized()) win.restore();", ""],
    "guard-topbar-close-warn-el-held": [lifecycle, "if (win && closeNeedsAsking(win)) { askBeforeClose(win); return; }", ""],
    "guard-topbar-close-warn-el-timeout-2s": [lifecycle, "const CLOSE_ASK_MS = 2_000;", "const CLOSE_ASK_MS = 20_000;"],
    "guard-topbar-close-warn-el-keep": [lifecycle, 'else if (answer === "keep") { clearTimeout(closeAsk.timer); closeAsk = null; quitRequested = false; installerClosing = false; relaunchAfterQuit = false; }', 'else if (answer === "keep") { clearTimeout(closeAsk.timer); quitRequested = false; installerClosing = false; relaunchAfterQuit = false; }'],
    "guard-topbar-close-warn-el-app-page-only": [lifecycle, 'classifyNavigation(win.webContents.getURL(), getOrigin()) === "in-window";', "true;"],
    "guard-topbar-close-warn-el-session-end": [lifecycle, 'win.on("session-end", () => endSession());', ""],
    "p28-call": [lifecycle, "showClosingNoticeUntil(noticeStop);", "void stopped;"],
    "p28-session": [lifecycle, "if (!sessionEnding) showClosingNoticeUntil(noticeStop);", "showClosingNoticeUntil(noticeStop);"],
  };
  if (fixes[name]) return [name, ...fixes[name], ...row.slice(4)];
  if (name === "audit-p7-folder-stop-before-save") return [name, file, from.replace('new Error("Your new folder was saved and the previous session stopped, but folder details could not refresh. Close Command Center and open it again.")', () => "new Error(`Your new folder was saved and the previous session stopped, but folder details could not refresh. ${FULL_QUIT_HINT}`)"), to];
  if (name === "guard-late-server-exit") return [name, file, from.replace("Close and reopen Command Center.", "Choose Quit from the tray menu, then open Command Center again."), to];
  if (!moved.has(name)) return row;
  // Nested function bodies gained one indentation level; single-line targets
  // remain substring matches, while multiline targets need their new whitespace.
  const indent = (text) => ["guard-topbar-close-warn-el-one-timer", "guard-topbar-close-warn-el-close-path"].includes(name) ? text.replace(/^  /gm, "    ") : text;
  return [name, lifecycle, indent(from), indent(to), ...row.slice(4)];
}

export async function runTrayProof(argv) {
  const catalogue = await import("../mutation-proof.mjs");
  const lanes = await import("../sweep/lanes.mjs");
  const runner = await import("../sweep/run.mjs");
  const { acquireLock, releaseLock } = await import("../lock.mjs");
  const { killTracked } = await import("../sweep/proctree.mjs");
  const { parseArgs } = await import("../sweep/main.mjs");
  const root = resolve("."), args = parseArgs(argv, resolve("../audits"));
  assert.deepEqual(args.filters, ["cctray-"], "this adapter runs only the approved tray group");
  assert.equal(args.lanes, 1); assert.equal(args.slots, 1);
  assert.ok(args.baselineFiles?.length, "explicit baseline files required");
  assert.equal(args.resume, null, "run once on one frozen tree");
  const lock = join(root, ".mutation-proof.lock");
  acquireLock(lock);
  let lane;
  const results = [];
  const holdRestore = catalogue.mutations.find(([name]) => name === "guard-topbar-close-warn-el-hold-restores");
  assert.ok(holdRestore, "legacy hold-restores row FOUND");
  const proofRows = [...trayMutations, [...holdRestore.slice(0, 4), "test/electron-shutdown.test.ts"]];
  const hashTree = () => {
    const hash = createHash("sha256");
    const visit = (path) => {
      const info = lstatSync(path);
      assert.equal(info.isSymbolicLink(), false, `source link refused: ${path}`);
      if (info.isDirectory()) for (const name of readdirSync(path).sort()) visit(join(path, name));
      else { hash.update(path); hash.update(readFileSync(path)); }
    };
    for (const path of catalogue.COPIED_PATHS) visit(join(root, path));
    return hash.digest("hex");
  };
  const originalTree = hashTree();
  const out = join(args.out, `proof-${Date.now()}`);
  mkdirSync(out, { recursive: true });
  const execute = async (name, files, red) => {
    const logPath = join(out, `${name}.log`);
    const result = await runner.runTests({ lane, files, red, earlyStop: red, timeoutMs: 180000, concurrency: 1, logPath });
    const sync = lanes.resyncLane(lane);
    assert.deepEqual(sync.tempLeftovers, [], `${name}: cleanup failed`);
    assert.deepEqual(sync.leaked, [], `${name}: test copies leaked`);
    assert.deepEqual(sync.recopied, [], `${name}: tests changed source`);
    // All returned failures are structured assertion messages, never env objects.
    console.log(`${name}: ${result.outcome} (${result.ms} ms)`);
    return result;
  };
  try {
    runner.lowerOwnPriority();
    lane = lanes.createLane(root, catalogue.COPIED_PATHS, 0);
    console.log("Owned tray mutation lane: " + lane.dir + "; TEMP: " + lane.temp);
    assert.equal((await execute("baseline", args.baselineFiles, false)).outcome, "pass", "scoped baseline must pass");
    // A harmless mutation must stay green, proving failures are selective.
    const own = "electron/tray.js", pristineOwn = lanes.readPristine(lane, own);
    lanes.writeVerified(lane, own, pristineOwn.toString() + "\n// harmless mutation control\n");
    const control = await runner.runTests({ lane, files: [unit], red: true, earlyStop: true, timeoutMs: 180000, concurrency: 1, logPath: join(out, "control.log") });
    lanes.writeVerified(lane, own, pristineOwn); lanes.resyncLane(lane);
    assert.equal(control.outcome, "pass", "harmless control must survive");
    for (const [name, file, from, to, catching] of proofRows) {
      const pristine = lanes.readPristine(lane, file).toString("utf8").replaceAll("\r\n", "\n");
      assert.equal(pristine.split(from).length - 1, 1, `FOUND exactly once: ${name}`);
      const mutated = pristine.replace(from, () => to);
      lanes.writeVerified(lane, file, mutated);
      if (catalogue.SYNTAX_CHECKED.has(extname(file))) assert.equal(spawnSync(process.execPath, ["--check", join(lane.dir, file)], { windowsHide: true }).status, 0, `${name}: syntax must remain valid`);
      let red;
      try {
        red = await runner.runTests({ lane, files: [catching], red: true, earlyStop: true, timeoutMs: 180000, concurrency: 1, logPath: join(out, `${name}-red.log`) });
        assert.equal(red.outcome, "assertion", `${name}: requires a real assertion, got ${red.outcome}`);
        assert.ok(red.failures.some((failure) => failure.cause === "ERR_ASSERTION"), `${name}: failed assertion required`);
      } finally { lanes.writeVerified(lane, file, pristine); lanes.resyncLane(lane); }
      const green = await execute(`${name}-restored`, [catching], false);
      assert.equal(green.outcome, "pass", `${name}: restored catching file must pass`);
      const result = { name, file, catching, red, green };
      results.push(result);
      console.log(`${name}: RED AssertionError [ERR_ASSERTION]: ${red.failures.find((f) => f.cause === "ERR_ASSERTION").message}; restored GREEN`);
      writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
    }
    assert.equal(hashTree(), originalTree, "working source unchanged during mutation proof");
    console.log(`${results.length}/${proofRows.length} real assertion RED, restored GREEN; evidence ${out}`);
    return 0;
  } finally {
    if (lane) {
      if (lane.tracked.size) await killTracked(lane.tracked);
      assert.deepEqual(lanes.removeLane(lane).leftovers, [], "all task-owned copies removed");
    }
    releaseLock(lock);
  }
}
