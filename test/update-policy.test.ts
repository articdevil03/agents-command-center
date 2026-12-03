import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { scratchDir } from "./temp-root.ts";
import { updateEligible, allowedUpdateUrl, configureUpdater, verifyInstaller, updateFailure } from "../electron/updates/policy.js";
import { updateSettings, updateLog, noticedUpdateVersions } from "../electron/updates/settings.js";

test("positive NSIS identity is required before any updater import", () => {
  const dir = scratchDir();
  const runtime = { platform: "win32", execPath: join(dir, "Command Center.exe"), env: {} };
  const app = { isPackaged: true };
  assert.equal(updateEligible(app, runtime), false);
  const marker = join(dir, ".cc-nsis-install.ini");
  writeFileSync(marker, `[CommandCenter]\nAppId=com.agents.command-center\nInstallDir=${dir}\n`);
  assert.equal(updateEligible(app, runtime), true);
  writeFileSync(marker, Buffer.from(`\uFEFF[CommandCenter]\r\nAppId=com.agents.command-center\r\nInstallDir=${dir}\r\n`, "utf16le"));
  assert.equal(updateEligible(app, runtime), true, "the NSIS Unicode marker is accepted");
  assert.equal(updateEligible({ isPackaged: false }, runtime), false);
  assert.equal(updateEligible(app, { ...runtime, platform: "linux" }), false);
  assert.equal(updateEligible(app, runtime, true), false);
  for (const key of ["NODE_TEST_CONTEXT", "CC_TEST_FORCE_PACKAGED", "PORTABLE_EXECUTABLE_FILE", "PORTABLE_EXECUTABLE_DIR", "CC_SMOKE_READY_FILE"]) assert.equal(updateEligible(app, { ...runtime, env: { [key]: "1" } }), false, key);
  writeFileSync(marker, `[CommandCenter]\nAppId=other\nInstallDir=${dir}\n`);
  assert.equal(updateEligible(app, runtime), false);
  writeFileSync(marker, "[CommandCenter]\nAppId=com.agents.command-center\nInstallDir=D:/elsewhere\n");
  assert.equal(updateEligible(app, runtime), false);
});

test("fixed destination and HTTPS redirect allow-list cannot enable downgrades", () => {
  const updater: any = { setFeedURL(value) { this.feed = value; }, set channel(value) { this.selected = value; this.allowDowngrade = true; } };
  configureUpdater(updater, true);
  assert.equal(updater.feed.owner, "articdevil03");
  assert.equal(updater.feed.repo, "agents-command-center");
  assert.equal(updater.selected, "latest");
  assert.equal(updater.allowDowngrade, false);
  assert.equal(updater.allowPrerelease, false);
  assert.equal(updater.disableWebInstaller, true);
  assert.equal(updater.disableDifferentialDownload, true);
  assert.equal(updater.autoInstallOnAppQuit, false);
  for (const url of ["http://github.com/articdevil03/agents-command-center/releases/latest", "https://github.com/other/repo/releases/latest", "https://evil.example/a", "https://user:pass@github.com/articdevil03/agents-command-center/releases/a", "https://github.com:444/articdevil03/agents-command-center/releases/a", "https://github.com/articdevil03/agents-command-center/releases/%2e%2e/a"]) assert.equal(allowedUpdateUrl(url), false, url);
  assert.equal(allowedUpdateUrl("https://github.com/articdevil03/agents-command-center/releases/latest"), true);
  assert.equal(allowedUpdateUrl("https://github.com/articdevil03/agents-command-center/releases.atom"), true);
  assert.equal(allowedUpdateUrl("https://release-assets.githubusercontent.com/asset?signature=private%2Fencoded%2Bvalue"), true);
});

test("preference defaults on, persists off, preserves unreadable bytes and logs only safe fields", () => {
  const dir = scratchDir();
  assert.equal(updateSettings(dir).get(), true);
  assert.equal(updateSettings(dir).set(false), true);
  assert.equal(updateSettings(dir).get(), false);
  const file = join(dir, "automatic-updates.json");
  writeFileSync(file, "unreadable");
  const settings = updateSettings(dir);
  assert.equal(settings.get(), false);
  assert.equal(settings.set(true), false);
  assert.equal(readFileSync(file, "utf8"), "unreadable");
  updateLog(dir, "check", "1.1.0", "offline", { code: "ECONNRESET", message: "secret D:/private https://host/?signature=secret" });
  const log = readFileSync(join(dir, "updates.log"), "utf8");
  assert.equal(log.includes("secret"), false);
  assert.equal(log.includes("D:/"), false);
  assert.equal(JSON.parse(log).code, "ECONNRESET");
  updateLog(dir, "notice", "1.2.0", "shown");
  assert.deepEqual([...noticedUpdateVersions(dir)], ["1.2.0"]);
});

test("cached installer is freshly hashed and incomplete bytes never pass", async () => {
  const dir = scratchDir(), file = join(dir, "update.exe");
  writeFileSync(file, "valid installer");
  const info = { version: "1.2.0", files: [{ url: "update.exe", size: 15, sha512: createHash("sha512").update("valid installer").digest("base64") }] };
  assert.equal(await verifyInstaller(file, info), true);
  writeFileSync(file, "evil installer!");
  assert.equal(await verifyInstaller(file, info), false);
  writeFileSync(file, "partial");
  assert.equal(await verifyInstaller(file, info), false);
  assert.equal(await verifyInstaller(file, { ...info, version: "1.2.0-beta" }), false);
  for (const [error, result] of [[{ code: "ENOTFOUND" }, "offline"], [{ statusCode: 429 }, "rate-limited"], [{ statusCode: 404 }, "metadata-missing"], [{ code: "ERR_UPDATER_CHECKSUM_MISMATCH" }, "integrity-failed"], [{ code: "ENOSPC" }, "download-incomplete"]]) assert.equal(updateFailure(error), result);
});

test("Chromium offline errors are precise in code and message forms", () => {
  for (const code of ["ERR_CONNECTION_REFUSED", "ERR_NAME_NOT_RESOLVED", "ERR_INTERNET_DISCONNECTED", "ERR_NETWORK_CHANGED"]) {
    assert.equal(updateFailure({ code }), "offline", code);
    assert.equal(updateFailure({ message: `net::${code}` }), "offline", code);
  }
  for (const code of ["ERR_CONNECTION_CLOSED", "ERR_CONNECTION_ABORTED", "ENOSPC"]) assert.equal(updateFailure({ code }), "download-incomplete", code);
});
