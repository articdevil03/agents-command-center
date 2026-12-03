import test from "node:test";
import assert from "node:assert/strict";
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scratchDir } from "./temp-root.ts";
import { powershell } from "../scripts/installer-fixtures.mjs";
import { COPY_PATHS, appendShared, cleanupSteps, closeBeforeRemoval, assertUnchanged, copyPlain, copySource, hash, inside, patchCopy, removeScratch, replaceOnce, snapshot } from "../scripts/update-proof/files.mjs";
import { createFeed } from "../scripts/update-proof/feed.mjs";
import { bootstrapSource } from "../scripts/update-proof/bootstrap.mjs";
import { validateRows } from "../scripts/update-proof/validate-rows.mjs";
import { until, untilSettled, describeNotEnded, uninstallStages } from "../scripts/update-proof/wait.mjs";
import { readMonitorReport, startMonitor } from "../scripts/update-proof/monitor.mjs";
import { nativeProof, sameWorkspaces, seedData } from "../scripts/update-proof/native.mjs";
import { ChatStore } from "../server/chat-store.ts";
import { validateMemoryFile } from "../server/memory/schema.ts";
import { readPersisted } from "../server/settings/store.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));
const options = { url: "http://127.0.0.1:24681/", id: "com.agents.command-center.proof.abcdef", name: "cc-update-proof-abcdef", product: "CC Update Proof abcdef", version: "0.0.101", bootstrap: "// disposable bootstrap\n" };
function copyFixture() {
  const root = scratchDir("cc-update-helper-"), source = join(root, "source");
  mkdirSync(source);
  for (const folder of ["electron/updates", "build"]) mkdirSync(join(source, folder), { recursive: true });
  for (const file of ["package.json", "electron/updates/policy.js", "electron/main.js", "build/installer.nsh"]) writeFileSync(join(source, file), readFileSync(join(repo, file)));
  return { root, source };
}

test("proof patch requires one target; only disposable identity, local feed and bootstrap change", () => {
  assert.equal(replaceOnce("abc", "b", "$&"), "a$&c", "replacement is literal");
  for (const source of ["missing", "abc abc"]) assert.throws(() => replaceOnce(source, "abc", "new"), { code: "ERR_ASSERTION" });
  assert.throws(() => replaceOnce("abc", "", "new"), { code: "ERR_ASSERTION" });
  const f = copyFixture(), before = snapshot(repo), pkgBefore = JSON.parse(readFileSync(join(f.source, "package.json"), "utf8"));
  const patched = patchCopy(f.source, options);
  assert.equal(patched.version, "0.0.101"); assert.equal(patched.build.appId, options.id);
  assert.deepEqual(patched.dependencies, pkgBefore.dependencies); assert.deepEqual(patched.build.files, pkgBefore.build.files);
  assert.equal(patched.build.nsis.createDesktopShortcut, false); assert.equal(patched.build.nsis.createStartMenuShortcut, false);
  assert.deepEqual(patched.build.publish, { provider: "generic", url: options.url });
  const policy = readFileSync(join(f.source, "electron/updates/policy.js"), "utf8");
  assert.ok(policy.includes(options.url)); assert.ok(policy.includes(options.id));
  assert.ok(readFileSync(join(f.source, "build/installer.nsh"), "utf8").includes(`AppId=${options.id}$`));
  assert.throws(() => patchCopy(f.source, options), { code: "ERR_ASSERTION" }, "already-patched files cannot silently pass");
  for (const patch of [{ url: "https://example.invalid/" }, { url: "http://127.0.0.1:42/private" }, { id: "com.agents.command-center" }, { name: "command-center" }, { product: "Command Center" }, { version: "1.1.0" }]) {
    const fresh = copyFixture(); assert.throws(() => patchCopy(fresh.source, { ...options, ...patch }), { code: "ERR_ASSERTION" });
  }
  assertUnchanged(repo, before);
  const copyBefore = snapshot(f.source);
  writeFileSync(join(f.source, "package.json"), "changed");
  assert.throws(() => assertUnchanged(f.source, copyBefore), { code: "ERR_ASSERTION" }, "changed repository bytes must fail");
  const bootstrap = bootstrapSource(f.root, join(f.root, "data"));
  assert.ok(bootstrap.includes("update-downloaded")); assert.ok(bootstrap.includes("window.cc.updateNow()"));
  assert.ok(bootstrap.includes("win.setPosition(1920,30)"));
});

test("copy selection excludes private state, refuses links, and cleanup requires its exact D: allocation", (t) => {
  const root = scratchDir("cc-update-copy-"), source = join(root, "fixture"), target = join(root, "copy"); mkdirSync(source);
  for (const path of COPY_PATHS) {
    if (path.includes(".")) writeFileSync(join(source, path), "fixture");
    else { mkdirSync(join(source, path)); writeFileSync(join(source, path, "plain.txt"), "plain"); }
  }
  mkdirSync(join(source, "chats")); writeFileSync(join(source, "chats", "private.jsonl"), "must not copy");
  copySource(source, target);
  assert.equal(existsSync(join(target, "chats")), false); assert.equal(existsSync(join(target, "config/.gitkeep")), true);
  assert.equal(readFileSync(join(target, "electron/plain.txt"), "utf8"), "plain");
  assert.equal(inside(root, root), false); assert.equal(inside(root, join(root, "../sibling")), false); assert.equal(inside(root, target), true);
  const original = fs.lstatSync;
  t.mock.method(fs, "lstatSync", () => ({ isSymbolicLink: () => true, isDirectory: () => false, isFile: () => true })); syncBuiltinESMExports();
  try { assert.throws(() => copyPlain(join(root, "absent-link"), join(root, "never-written")), { code: "ERR_ASSERTION" }); }
  finally { fs.lstatSync = original; syncBuiltinESMExports(); }
  const unrelated = join(root, "cc-update-foreign"); mkdirSync(unrelated);
  assert.throws(() => removeScratch(unrelated, source), { code: "ERR_ASSERTION" }, "foreign allocation is never deleted");
  assert.equal(existsSync(unrelated), true);
  // The allocator owns root and has already registered its cleanup.
  removeScratch(root, root); assert.equal(existsSync(root), false);
});

test("patched policy accepts only its local feed and real proof marker; saved fixtures load through real parsers", async () => {
  const f = copyFixture(); patchCopy(f.source, options);
  const policy = await import(pathToFileURL(join(f.source, "electron/updates/policy.js")).href);
  assert.equal(policy.allowedUpdateUrl(options.url + "latest.yml"), true);
  for (const url of ["http://127.0.0.1:24682/latest.yml", "http://example.invalid/latest.yml", "https://127.0.0.1:24681/latest.yml", "http://user:pass@127.0.0.1:24681/latest.yml", options.url + "%2e%2e/private"]) assert.equal(policy.allowedUpdateUrl(url), false);
  const runtime = { platform: "win32", env: {}, execPath: join(f.source, "Proof.exe") };
  assert.equal(policy.updateEligible({ isPackaged: true }, runtime), false);
  writeFileSync(join(f.source, ".cc-nsis-install.ini"), `[CommandCenter]\nAppId=${options.id}\nInstallDir=${f.source}\n`);
  assert.equal(policy.updateEligible({ isPackaged: true }, runtime), true);
  const data = join(f.root, "data"), preserved = seedData(data, f.root);
  const chat = new ChatStore(join(data, "chats"));
  assert.equal(chat.snapshot("proof").messages[0].text, "Synthetic preserved chat");
  assert.equal(validateMemoryFile(JSON.parse(readFileSync(join(data, "config/memory/tab-proof.json"), "utf8"))).schemaVersion, 1);
  assert.equal(readPersisted(join(data, "settings.json")).recovered, false);
  preserved(); writeFileSync(join(data, "chats/proof.jsonl"), "changed");
  assert.throws(preserved, { code: "ERR_ASSERTION" }, "preservation comparison must fail on changed saved bytes");
});

test("feed serves exact bytes, no traversal, tampering, 404, 429, truncated transfer and offline are observable", async () => {
  const feed = createFeed(), installer = Buffer.from("real-shape synthetic installer bytes");
  // Cleanup is registered by try/finally before the first awaited listen.
  try {
    const url = await feed.listen();
    const assets = new Map([["latest.yml", Buffer.from("version: 0.0.102\n")], ["Proof.exe", installer], ["Proof.exe.blockmap", Buffer.from("blockmap")]]);
    feed.set(assets);
    assert.ok(Buffer.from(await (await fetch(url + "Proof.exe")).arrayBuffer()).equals(installer));
    assert.equal((await fetch(url + "../not-an-asset")).status, 404);
    for (const mode of ["404", "429"]) { feed.set(assets, mode); assert.equal((await fetch(url + "latest.yml")).status, Number(mode)); }
    feed.set(assets, "tampered"); assert.notEqual(hash(Buffer.from(await (await fetch(url + "Proof.exe")).arrayBuffer())), hash(installer));
    feed.set(assets, "partial");
    const response = await fetch(url + "Proof.exe");
    assert.equal(Number(response.headers.get("content-length")), installer.length);
    const reader = response.body!.getReader();
    const chunk = await reader.read().catch(() => ({ done: false, value: new Uint8Array(0) }));
    assert.equal(chunk.done, false); assert.ok(chunk.value!.length > 0 && chunk.value!.length < installer.length);
    await assert.rejects(async () => { while (!(await reader.read()).done) {} });
    const partial = feed.requests.find((row) => row.mode === "partial");
    assert.equal(partial?.advertised, installer.length); assert.equal(partial?.flushed, chunk.value!.length); assert.equal(partial?.truncated, true);
    await feed.close(); await assert.rejects(fetch(url + "latest.yml", { signal: AbortSignal.timeout(2000) }));
    assert.equal(await feed.listen(), url, "owned feed can reopen only its original port");
    assert.equal(hash(Buffer.from("abc")), "3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw==");
  } finally { await feed.close(); }
});

test("all update mutation targets and their real catching files are uniquely FOUND", { skip: process.env.CC_MUTATION_PROOF === "1" }, () => {
  const rows = validateRows(repo);
  for (const row of rows) console.log(`${row.name}: FOUND=${row.count} ${row.file} -> ${row.catching}`);
  assert.ok(rows.length >= 40);
});

test("saved workspace comparison allows only an empty automatic seat to be filled", () => {
  const data = join(scratchDir("cc-update-seed-"), "data");
  seedData(data, join(data, ".."));
  const seeded = readFileSync(join(data, "config/workspaces.json"), "utf8"), edit = (change: (workspace: any) => void) => { const value = JSON.parse(seeded); change(value); return JSON.stringify(value); };
  sameWorkspaces(seeded, seeded);
  sameWorkspaces(edit((value) => { value.projects[0].tabs[0].fixedCrew.preferences.leader.assignment = { cli: "claude", model: "sonnet", effort: "high" }; }), seeded);
  assert.throws(() => sameWorkspaces(edit((value) => { value.projects[0].name = "Other"; }), seeded), { code: "ERR_ASSERTION" }, "a changed project must fail");
  assert.throws(() => sameWorkspaces(edit((value) => { value.projects[0].tabs[0].fixedCrew.preferences.leader.source = "user"; }), seeded), { code: "ERR_ASSERTION" }, "a seat turned into a user choice must fail");
  assert.throws(() => sameWorkspaces(edit((value) => { value.projects.push(value.projects[0]); }), seeded), { code: "ERR_ASSERTION" }, "an added project must fail");
  assert.throws(() => sameWorkspaces(edit((value) => { value.projects[0].tabs = []; }), seeded), { code: "ERR_ASSERTION" }, "lost tabs must fail");
});

test("cleanup preserves first failure, attempts all steps and retains scratch after unconfirmed close", async () => {
  const first = new Error("original uninstall failure"), second = new Error("monitor failure"), seen: string[] = [], secondary: Error[] = [];
  await assert.rejects(cleanupSteps([
    () => { seen.push("uninstall"); throw first; },
    () => { seen.push("monitor"); throw second; },
    () => { seen.push("final"); },
  ], (error) => secondary.push(error)), (error) => error === first);
  assert.deepEqual(seen, ["uninstall", "monitor", "final"]); assert.deepEqual(secondary, [second]);
  const root = scratchDir("cc-update-retained-"); writeFileSync(join(root, "tracking"), "evidence");
  let removed = false;
  await assert.rejects(closeBeforeRemoval({ close: async () => { throw first; } }, root, () => { removed = true; }), (error) => error === first);
  assert.equal(removed, false); assert.equal(readFileSync(join(root, "tracking"), "utf8"), "evidence");
  await closeBeforeRemoval({ close: async () => { seen.push("closed"); } }, root, () => { assert.equal(seen.at(-1), "closed"); removed = true; });
  assert.equal(removed, true);
});

test("native close retains the original error and scratch when its monitor also fails", async () => {
  const root = scratchDir("cc-update-close-failure-"); writeFileSync(join(root, "tracking"), "retained");
  const first = new Error("feed close failure"), secondary: string[] = [];
  const proof = nativeProof(root, repo, { feed: { close: async () => { throw first; } }, monitor: { finish: async () => { secondary.push("monitor attempted"); throw new Error("monitor close failure"); } } });
  await assert.rejects(closeBeforeRemoval(proof, root), (error) => error === first);
  assert.deepEqual(secondary, ["monitor attempted"]); assert.equal(readFileSync(join(root, "tracking"), "utf8"), "retained");
});

test("scratch removal clears ReadOnly directories it created and refuses links", (t) => {
  const root = scratchDir("cc-update-readonly-"), shell = join(root, "temp", "Start Menu", "Programs");
  mkdirSync(shell, { recursive: true }); writeFileSync(join(shell, "file.txt"), "x");
  chmodSync(shell, 0o444); chmodSync(join(root, "temp", "Start Menu"), 0o444);
  assert.equal(lstatSync(shell).mode & 0o200, 0, "the fixture directory really is ReadOnly");
  removeScratch(root, root);
  assert.equal(existsSync(root), false, "a ReadOnly shell folder no longer strands the scratch");
  const linked = scratchDir("cc-update-readonly-link-"), outside = scratchDir("cc-update-readonly-outside-");
  try { symlinkSync(outside, join(linked, "link"), "junction"); } catch { t.skip("links unavailable"); return; }
  assert.throws(() => removeScratch(linked, linked), { code: "ERR_ASSERTION" }, "a linked entry is refused, never followed");
  assert.equal(existsSync(outside), true);
});

test("a shared-file sharing violation is retried for a bounded time and then reported", async () => {
  const root = scratchDir("cc-update-append-"), file = join(root, "seeds"); writeFileSync(file, "a\n");
  // A reader that denies writers for 1.5 s, exactly what a plain ReadAllText does to the proof's seeds file.
  const holder = spawn(powershell, ["-NoProfile", "-NonInteractive", "-Command", "$fs=[IO.File]::Open($env:HOLD_FILE,'Open','Read','Read'); Write-Output held; Start-Sleep -Milliseconds 1500; $fs.Dispose()"], { windowsHide: true, env: { SystemRoot: process.env.SystemRoot, HOLD_FILE: file }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((done) => holder.stdout.once("data", done));
  assert.throws(() => appendShared(file, "short\n", 100), { code: "EBUSY" }, "the busy branch is reported when the budget ends");
  appendShared(file, "b\n", 10000);
  await new Promise((done) => holder.once("close", done));
  assert.equal(readFileSync(file, "utf8"), "a\nb\n", "the append landed after the reader released the file");
});

test("the not-ended listing names pid, windows, start, parent, image and which case it belongs to", () => {
  const now = 1_000_000;
  const rows = [
    { pid: 11, ended: true, windows: 0, start: 5000, parent: 1, path: "D:/x/old.exe", handles: [] },
    { pid: 22, ended: false, windows: 0, start: 4000, parent: 7, path: "D:/x/early.exe", handles: [] },
    { pid: 33, ended: true, windows: 2, start: 900_000, parent: 22, name: "uninst.exe", handles: [66, 77] },
  ];
  const text = describeNotEnded(rows, 800_000, now);
  assert.match(text, /^2 of 3 retained rows not finished/);
  assert.match(text, /pid 22 ALIVE windows=0 .*parent=7 image=D:\/x\/early\.exe \(EARLIER case\)/);
  assert.match(text, /pid 33 ended windows=2 handles=\[66,77\] .*parent=22 image=uninst\.exe \(this case\)/);
  assert.doesNotMatch(text, /pid 11/, "a finished window-free row is not listed");
  assert.match(describeNotEnded([rows[0]], 0, now), /^all 1 retained rows ended/);
});

test("a timed wait reports both clocks, its budget and the explanation", async () => {
  await until(() => true, "immediate", 10);
  await assert.rejects(until(() => false, "never true", 120, () => "row 9 stuck"), (error: Error) => /^never true \(budget 120 ms; waited \d+ ms monotonic, \d+ ms wall clock\) \| row 9 stuck$/.test(error.message));
});

test("once the folder is gone the install is marked gone even if the process wait then fails", async () => {
  const seen: string[] = []; let gone = false;
  const base = { label: "case", launch: async () => { seen.push("launched"); }, folderGone: () => true, markGone: () => { seen.push("marked"); gone = true; }, settleMs: 10, budgets: { folder: 100, processes: 120 }, explainProcesses: () => "row 4 alive" };
  await assert.rejects(uninstallStages({ ...base, ended: () => ({ sequence: 1, rows: [{ ended: false, windows: 0 }] }) }), (error: Error) => /case: uninstall processes or windows still alive 120 ms after the folder was removed: .*row 4 alive/.test(error.message));
  assert.deepEqual(seen, ["launched", "marked"]); assert.equal(gone, true, "the installation flag is cleared before the process wait");
  let sequence = 0;
  const times = await uninstallStages({ ...base, ended: () => ({ sequence: ++sequence, rows: [{ ended: true, windows: 0 }] }) });
  assert.ok(times.launcher >= 0 && times.folder >= 0 && times.processes >= 0);
  gone = false; seen.length = 0;
  await assert.rejects(uninstallStages({ ...base, folderGone: () => false, ended: () => true, explainFolder: () => "diag" }), /still present 100 ms after the uninstaller launcher exited 0 .*diag/);
  assert.equal(gone, false, "the install stays marked while its folder is still there");
});

const report = (sequence: number, ended = true, windows = 0) => ({ sequence, rows: [{ pid: 42, ended, windows }] });
test("until accepts the single observed true without a second evaluation", async () => {
  let calls = 0;
  await assert.doesNotReject(until(() => ++calls % 2 === 1, "flips", 100));
  assert.equal(calls, 1, "true is evaluated exactly once");
});

test("settling restarts on a late child or window and returns only after continuous fresh completion", async () => {
  for (const window of [false, true]) {
    let calls = 0, lastOpen = 0;
    const start = performance.now();
    await assert.doesNotReject(untilSettled(() => {
      calls++;
      const open = calls === 2;
      if (open) lastOpen = performance.now();
      return report(calls, window || !open, window && open ? 1 : 0);
    }, "late child", 250, undefined, 30, 5));
    assert.ok(calls > 2, "a transient first true cannot return");
    assert.ok(performance.now() - lastOpen >= 30, "false restarts the full settle window");
    assert.ok(performance.now() - start >= 30);
  }
});

test("settling distinguishes open rows from valid completion that never settles", async () => {
  for (const mode of ["open", "short"]) {
    let calls = 0; const start = performance.now();
    await assert.rejects(untilSettled(() => report(++calls, mode === "short"), "bounded", 35, () => "pid 42", 100, 5),
      (error: any) => error.code === "ERR_ASSERTION" && error.message.includes(mode === "open" ? "budget exhausted while rows were still open" : "never settled") && error.message.includes("pid 42"));
    assert.ok(performance.now() - start < 500, "tiny budget ends promptly");
  }
});

test("invalid and stale monitor reports cannot establish settled completion", async () => {
  const file = join(scratchDir("cc-update-report-"), "report.json");
  assert.equal(readMonitorReport(file), null, "missing report has no authority");
  for (const bytes of ["", "{", "[]", JSON.stringify({ sequence: 0, rows: [] }), JSON.stringify({ sequence: 1, rows: [{ pid: 42 }] })]) {
    writeFileSync(file, bytes);
    assert.equal(readMonitorReport(file), null, "malformed report has no authority");
    await assert.rejects(untilSettled(() => readMonitorReport(file), "invalid", 20, undefined, 5, 2), /never settled/);
  }
  writeFileSync(file, JSON.stringify({ sequence: 1, rows: [] }));
  assert.deepEqual(readMonitorReport(file), { sequence: 1, rows: [] }, "an empty valid envelope parses");
  let advancing = 0;
  await assert.rejects(untilSettled(() => { writeFileSync(file, JSON.stringify({ sequence: ++advancing, rows: [] })); return readMonitorReport(file); }, "empty", 35, undefined, 10, 5), /never settled/);
  writeFileSync(file, JSON.stringify(report(1)));
  assert.deepEqual(readMonitorReport(file), report(1));
  await assert.rejects(untilSettled(() => readMonitorReport(file), "stale", 35, undefined, 10, 5), /never settled/);
  let sequence = 1;
  await assert.doesNotReject(untilSettled(() => { writeFileSync(file, JSON.stringify(report(++sequence))); return readMonitorReport(file); }, "fresh", 150, undefined, 15, 5));
});

test("native reset and endCase wire global termination to the settling wait", () => {
  const source = readFileSync(join(repo, "scripts/update-proof/native.mjs"), "utf8");
  for (const [begin, end, label] of [["async reset(", "async ", "previous case processes and windows ended before the next install"], ["async endCase(", "async close(", "all case processes and windows ended"]]) {
    const at = source.indexOf(begin); assert.ok(at >= 0, begin + " FOUND");
    const stop = source.indexOf(end, at + begin.length); assert.ok(stop > at, "method end FOUND");
    assert.ok(source.slice(at, stop).includes('await untilSettled(terminationReport, "' + label + '"'), label + " uses settling");
  }
});

test("native reset and endCase execute settling before progressing", async () => {
  for (const method of ["reset", "endCase"]) {
    let calls = 0, lastOpen = 0;
    const root = scratchDir("cc-update-termination-"), boundary = new Error("next install boundary");
    const proof = nativeProof(root, repo, {
      monitor: { report: () => { calls++; if (calls === 2) lastOpen = performance.now(); return report(calls, calls !== 2); } },
      feed: { listen: async () => { throw boundary; } }, termination: { timeout: 250, settleMs: 25, pollMs: 5 },
    });
    if (method === "reset") await assert.rejects(proof.reset(), (error) => error === boundary);
    else await assert.doesNotReject(proof.endCase());
    assert.ok(calls > 2, method + " actually polls past transient completion");
    assert.ok(performance.now() - lastOpen >= 25, method + " waits through the restarted settle window");
  }
});

// A stand-in for the PowerShell monitor: writes the ready file (or not) and, once the stop marker appears, writes its final report and closes.
function fakeMonitor(root: string, { ready, final }: { ready: boolean; final: string | null }) {
  return () => {
    const child: any = new EventEmitter(); child.exitCode = null; child.stderr = new EventEmitter();
    if (ready) writeFileSync(join(root, "monitor-ready"), "ready");
    const timer = setInterval(() => {
      if (!existsSync(join(root, "monitor-stop"))) return;
      clearInterval(timer);
      if (final !== null) writeFileSync(join(root, "processes-final.json"), final);
      child.exitCode = 0; child.emit("close", 0);
    }, 5);
    return child;
  };
}
const emptyFinal = JSON.stringify({ sequence: 1, rows: [] });
const budgets = { startMs: 40, seedMs: 40, endMs: 2000 };

test("an empty valid final report never replaces the original start-timeout failure", async () => {
  const root = scratchDir("cc-update-monitor-");
  await assert.rejects(startMonitor(root, repo, { ...budgets, spawn: fakeMonitor(root, { ready: false, final: emptyFinal }) }),
    (error: any) => error.code === "ERR_ASSERTION" && error.message.includes("native monitor start timeout"));
  assert.ok(existsSync(join(root, "monitor-stop")), "cleanup wrote the stop marker");
  assert.ok(existsSync(join(root, "processes-final.json")), "the stand-in closed after the stop marker");
});

test("an empty valid final report never replaces a seed tracking failure", async () => {
  const root = scratchDir("cc-update-monitor-");
  const monitor = await startMonitor(root, repo, { ...budgets, spawn: fakeMonitor(root, { ready: true, final: emptyFinal }) });
  writeFileSync(join(root, "seeds"), "42,1000\n");
  await assert.rejects(monitor.finish(), (error: any) => error.code === "ERR_ASSERTION" && error.message.includes("every owned seed resolved"));
  assert.equal(monitor.child.exitCode, 0, "the stand-in ended");
  assert.ok(existsSync(join(root, "monitor-stop")), "the stop marker was written");
});

test("an empty final report is accepted when nothing failed, and an invalid or missing one is still rejected", async () => {
  for (const [final, accepted] of [[emptyFinal, true], [JSON.stringify({ sequence: 1, rows: [{ pid: 42 }] }), false], ["{", false], [JSON.stringify({ sequence: 0, rows: [] }), false], [null, false]] as const) {
    const root = scratchDir("cc-update-monitor-");
    const monitor = await startMonitor(root, repo, { ...budgets, spawn: fakeMonitor(root, { ready: true, final }) });
    if (accepted) assert.deepEqual((await monitor.finish()).rows, []);
    else await assert.rejects(monitor.finish(), (error: any) => error.code === "ERR_ASSERTION" && error.message.includes("valid final monitor report"));
  }
});
