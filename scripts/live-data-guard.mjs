// File names, sizes and mtimes are guarded. Directory names are recorded, but
// folder mtimes are excluded: a running source server may touch the logs folder.
import { lstatSync, readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { isMain } from "./is-main.mjs";
import { runInPrivateTemp } from "./test-temp-guard.mjs";

export const TEST_ARGUMENTS = ["--import", "./test/crash-catcher-self.ts", "--test", "test/*.test.ts"];

// Everything under these (relative to the data root) is live user data. config/memory is the Memory section's folder (saved handover notes):
// it sits inside config/ already, and is named on its own so removing config from this list can never unprotect it.
export const PROTECTED_LIVE = ["config", "config/memory", "chats", "logs", "settings.json", "backups", "avatars", "scratch", "tasks", "executions"];

export function liveSnapshot(root) {
  const entries = {};
  function walk(file) {
    let info;
    try { info = lstatSync(file, { bigint: true }); } catch (error) { if (error.code === "ENOENT") return; throw error; }
    const name = relative(root, file).replaceAll("\\", "/");
    entries[name] = info.isSymbolicLink() ? { type: "link", size: String(info.size), mtime: String(info.mtimeNs) }
      : info.isDirectory() ? { directory: true } : { size: String(info.size), mtime: String(info.mtimeNs) };
    if (info.isSymbolicLink()) return;
    if (info.isDirectory()) for (const child of readdirSync(file).sort()) walk(join(file, child));
  }
  for (const folder of PROTECTED_LIVE) walk(join(root, folder));
  // Record only root entry identity: never traverse a test copy or a linked target.
  for (const name of readdirSync(root).filter((name) => name.startsWith(".cc-test-") || name.startsWith(".a3-"))) entries[name] = { testTemporary: true };
  return entries;
}

export function compareLive(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
    .filter((name) => JSON.stringify(before[name]) !== JSON.stringify(after[name]));
}

function compareAndDelete(root, snapshot) {
  try {
    const changed = compareLive(JSON.parse(readFileSync(snapshot, "utf8")), liveSnapshot(root));
    if (changed.length) { console.error(`Live data or test temporary entries changed during tests:\n${changed.join("\n")}`); return 1; }
    console.log("Live data unchanged (config, config/memory, chats, logs, settings.json, backups, avatars, scratch, tasks, executions)."); return 0;
  } finally { unlinkSync(snapshot); }
}

export async function guardedRun(root, args) {
  const snapshot = join(tmpdir(), `live-data-${randomUUID()}.json`);
  writeFileSync(snapshot, JSON.stringify(liveSnapshot(root)), { flag: "wx" });
  try {
    // The run gets its own private temp folder; anything it leaves there fails the run (scripts/test-temp-guard.mjs).
    const { code, leakCode } = await runInPrivateTemp(args, root);
    const guardCode = compareAndDelete(root, snapshot);
    return guardCode || code || leakCode;
  } catch (error) {
    try { unlinkSync(snapshot); } catch (cleanup) { if (cleanup.code !== "ENOENT") throw cleanup; }
    throw error;
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2), rootIndex = args.indexOf("--root");
  const root = rootIndex >= 0 ? resolve(args[rootIndex + 1]) : dirname(dirname(fileURLToPath(import.meta.url)));
  const snapshotIndex = args.indexOf("--snapshot"), snapshot = args[snapshotIndex + 1];
  if (args.includes("--before")) {
    if (snapshotIndex < 0 || dirname(resolve(snapshot)) !== resolve(tmpdir())) throw new Error("Snapshot must be a file in os.tmpdir()");
    writeFileSync(snapshot, JSON.stringify(liveSnapshot(root)), { flag: "wx" });
  } else if (args.includes("--after")) {
    if (snapshotIndex < 0 || dirname(resolve(snapshot)) !== resolve(tmpdir())) throw new Error("Snapshot must be a file in os.tmpdir()");
    process.exitCode = compareAndDelete(root, snapshot);
  } else process.exitCode = await guardedRun(root, args.includes("--verify") ? ["scripts/config-guard.mjs"]
    : TEST_ARGUMENTS);
}
