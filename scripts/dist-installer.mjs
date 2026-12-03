import { assetBytes, digest, metadataFor, parseMetadata, plainBytes, releaseName, retainArtifacts, validateBlockmap, validateBuiltMetadata } from "./update-release/assets.mjs";
import { scanUpdateMetadata } from "./update-release/scan.mjs";
import { execFileSync } from "node:child_process";
import { isMain } from "./is-main.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { FORBIDDEN_PACKAGED_ENTRIES, PATTERN_FILE_NAME, assertConfigClean, fsRefusal, loadPatterns, safeName } from "./export-public/scan.mjs";

export const root = fileURLToPath(new URL("..", import.meta.url));
export const builderCli = createRequire(import.meta.url).resolve("electron-builder/cli.js");
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The private word list this build checks against, loaded the way the exporter loads it (same file, same loader); none on a machine without one.
// An unreadable or invalid list throws the loader's own refusal, which names no path.
export function installerPatterns() {
  // A list the owner named explicitly must load or refuse (the exporter does the same); only the default file may be absent.
  if (process.env.CC_EXPORT_PATTERNS !== undefined) return loadPatterns(resolve(process.env.CC_EXPORT_PATTERNS));
  const file = join(root, PATTERN_FILE_NAME);
  return existsSync(file) ? loadPatterns(file) : [];
}
// The step a failure happened in is always printed (a fixed label), never a path or a raw message.
const tag = (error, step) => { if (error && typeof error === "object" && !error.installerStep) try { error.installerStep = step; } catch { /* frozen error */ } return error; };
export function describeFailure(error) {
  if (error?.exitCode) return error.message;
  if (!error?.path) return error;
  return `installer build stopped in step "${error.installerStep ?? "unknown"}": ${error.code ?? error.name}${error.syscall ? ` during ${error.syscall}` : ""} (details withheld, a raw message can name a packaged file)`;
}
// A path from the packaged or stage tree is printed only through the safe label; if the list cannot be loaded, no name is printed at all.
function labelOf(path, what) {
  try { return safeName(path, 0, installerPatterns(), what); } catch { return `<${what}, name withheld>`; }
}

// Only call for this invocation's uniquely allocated stage or temp tree.
export function removeOwnedTree(dir) {
  if (!existsSync(dir)) return;
  if (lstatSync(dir).isSymbolicLink()) throw new assert.AssertionError({ message: `refusing linked cleanup: ${labelOf(dir, "cleanup folder")}` });
  for (const name of readdirSync(dir)) {
    const entry = join(dir, name), info = lstatSync(entry);
    if (info.isSymbolicLink()) throw new assert.AssertionError({ message: `refusing linked cleanup: ${labelOf(entry, "cleanup entry")}` });
    if (info.isDirectory()) removeOwnedTree(entry);
    else unlinkSync(entry);
  }
  if (readdirSync(dir).length !== 0) throw new assert.AssertionError({ message: `cleanup folder not empty: ${labelOf(dir, "cleanup folder")}` });
  rmdirSync(dir);
}

// No shell. A failed child prevents all later publish operations.
export async function run(command, args, { env = process.env, timeoutMs = 600000, capture = false } = {}) {
  const started = Date.now();
  // NSIS requires the final /D= argument to remain unquoted, even with spaces.
  const verbatim = process.platform === "win32" && args.some((arg) => arg.startsWith("/D=") || arg.startsWith("_?="));
  const child = spawn(command, args, { cwd: root, env, ...(verbatim ? { argv0: `"${command}"` } : {}), windowsVerbatimArguments: verbatim, windowsHide: true, stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"] });
  let output = "", timedOut = false, spawnError;
  child.stdout?.on("data", (s) => { output += s; });
  child.stderr?.on("data", (s) => { output += s; });
  const timer = setTimeout(() => {
    timedOut = true;
    if (process.platform === "win32") {
      // Only the PID owned by this invocation and its descendants.
      const killed = spawnSync(join(process.env.SystemRoot, "System32/taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 10000 });
      if (killed.status !== 0) child.kill();
    } else child.kill("SIGKILL");
  }, timeoutMs);
  child.on("error", (error) => { spawnError = error; });
  const code = await new Promise((done) => child.once("close", done));
  clearTimeout(timer);
  assert.ok(!spawnError && !timedOut && code === 0, `${command} exit=${code} timeout=${timedOut} ${spawnError?.message ?? ""}\n${output}`);
  console.log(`CHECK exit=${code} wall=${((Date.now() - started) / 1000).toFixed(2)}s: ${command} ${args.join(" ")}`);
  return output;
}

export function assertPackageClean(app, patterns = installerPatterns()) {
  let info;
  try { info = lstatSync(app); } catch (error) { throw fsRefusal(error, safeName(app, 0, patterns, "packaged app")); }
  assert.ok(info.isDirectory(), `packaged app missing: ${safeName(app, 0, patterns, "packaged app")}`);
  for (const entry of FORBIDDEN_PACKAGED_ENTRIES) assert.equal(existsSync(join(app, entry)), false, `private packaged entry: ${entry}`);
  assertConfigClean(app, patterns);
  let names;
  try { names = readdirSync(app).sort(); } catch (error) { throw fsRefusal(error, "the packaged app folder"); }
  console.log(`resources/app top level: ${JSON.stringify(names.map((name, position) => safeName(name, position, patterns, "entry")))}`);
  return names;
}

export async function scanPackaged(app) {
  assertPackageClean(app);
  const patterns = resolve(process.env.CC_EXPORT_PATTERNS ?? join(root, ".leak-patterns.local"));
  if (!existsSync(patterns)) {
    if (process.env.CC_EXPORT_PATTERNS !== undefined) throw new Error("CC_EXPORT_PATTERNS file is missing");
    console.log("leak scan skipped: no private word list on this machine (only the owner's release build runs it)");
    return;
  }
  console.log("leak scan running: packaged resources/app");
  await run(process.execPath, [join(root, "scripts/export-public.mjs"), "--scan-packaged", app]);
}

export function assertRuntimeProofRecord(file, artifact, runId, startedAt) {
  const fail = () => { throw new Error("Installer was not published because its runtime check has no valid success record."); };
  let record;
  try { record = JSON.parse(readFileSync(file, "utf8")); } catch { fail(); }
  if (record?.proof !== "pack29-runtime" || record.runId !== runId
    || record.artifactSha256 !== sha256(readFileSync(artifact))
    || !Number.isSafeInteger(record.checksRun) || record.checksRun < 1
    || !Number.isSafeInteger(record.startedAt) || !Number.isSafeInteger(record.endedAt)
    || record.startedAt < startedAt || record.endedAt < record.startedAt || record.endedAt > Date.now()) fail();
  return record;
}

export async function buildInstaller() {
  const dist = resolve(process.env.CC_INSTALLER_DIST ?? join(root, "dist"));
  mkdirSync(dist, { recursive: true });
  const lock = join(dist, ".dist-installer.lock");
  // ponytail: exclusive lock never steals an ambiguous or stale PID. Remove a confirmed stale lock manually.
  let step = "lock", stage, published = false;
  try { writeFileSync(lock, JSON.stringify({ pid: process.pid, started: Date.now() }), { flag: "wx" }); }
  catch (error) {
    if (error?.code === "EEXIST") throw Object.assign(new Error("an installer build lock already exists (dist/.dist-installer.lock); remove it only if no build is running"), { exitCode: 2 });
    throw tag(error, step);
  }
  try {
    step = "stage app";
    stage = mkdtempSync(join(dist, "installer-stage-"));
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const artifact = `Command Center Setup ${pkg.version}.exe`;
    const env = { ...process.env, CC_INSTALLER_STAGE: stage, CC_INSTALLER_ARTIFACT: artifact, CSC_IDENTITY_AUTO_DISCOVERY: "false" };
    const builder = process.env.CC_INSTALLER_BUILDER ?? builderCli;
    await run(process.execPath, [builder, "--publish", "never", "--win", "nsis", "--x64", `--config.directories.output=${stage}`], { env });
    const exe = join(stage, "win-unpacked/Command Center.exe");
    const candidate = join(stage, artifact);
    const successRecord = join(stage, "runtime-proof-success.json");
    const runId = randomUUID(), proofStartedAt = Date.now();
    Object.assign(env, { CC_RUNTIME_PROOF_RECORD: successRecord, CC_RUNTIME_PROOF_ARTIFACT: candidate, CC_RUNTIME_PROOF_RUN_ID: runId });
    const proof = process.env.CC_INSTALLER_PROOF ?? join(root, "scripts/pack29-runtime-proof.mjs");
    await run(process.execPath, [proof, "--electron", exe], { env });
    step = "scan";
    assertPackageClean(join(stage, "win-unpacked/resources/app"));
    await scanPackaged(join(stage, "win-unpacked/resources/app"));
    assertRuntimeProofRecord(successRecord, candidate, runId, proofStartedAt);
    step = "validate update artifacts";
    const installer = plainBytes(candidate), blockmap = plainBytes(candidate + ".blockmap");
    validateBuiltMetadata(parseMetadata(plainBytes(join(stage, "latest.yml"))), pkg, artifact, installer);
    validateBlockmap(blockmap, installer.length);
    const metadataFiles = scanUpdateMetadata(join(stage, "win-unpacked/resources"), stage, installerPatterns());
    const proofRecord = JSON.parse(readFileSync(successRecord, "utf8"));
    const name = releaseName(pkg.version), safeMetadata = Buffer.from(JSON.stringify(metadataFor(pkg.version, name, installer), null, 2) + "\n");
    const assets = { [name]: installer, [name + ".sha256"]: Buffer.from(`${sha256(installer)}  ${name}\n`), [name + ".blockmap"]: blockmap, "latest.yml": safeMetadata };
    const { scanFiles } = await import("./export-public/scan.mjs");
    if (scanFiles(Object.entries(assets).filter(([path]) => !path.endsWith(".exe")).map(([path, bytes]) => ({ path, bytes })), installerPatterns()).size) throw new Error("Release metadata scan failed.");
    let sourceCommit = null, sourceClean = false;
    try { sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim(); sourceClean = !execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim(); } catch { /* Publication refuses a build without a source commit. */ }
    const scanRequired = existsSync(resolve(process.env.CC_EXPORT_PATTERNS ?? join(root, PATTERN_FILE_NAME)));
    const receipt = { version: pkg.version, sourceCommit, sourceClean, proof: proofRecord, scan: { clean: scanRequired, metadataFiles },
      assets: Object.fromEntries(Object.entries(assets).map(([path, bytes]) => [path, digest(bytes)])) };
    step = "publish";
    const hash = sha256(installer);
    const output = join(dist, "installers");
    mkdirSync(output, { recursive: true });
    const destination = join(output, artifact);
    try { retainArtifacts(output, artifact, pkg.version, installer, blockmap, receipt); }
    catch (error) {
      if (error?.syscall && !error.exitCode) throw Object.assign(new Error(`publishing the installer failed (${error.code ?? error.name})`), { exitCode: 2, cause: error });
      throw error;
    }
    assetBytes(output, pkg.version);
    published = true;
    console.log(`SHA-256 ${hash}\nInstaller: ${destination}`);
    return destination;
  } catch (error) { throw tag(error, step); }
  finally {
    try {
      if (stage) {
        try { removeOwnedTree(stage); }
        catch (error) {
          if (!published) throw tag(error, "cleanup");
          console.warn(`warning: could not remove the stage folder ${stage}: ${error?.path ? `${error.code ?? error.name} (details withheld, a raw filesystem message names a packaged file)` : error.message}`);
        }
      }
    }
    finally { try { unlinkSync(lock); } catch (error) { throw tag(error, "cleanup"); } }
  }
}

if (isMain(import.meta.url)) {
  if (process.argv.includes("--help")) { console.log("Usage: node scripts/dist-installer.mjs"); process.exit(0); }
  // A refusal prints its own safe message; a raw filesystem error names a path, so only its code is printed.
  buildInstaller().catch((error) => { console.error(describeFailure(error)); process.exitCode = 1; });
}
