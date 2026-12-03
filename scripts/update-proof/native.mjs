import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { freshFixedCrew } from "../../server/fixed-crew/preferences.ts";
import { builderCli, removeOwnedTree } from "../dist-installer.mjs";
import { cachedInstallerEnv } from "../installer-cache.mjs";
import { captureFixtureProcesses, stopFixtureProcesses } from "../installer-fixtures.mjs";
import { until, untilSettled, describeNotEnded, uninstallStages } from "./wait.mjs";
import { runtimeProofEnv } from "../pack29-runtime-proof.mjs";
import { appendShared, copySource, patchCopy, snapshot, assertUnchanged, hash, cleanupSteps } from "./files.mjs";
import { bootstrapSource } from "./bootstrap.mjs";
import { createFeed } from "./feed.mjs";
import { captureDiagnostics } from "./diagnostics.mjs";
import { startMonitor } from "./monitor.mjs";
import { parseMetadata } from "../update-release/assets.mjs";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
export async function bounded(work, ms, label) {
  let timer;
  try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}: timeout`)), ms); })]); }
  finally { clearTimeout(timer); }
}
export function events(root) {
  if (!existsSync(join(root, "events.jsonl"))) return [];
  const lines = readFileSync(join(root, "events.jsonl"), "utf8").split("\n");
  // An incomplete last append has no authority. Earlier malformed records fail.
  return lines.slice(0, -1).filter(Boolean).map((line) => JSON.parse(line));
}
export async function command(root, pid, action, ms = 120000) {
  const id = randomUUID(), result = join(root, `result-${id}.json`);
  writeFileSync(join(root, `command-${pid}.json`), JSON.stringify({ id, action }), { flag: "wx" });
  await until(() => existsSync(result), `proof ${action}: no bounded result`, ms);
  return JSON.parse(readFileSync(result, "utf8"));
}
function sourcePaths(repo, dir, prefix = dir) {
  return readdirSync(join(repo, dir), { withFileTypes: true }).flatMap((entry) => {
    assert.equal(entry.isSymbolicLink(), false, "repository source link refused");
    return entry.isDirectory() ? sourcePaths(repo, join(dir, entry.name), prefix) : [join(dir, entry.name).replaceAll("\\", "/")];
  });
}
const WORKSPACES = "config/workspaces.json";
// The running server may fill a crew seat that is empty and automatic (its discovery refresh); nothing else may change.
// Compare as data: every project, tab and user-chosen seat identical, and an automatic seat either still empty or filled and still automatic.
export function sameWorkspaces(actualText, expectedText) {
  const actual = JSON.parse(actualText), expected = JSON.parse(expectedText);
  for (const [at, project] of actual.projects.entries()) for (const [index, tab] of project.tabs.entries()) {
    const seats = tab.fixedCrew.preferences, wanted = expected.projects[at]?.tabs[index]?.fixedCrew.preferences ?? {};
    for (const [slot, seat] of Object.entries(seats)) if (seat.source === "auto" && wanted[slot]?.source === "auto" && wanted[slot].assignment === null) seat.assignment = null;
  }
  assert.deepEqual(actual, expected, `preserved saved data: ${WORKSPACES} (only empty automatic seats may be filled)`);
}
export function seedData(data, root) {
  const files = {
    // The exact shape the real server writes (one tab, fixed crew), so its loader keeps it instead of archiving a legacy file.
    [WORKSPACES]: JSON.stringify({ projects: [{ id: "proof", name: "Proof workspace", folder: join(root, "workspace"), tabs: [{ id: "proof", name: "Proof tab", kind: "dev", folder: join(root, "workspace"), setupName: "Fixed crew", crew: [], lookPause: false, steps: [], fixedCrew: freshFixedCrew() }] }] }, null, 2) + "\n",
    "config/client-prefs.json": JSON.stringify({}) + "\n",
    "settings.json": JSON.stringify({ notesVaultPath: null, defaultProjectFolder: join(root, "workspace"), permissionModes: {} }) + "\n",
    "config/first-run.json": JSON.stringify({ version: 1, status: "complete", createdAt: "2026-01-01T00:00:00.000Z" }) + "\n",
    "chats/proof.jsonl": JSON.stringify({ type: "message", tabId: "proof", revision: 1, role: "user", text: "Synthetic preserved chat", at: 1 }) + "\n",
    "config/memory/tab-proof.json": JSON.stringify({ schemaVersion: 1, revision: 0, enabled: true, notes: [], receipt: null, handoverSuppressed: false, pendingCopies: [] }) + "\n",
  };
  for (const folder of ["config/memory", "chats"]) mkdirSync(join(data, folder), { recursive: true });
  for (const [file, bytes] of Object.entries(files)) writeFileSync(join(data, file), bytes);
  const { [WORKSPACES]: workspaces, ...rest } = files;
  return () => {
    for (const [file, bytes] of Object.entries(rest)) assert.equal(readFileSync(join(data, file), "utf8"), bytes, `preserved saved data: ${file}`);
    sameWorkspaces(readFileSync(join(data, WORKSPACES), "utf8"), workspaces);
  };
}

export function nativeProof(root, repo, { feed = createFeed(), monitor: initialMonitor, termination = {} } = {}) {
  const data = join(root, "data"), copy = join(root, "source"), install = join(root, "installed");
  const suffix = randomBytes(6).toString("hex"), name = "cc-update-proof-" + suffix, product = "CC Update Proof " + suffix;
  const id = "com.agents.command-center.proof." + suffix;
  const paths = ["package.json", "package-lock.json", "LICENSE", ...["electron", "server", "public", "build"].flatMap((dir) => sourcePaths(repo, dir))];
  const before = snapshot(repo, paths), outputs = new Map();
  let monitor = initialMonitor, url, current, checkData = () => {}, installed = false, strictMonitor = true, caseStart = 0;
  const env = () => {
    const isolated = runtimeProofEnv(join(root, "temp"), data);
    // This is a real installed launch, not the smoke protocol or Node test mode.
    delete isolated.CC_DATA_DIR;
    return { ...isolated, TMPDIR: join(root, "temp"), ELECTRON_BUILDER_CACHE: join(root, "cache"), ELECTRON_CACHE: join(root, "cache") };
  };
  const spawnOwned = (exe, args, cwd = root, extra = {}, logFile) => {
    const log = logFile ? openSync(logFile, "a") : null;
    const verbatim = args.some((arg) => arg.startsWith("/D=") || arg.startsWith("_?="));
    const child = spawn(exe, args, { cwd, env: { ...env(), ...extra }, windowsHide: true, windowsVerbatimArguments: verbatim,
      ...(verbatim ? { argv0: `"${exe}"` } : {}), stdio: log === null ? "ignore" : ["ignore", log, log] });
    if (log !== null) child.once("close", () => closeSync(log));
    child.once("spawn", () => appendShared(join(root, "seeds"), `${child.pid},${Date.now()}\n`));
    const ended = new Promise((done, reject) => { child.once("error", reject); child.once("close", (code, signal) => done({ code, signal })); });
    return { child, ended };
  };
  const runOwned = async (...args) => {
    const logFile = args[4], run = spawnOwned(...args);
    const result = await bounded(run.ended, 600000, "owned executable");
    // A dead monitor force-ends what it tracks (exit -1): report the monitor's own failure, never that exit.
    if (strictMonitor) monitor?.check();
    const tail = logFile && result.code !== 0 && existsSync(logFile) ? ` | output tail: ${readFileSync(logFile, "utf8").slice(-1500)}` : "";
    assert.deepEqual(result, { code: 0, signal: null }, `owned executable clean exit: ${basename(args[0])}${tail}`);
    return run.child.pid;
  };
  const ready = async (version, previousPid = 0) => {
    await until(() => events(root).some((event) => event.type === "ready" && event.version === version && event.pid !== previousPid), `installed ${version} server readiness`, 90000);
    current = events(root).findLast((event) => event.type === "ready" && event.version === version && event.pid !== previousPid);
    assert.equal((await fetch(current.origin + "/", { signal: AbortSignal.timeout(5000) })).status, 200, "real installed server usable");
    return current;
  };
  const noInstall = () => assert.equal(events(root).some((event) => event.type === "installer-handoff"), false, "failure/no-update never launches installer");
  const terminationReport = () => monitor.report();
  const notEnded = () => monitor.rows().filter((row) => !row.ended || row.windows !== 0);
  // A stuck wait names every unfinished row and keeps a diagnostics folder, so the failure identifies its cause.
  const explainOpen = (label) => () => `${describeNotEnded(monitor.rows(), caseStart)} | diagnostics: ${captureDiagnostics(root, install, label, notEnded())}`;
  const rowsGone = (pids) => {
    const rows = monitor.rows();
    return pids.every((pid) => rows.some((row) => row.pid === pid && row.ended && row.windows === 0));
  };
  // Force-end only live processes the monitor retains, pinned by PID, start time and image first.
  const stopLive = () => {
    if (!monitor) return;
    const live = monitor.child.exitCode === null ? monitor.rows().filter((row) => !row.ended).map((row) => row.pid) : [];
    if (live.length) stopFixtureProcesses(root, captureFixtureProcesses(root, live));
  };
  const uninstall = async (label) => {
    const uninstaller = join(install, `Uninstall ${product}.exe`);
    if (!existsSync(uninstaller)) { assert.equal(existsSync(install), false, "a proof installation must retain its proof uninstaller"); installed = false; return; }
    strictMonitor = false;
    const times = await uninstallStages({
      label, ended: terminationReport, markGone: () => { installed = false; },
      launch: async () => { try { await runOwned(uninstaller, ["/S"]); } finally { strictMonitor = true; } },
      folderGone: () => !existsSync(install),
      explainFolder: () => `diagnostics: ${captureDiagnostics(root, install, "uninstall-timeout", notEnded())}`,
      explainProcesses: explainOpen("uninstall-processes"),
    });
    console.log(`OBSERVED uninstall stage times: launcher exit ${times.launcher} ms, folder gone ${times.folder} ms, processes and windows ended ${times.processes} ms`);
  };
  return {
    async build() {
      assert.equal(process.platform, "win32", "Windows native update proof required");
      assert.match(root.replaceAll("\\", "/"), /^D:\//i, "all proof writes on D:");
      for (const folder of ["temp", "cache", "data", "workspace"]) mkdirSync(join(root, folder));
      const tools = cachedInstallerEnv(); // Missing cache fails before builder can download.
      url = await feed.listen();
      monitor = await startMonitor(root, repo);
      copySource(repo, copy);
      for (const version of ["0.0.101", "0.0.102"]) {
        // Each version starts with the pristine files, so every patch is required exactly once.
        for (const path of ["package.json", "electron/updates/policy.js", "electron/main.js", "build/installer.nsh"]) writeFileSync(join(copy, path), before.get(path));
        patchCopy(copy, { url, id, name, product, version, bootstrap: bootstrapSource(root, data) });
        const output = join(root, version);
        await runOwned(process.execPath, [builderCli, "--projectDir", copy, "--win", "nsis", "--x64", "--publish", "never", "--config.compression=store", "--config.npmRebuild=false", "--config.win.signAndEditExecutable=false", `--config.electronDist=${join(copy, "node_modules/electron/dist")}`, `--config.directories.output=${output}`], copy, { ...tools, CSC_IDENTITY_AUTO_DISCOVERY: "false" }, join(root, `builder-${version}.log`));
        const installer = join(output, `Proof-Setup-${version}.exe`);
        const metadata = readFileSync(join(output, "latest.yml")), parsed = parseMetadata(metadata);
        assert.equal(parsed.version, version, "real generated manifest version");
        assert.equal(parsed.files.length, 1, "one generated installer");
        const asset = parsed.files[0], bytes = readFileSync(installer);
        assert.equal(asset.size, bytes.length); assert.equal(asset.sha512, hash(bytes));
        assert.ok(!asset.url.includes("/") && asset.url.endsWith(".exe"), "generated feed asset is a basename");
        const assets = new Map([["latest.yml", metadata], [asset.url, bytes], [asset.url + ".blockmap", readFileSync(installer + ".blockmap")]]);
        outputs.set(version, { installer, assets, parsed });
      }
      assertUnchanged(repo, before);
    },
    async reset(mode = "normal", version = "0.0.102", baseVersion = "0.0.101") {
      current = null; caseStart = Date.now();
      assert.equal(installed, false, "previous case left a proof installation behind");
      // The previous case's whole process tree (shell, server, helpers, installer) is gone by retained handle before anything new is installed or launched.
      if (monitor) await untilSettled(terminationReport, "previous case processes and windows ended before the next install", termination.timeout ?? 60000, explainOpen("previous-case"), termination.settleMs, termination.pollMs);
      assert.equal(await feed.listen(), url, "reopened feed retains the proof's pinned port");
      writeFileSync(join(root, "events.jsonl"), "");
      if (existsSync(data)) removeOwnedTree(data);
      const cachedUpdate = join(root, "temp", name + "-updater");
      if (existsSync(cachedUpdate)) removeOwnedTree(cachedUpdate);
      mkdirSync(data); checkData = seedData(data, root);
      feed.set(outputs.get(version).assets, mode);
      installed = true;
      await runOwned(outputs.get(baseVersion).installer, ["/S", `/D=${install}`]);
      const exe = join(install, product + ".exe");
      assert.ok(existsSync(join(install, ".cc-nsis-install.ini")), "real NSIS installation marker exists");
      const launched = Date.now();
      spawnOwned(exe, []);
      try { await ready(baseVersion); console.log(`OBSERVED first launch of ${baseVersion} ready after ${Date.now() - launched} ms`); }
      catch (failure) { throw new Error(`${failure.message} | diagnostics: ${captureDiagnostics(root, install, "ready-timeout")}`); }
      assert.equal((await command(root, current.pid, "status")).supported, true, "real installed updater eligible");
    },
    async check() { return command(root, current.pid, "check"); },
    async usable() { assert.equal((await fetch(current.origin + "/", { signal: AbortSignal.timeout(5000) })).status, 200); },
    async downloaded() {
      const status = await command(root, current.pid, "check");
      assert.equal(status.status, "ready"); assert.equal(status.readyVersion, "0.0.102");
      const rows = events(root), found = rows.find((event) => event.type === "update-available"), downloaded = rows.find((event) => event.type === "update-downloaded");
      assert.equal(found?.expectedVersion, "0.0.102"); assert.equal(downloaded?.expectedVersion, "0.0.102");
      assert.ok(downloaded.downloadedFile, "real updater event includes downloaded path");
      assert.equal(hash(readFileSync(downloaded.downloadedFile)), outputs.get("0.0.102").parsed.files[0].sha512, "real downloaded hash matches real manifest");
      console.log("OBSERVED update-available, update-downloaded, ready 0.0.102 and matching SHA-512");
    },
    async upgrade(busy = false) {
      const old = current.pid;
      if (busy) {
        assert.equal((await command(root, old, "busy-start")).pending, true);
        const refused = await command(root, old, "install");
        assert.equal(refused.ok, false); assert.equal(refused.message, "Your work is still running. The update will wait.");
        assert.equal(events(root).some((event) => event.type === "app-exit"), false); noInstall();
        await this.usable();
        await command(root, old, "busy-end");
        console.log("OBSERVED real in-flight upload: busy refusal, no shutdown, old server GET /=200; upload ended");
      }
      const oldPids = monitor.rows().filter((row) => !row.ended).map((row) => row.pid);
      assert.ok(oldPids.includes(old) && oldPids.length >= 2, "old shell and server native handles FOUND before handoff");
      // The renderer may disappear before its IPC response. The real process/event evidence decides success.
      writeFileSync(join(root, `command-${old}.json`), JSON.stringify({ id: randomUUID(), action: "install" }), { flag: "wx" });
      const newer = await ready("0.0.102", old);
      assert.notEqual(newer.pid, old);
      await until(() => rowsGone(oldPids), "all old app/server/renderer processes ended cleanly", 150000);
      const rows = events(root), handoffs = rows.filter((event) => event.type === "installer-handoff");
      assert.equal(handoffs.length, 1); assert.equal(handoffs[0].restart, true);
      const downloaded = rows.find((event) => event.type === "update-downloaded" && event.pid === old);
      const installer = rows.find((event) => event.type === "spawn" && event.pid === old && event.executable === downloaded?.downloadedFile);
      // NSIS can outlive Electron, so its retained native handle is authoritative.
      assert.ok(installer, "actual downloaded installer process spawn observed");
      await until(() => rowsGone([installer.child]), "real installer process exit confirmed", 150000);
      assert.equal(monitor.rows().find((row) => row.pid === installer.child)?.code, 0, "real installer successful exit");
      const oldExit = rows.find((event) => event.type === "app-exit" && event.pid === old);
      assert.equal(oldExit?.code, 0, "old installed shell clean exit");
      const server = rows.find((event) => event.type === "spawn" && event.pid === old && event.executable === join(install, product + ".exe"));
      assert.ok(server, "old real server spawn FOUND");
      const drain = rows.find((event) => event.type === "child-exit" && event.child === server.child);
      assert.equal(drain?.code, 0, "old server drain exit=0"); assert.equal(drain?.signal, null, "old server drain was not signalled");
      checkData();
      console.log(`OBSERVED real installer, old process end, new executable version=${newer.version}, new PID=${newer.pid}, server GET /=200; five saved files byte-identical and one workspace semantically preserved`);
    },
    async ordinaryQuit() {
      const old = current.pid;
      const oldPids = monitor.rows().filter((row) => !row.ended).map((row) => row.pid);
      await command(root, old, "quit-install");
      await until(() => events(root).some((event) => event.type === "installer-handoff"), "ordinary Quit installer handoff", 150000);
      const handoffs = events(root).filter((event) => event.type === "installer-handoff");
      assert.equal(handoffs.length, 1); assert.equal(handoffs[0].restart, false);
      await until(() => rowsGone(oldPids), "ordinary Quit old processes ended", 150000);
      const downloaded = events(root).find((event) => event.type === "update-downloaded" && event.pid === old);
      const installer = events(root).find((event) => event.type === "spawn" && event.pid === old && event.executable === downloaded?.downloadedFile);
      assert.ok(installer, "ordinary Quit actual installer spawn FOUND");
      await until(() => rowsGone([installer.child]), "ordinary Quit installer ended", 150000);
      assert.equal(monitor.rows().find((row) => row.pid === installer.child)?.code, 0);
      await delay(1500);
      assert.equal(events(root).filter((event) => event.type === "app-start").length, 1, "idle Quit leaves app closed");
      spawnOwned(join(install, product + ".exe"), []);
      await ready("0.0.102", old); checkData();
      console.log("OBSERVED ordinary Quit installs without restart; manual newer launch usable; five saved files byte-identical and one workspace semantically preserved");
    },
    async partial() {
      await this.failure(["download-incomplete", "offline"]);
      const partial = feed.requests.find((row) => row.mode === "partial" && row.path.endsWith(".exe"));
      assert.ok(partial, "partial installer request FOUND");
      assert.equal(partial.advertised, outputs.get("0.0.102").parsed.files[0].size);
      assert.ok(partial.flushed > 0 && partial.flushed < partial.advertised, "partial bytes flushed below full advertised length");
      assert.equal(partial.truncated, true, "feed deliberately truncated installer");
    },
    async failure(expected) {
      const status = await this.check();
      assert.ok(expected.includes(status.status), `bounded failure result: ${status.status}`);
      assert.equal(status.readyVersion, null); noInstall();
      assert.equal(events(root).some((event) => event.type === "update-downloaded"), false, "failed download never completes");
      await this.usable(); checkData();
      console.log(`OBSERVED ${status.status}, no ready/installer, old server GET /=200`);
    },
    async noUpdate() {
      const status = await this.check(); assert.equal(status.status, "up-to-date"); assert.equal(status.readyVersion, null);
      assert.ok(events(root).some((event) => event.type === "update-not-available"));
      assert.equal(feed.requests.some((entry) => entry.path.endsWith(".exe")), false); noInstall(); await this.usable();
      console.log(`OBSERVED update-not-available for installed ${current.version}; no installer request, no installation`);
    },
    async offline() { await feed.close(); await this.failure(["offline"]); },
    async endCase(caseFailed = false) {
      // Every step runs even when an earlier one failed; the first failure is the one reported.
      const failures = [], attempt = async (work) => { try { await work(); } catch (failure) { failures.push(failure); } };
      await attempt(async () => {
        if (current && monitor.rows().some((row) => row.pid === current.pid && !row.ended)) {
          await command(root, current.pid, "stop");
          const pid = current.pid;
          try { await until(() => rowsGone([pid]), "installed app shutdown confirmed", 150000); }
          catch (failure) {
            const windows = await command(root, pid, "diag", 15000).then((value) => JSON.stringify(value), (error) => `unavailable: ${error.message}`);
            throw new Error(failure.message + ` | windows=${windows} | pid ${pid} rows=${JSON.stringify(monitor.rows().filter((row) => row.pid === pid))} events=${events(root).slice(-8).map((event) => event.type + ":" + event.pid).join(",")}`);
          }
        }
      });
      // A case that failed before its app was ready (or at all) may still own a live process: end it by retained handle before any uninstall.
      if (failures.length || caseFailed) await attempt(async () => stopLive());
      await attempt(async () => { if (installed) await uninstall("owned proof uninstall removed installation"); });
      // The uninstall's own process wait can fail after the installation is gone: end what lingers by handle so it cannot leak into the next case; that failure stays reported.
      if (failures.length) await attempt(async () => stopLive());
      if (!failures.length) await attempt(async () => {
        await untilSettled(terminationReport, "all case processes and windows ended", termination.timeout ?? 60000, explainOpen("case-end"), termination.settleMs, termination.pollMs);
        checkData(); assertUnchanged(repo, before);
      });
      current = null;
      await cleanupSteps(failures.map((error) => () => { throw error; }));
    },
    async close() {
      const failures = [], attempt = async (work) => { try { await work(); } catch (failure) { failures.push(failure); } };
      await attempt(() => feed.close());
      if (installed) {
        await attempt(async () => stopLive());
        await attempt(async () => uninstall("failure cleanup uninstall confirmed"));
      }
      await attempt(async () => {
        const { rows, resolutions, seeds } = monitor ? await monitor.finish() : { rows: [], resolutions: [], seeds: [] };
        const resolution = (pid, at) => resolutions.find((item) => item.pid === pid && item.at === at);
        const gone = (pid) => rows.some((row) => row.pid === pid && row.ended && row.windows === 0);
        // Every seed is either retained (its native handle ended, no windows) or proven ended before its first look; a reused number is never ours.
        for (const line of seeds) {
          const [pid, at] = line.split(",").map(Number), found = resolution(pid, at);
          assert.ok(found, `owned PID ${pid}: seed resolved`);
          if (found.how === "retained") assert.ok(gone(pid), `owned PID ${pid}: retained end and no windows required`);
          else assert.ok(["ended-unobserved", "pid-reused"].includes(found.how), `owned PID ${pid}: known resolution (${found.how})`);
        }
        for (const row of events(root).filter((row) => row.type === "spawn")) {
          const found = resolution(row.child, row.seed);
          assert.ok(found && (found.how === "retained" ? gone(row.child) : true), `spawned process ${row.child} has confirmed end (${found?.how ?? "unresolved"})`);
        }
        assertUnchanged(repo, before);
        const unobserved = resolutions.filter((item) => item.how !== "retained").length;
        console.log(`OBSERVED cleanup: ${rows.length} retained process handles ended; ${unobserved} short-lived seeded processes ended before their first look (never adopted by number); no owned windows; ${before.size} repository files byte-unchanged; ${events(root).filter((row) => row.type === "close-confirmation").length} in-page close confirmations accepted at shutdown`);
      });
      await cleanupSteps(failures.map((error) => () => { throw error; }));
    },
  };
}
