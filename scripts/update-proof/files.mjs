import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { removeOwnedTree } from "../dist-installer.mjs";

export const hash = (bytes) => createHash("sha512").update(bytes).digest("base64");
export function inside(root, path) {
  const rel = relative(resolve(root), resolve(path));
  return Boolean(rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\"));
}
export function replaceOnce(source, from, to) {
  assert.ok(from && from !== to, "patch must change a nonempty target");
  assert.equal(source.split(from).length - 1, 1, `patch target FOUND exactly once: ${from.split("\n")[0]}`);
  return source.replace(from, () => to);
}
// Enumerate explicitly selected source only. Never copy live state or follow links.
export function copyPlain(from, to) {
  const info = lstatSync(from);
  assert.equal(info.isSymbolicLink(), false, "proof source links refused");
  if (info.isDirectory()) {
    mkdirSync(to);
    for (const name of readdirSync(from)) copyPlain(join(from, name), join(to, name));
  } else { assert.ok(info.isFile(), "plain source file required"); cpSync(from, to, { errorOnExist: true, force: false }); }
}
export const COPY_PATHS = ["electron", "server", "public", "build", "node_modules", "package.json", "package-lock.json", "LICENSE"];
export function copySource(repo, copy) {
  assert.ok(inside(dirname(copy), copy) && !existsSync(copy), "new disposable copy required");
  mkdirSync(copy);
  for (const path of COPY_PATHS) copyPlain(join(repo, path), join(copy, path));
  mkdirSync(join(copy, "config")); writeFileSync(join(copy, "config/.gitkeep"), "");
}
export function snapshot(repo, paths = ["package.json", "electron/updates/policy.js", "electron/main.js", "build/installer.nsh"]) {
  return new Map(paths.map((path) => [path, readFileSync(join(repo, path))]));
}
export function assertUnchanged(repo, before) {
  assert.ok(before.size > 0, "repository byte comparison must cover files");
  for (const [path, bytes] of before) assert.ok(readFileSync(join(repo, path)).equals(bytes), `repository byte-unchanged: ${path}`);
}
// The monitor reads shared files while the proof writes them: a sharing violation is retried for a bounded time, any other error and the last busy one are thrown.
export function appendShared(file, text, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    try { return appendFileSync(file, text); }
    catch (error) { if (!["EBUSY", "EPERM", "EACCES"].includes(error.code) || Date.now() > end) throw error; }
  }
}
// The installer's shell folders (Start Menu, Desktop) are created ReadOnly and cannot be removed that way. Only directories the proof created under its own root, never a link.
export function clearOwnedReadOnly(root, dir = root) {
  const info = lstatSync(dir);
  assert.equal(info.isSymbolicLink(), false, "proof scratch links refused");
  if (!info.isDirectory()) return;
  if (!(info.mode & 0o200)) chmodSync(dir, info.mode | 0o200);
  for (const name of readdirSync(dir)) {
    const entry = join(dir, name);
    assert.ok(inside(root, entry), "proof scratch entry stays inside its root");
    clearOwnedReadOnly(root, entry);
  }
}
export function removeScratch(root, owned) {
  assert.equal(resolve(root), resolve(owned), "cleanup requires the exact allocated root");
  assert.match(resolve(root).replaceAll("\\", "/"), /^D:\/.*\/cc-update-[^/]+$/i, "D: proof scratch required");
  if (existsSync(root)) clearOwnedReadOnly(root);
  removeOwnedTree(root);
  assert.equal(existsSync(root), false, "owned proof scratch removed");
}

export function patchCopy(copy, { url, id, name, product, version, bootstrap }) {
  const parsed = new URL(url);
  assert.equal(parsed.origin, `http://127.0.0.1:${parsed.port}`, "proof feed is owned loopback HTTP only");
  assert.ok(parsed.port && parsed.pathname === "/" && !parsed.search && !parsed.hash, "plain loopback feed required");
  assert.match(id, /^com\.agents\.command-center\.proof\.[a-f0-9]+$/);
  assert.match(name, /^cc-update-proof-[a-f0-9]+$/);
  assert.match(product, /^CC Update Proof [a-f0-9]+$/);
  assert.ok(["0.0.101", "0.0.102"].includes(version), "stable proof version required");
  const file = join(copy, "electron/updates/policy.js");
  let policy = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  const originalFeed = policy.match(/^export const UPDATE_FEED = Object\.freeze\(.*\);$/m)?.[0];
  assert.ok(originalFeed, "fixed destination declaration FOUND");
  policy = replaceOnce(policy, originalFeed, `export const UPDATE_FEED = Object.freeze(${JSON.stringify({ provider: "generic", url })});`);
  policy = replaceOnce(policy, 'id === "com.agents.command-center"', `id === ${JSON.stringify(id)}`);
  // The separate production network guard also pins GitHub. This copy accepts only its owned feed origin.
  const start = "export function allowedUpdateUrl(value) {", end = "\nexport function configureUpdater";
  assert.equal(policy.split(start).length - 1, 1); assert.equal(policy.split(end).length - 1, 1);
  const oldGuard = policy.slice(policy.indexOf(start), policy.indexOf(end));
  policy = replaceOnce(policy, oldGuard, `${start}\n  try { const u = new URL(value); return u.origin === ${JSON.stringify(parsed.origin)} && !u.username && !u.password && !/%2e|%2f|%5c|\\\\/i.test(value); } catch { return false; }\n}\n`);
  writeFileSync(file, policy);
  const main = join(copy, "electron/main.js");
  writeFileSync(main, replaceOnce(readFileSync(main, "utf8").replaceAll("\r\n", "\n"), "new BrowserWindow({\n    ...bounds,", "new BrowserWindow({\n    ...bounds,\n    show: false, x: 1920, y: 30,"));
  const hook = join(copy, "build/installer.nsh");
  writeFileSync(hook, replaceOnce(readFileSync(hook, "utf8"), "AppId=com.agents.command-center$", `AppId=${id}$`));
  const pkgFile = join(copy, "package.json"), pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
  pkg.name = name; pkg.version = version; pkg.main = "electron/update-proof-bootstrap.mjs";
  pkg.build.appId = id; pkg.build.productName = product; pkg.build.publish = { provider: "generic", url };
  Object.assign(pkg.build.nsis, { shortcutName: product, artifactName: "Proof-Setup-${version}.exe", createDesktopShortcut: false, createStartMenuShortcut: false, runAfterFinish: false });
  writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + "\n");
  writeFileSync(join(copy, pkg.main), bootstrap);
  return pkg;
}

// Continue every cleanup, retaining the original failure and secondary evidence.
export async function cleanupSteps(steps, report = (error) => console.error(`cleanup also failed: ${error.message}`)) {
  let first;
  for (const step of steps) {
    try { await step(); } catch (error) { if (first === undefined) first = error; else report(error); }
  }
  if (first !== undefined) throw first;
}
export async function closeBeforeRemoval(proof, root, remove = removeScratch) {
  if (proof) await proof.close();
  remove(root, root);
}
