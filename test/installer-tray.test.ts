import test, { before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { captureFixtureProcesses, compileFixture, fakeWork, scriptRun } from "../scripts/installer-fixtures.mjs";
import { scratchDir } from "./temp-root.ts";
import { cachedInstallerEnv } from "../scripts/installer-cache.mjs";

// Allocated with its link-refusing cleanup registered at once, before any awaited setup.
const root = scratchDir("cc-tray-native-");
let binary: string;
const processScript = process.env.CC_P9_PROCESS_SOURCE ?? "build/installer-process.ps1";
before(() => {
  console.log("Owned tray test scratch: " + root);
  binary = compileFixture(root);
});

for (const mode of ["tray-graceful", "tray-refuse", "tray-failed"]) test(`cctray hidden native ${mode}`, async () => {
  const install = join(root, mode), work = await fakeWork(binary, install, join(root, mode + "-work"), mode);
  try {
    const original = readFileSync(work.exe);
    const result = scriptRun(processScript, { CC_INSTALL_DIR: install, CC_INSTALL_EXE: "cc-p9-fabricated.exe" }, ["-TimeoutMs", mode === "tray-refuse" ? "3000" : "60000", "-Verbose"]);
    assert.equal(result.status, mode === "tray-graceful" ? 0 : 4, result.stdout + result.stderr);
    assert.equal(readFileSync(join(work.root, "native-requested"), "utf8"), "quit message", "hidden window received distinct native Quit");
    if (mode === "tray-refuse") {
      assert.equal(existsSync(join(work.root, "drained")), false);
      assert.doesNotThrow(() => process.kill(work.pids[0], 0));
    } else assert.equal(readFileSync(join(work.root, "drained"), "utf8"), "drained");
    assert.deepEqual(readFileSync(work.exe), original, "test never replaces old bytes");
  } finally { await work.stop(); }
});

test("cctray hidden sibling receives no request", async () => {
  const install = join(root, "target"), work = await fakeWork(binary, install + "2", join(root, "sibling-work"), "tray-refuse");
  try {
    const result = scriptRun(processScript, { CC_INSTALL_DIR: install, CC_INSTALL_EXE: "cc-p9-fabricated.exe" }, ["-TimeoutMs", "3000"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(existsSync(join(work.root, "native-requested")), false, "sibling must not receive native message");
    assert.equal(existsSync(join(work.root, "requested")), false);
  } finally { await work.stop(); }
});

// Compile a disposable harness, not the application installer. Both sections call
// the unchanged production macro. Its only post-check operation is a D: marker.
test("cctray install and uninstall custom hooks gate hidden closure", async (t) => {
  let tools;
  try { tools = cachedInstallerEnv(); }
  catch (error) {
    if (["EPERM", "EACCES", "ENOENT"].includes(error.code)) {
      t.skip("NOT RUN: cached NSIS tools unavailable in this sandbox"); return;
    }
    throw error;
  }
  for (const section of ["install", "uninstall"]) {
    for (const mode of ["tray-graceful", "tray-refuse", "tray-failed"]) {
      const label = section + "-" + mode, install = join(root, label);
      const work = await fakeWork(binary, install, join(root, label + "-work"), mode);
      try {
        const original = readFileSync(work.exe), marker = join(work.root, "post-check");
        const setup = join(root, label + ".exe"), script = join(root, label + ".nsi");
        const uninstaller = join(root, label + "-un.exe");
        const resources = join(root, label + "-resources"); mkdirSync(resources);
        writeFileSync(join(resources, "installer-lifecycle.nsh"), readFileSync("build/installer-lifecycle.nsh"));
        const diagnostics = join(work.root, "helper-log").replaceAll("'", "''");
        // Same production helper with a short test-only deadline and verbose capture.
        const productionHelper = readFileSync(processScript, "utf8");
        const deadline = "param([int]$TimeoutMs = 140000)";
        assert.equal(productionHelper.split(deadline).length - 1, 1, "test deadline target FOUND exactly once");
        const helper = productionHelper.replace(deadline, "param([int]$TimeoutMs = 3000)");
        assert.notEqual(helper, productionHelper, "test deadline was shortened to 3000 ms");
        writeFileSync(join(resources, "installer-process.ps1"), helper.replace("$ErrorActionPreference = 'Stop'", "$ErrorActionPreference = 'Stop'\nfunction Write-Verbose($Message) { [IO.File]::AppendAllText('" + diagnostics + "', $Message + [Environment]::NewLine) }"));
        writeFileSync(script, `Unicode true
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!define BUILD_RESOURCES_DIR "${resources}"
!define APP_EXECUTABLE_FILENAME "cc-p9-fabricated.exe"
!macro ccSetupDetail message
  DetailPrint "\${message}"
!macroend
!include "${resources}\\installer-lifecycle.nsh"
Name "Disposable tray check"
OutFile "${setup}"
RequestExecutionLevel user
SilentInstall silent
SilentUnInstall silent
Section
  StrCpy $INSTDIR "${install}"
${section === "uninstall" ? `  WriteUninstaller "${uninstaller}"` : `  !insertmacro customCheckAppRunning
  FileOpen $0 "${marker}" w
  FileWrite $0 "allowed"
  FileClose $0`}
SectionEnd
Section "Uninstall"
  StrCpy $INSTDIR "${install}"
  !insertmacro customCheckAppRunning
  FileOpen $0 "${marker}" w
  FileWrite $0 "allowed"
  FileClose $0
SectionEnd
`);
        const compile = spawnSync(join(tools.ELECTRON_BUILDER_NSIS_DIR, "Bin/makensis.exe"), ["/V2", script], { encoding: "utf8", windowsHide: true, timeout: 30000 });
        assert.equal(compile.status, 0, compile.stdout + compile.stderr);
        let target = setup;
        if (section === "uninstall") {
          const generate = spawnSync(setup, ["/S"], { windowsHide: true, timeout: 30000 });
          assert.equal(generate.status, 0); target = uninstaller;
        }
        // The helper uses a test-only 3 second budget. Refusal returns at its
        // own deadline; the fixture is still owned and stopped in finally.
        const result = spawnSync(target, ["/S", ...(section === "uninstall" ? [`_?=${install}`] : [])], { windowsHide: true, timeout: 170000 });
        assert.equal(result.status, mode === "tray-graceful" ? 0 : 4, label + ": custom hook exit contract: " + (existsSync(join(work.root, "helper-log")) ? readFileSync(join(work.root, "helper-log"), "utf8") : "no helper log"));
        assert.equal(existsSync(marker), mode === "tray-graceful", "unsafe closure must not reach post-check sentinel");
        assert.deepEqual(readFileSync(work.exe), original);
      } finally { await work.stop(); }
    }
  }
});


test("cctray fixture startup failure leaves no owned server behind", async () => {
  const install = join(root, "startup-failure"), workRoot = join(root, "startup-failure-work");
  await assert.rejects(fakeWork(binary, install, workRoot, "startup-failure", undefined, 2000), /fabricated shell and server ready/);
  assert.ok(existsSync(join(workRoot, "server.pid")), "startup-failure control really spawned its server");
  const serverPid = Number(readFileSync(join(workRoot, "server.pid"), "utf8"));
  assert.deepEqual(captureFixtureProcesses(workRoot, [serverPid]), [], "startup failure cleanup confirmed the owned server exited");
});
