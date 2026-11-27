import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync, unlinkSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeFileSynced, replaceFile } from "../safe-file.ts";
import { resolveOwnedRoot, assertOwnedPath } from "../owned-path.js";
import type { ProcInfo, TreeDeps } from "./process-tree.ts";

export type RunIdentity = { runId: string; tabId: string; taskId: string | null };
// rootExitedAt is an observed exit of the owned ChildProcess handle. A short
// root may exit before the first OS snapshot; its PID is never killed without
// rootCreated, but its witnessed exit plus a fresh descendant sweep can settle it.
export type ProcessRecord = { pid: number; rootCreated: number | null; known: Array<[number, number]>; rootExitedAt?: number; run?: RunIdentity };
export type EndReceipt = { version: 1; run: RunIdentity; tree: ProcessRecord; confirmedAt: string; processEnded: true };
export type OwnerRelease = { version: 1; run: RunIdentity; ownerSessionId: string; reason: string; releasedAt: string; processEnded: false; policyRevision?: number };
export type RecoveryDeps = Pick<TreeDeps, "list" | "kill">;
const roots = new Map<string, ReturnType<typeof resolveOwnedRoot>>();
function refuseLinks(file: string, dir: string): void {
  const key = resolve(dir);
  let root = roots.get(key);
  if (!root) { root = resolveOwnedRoot(key, { allowRootLink: true }); roots.set(key, root); }
  assertOwnedPath(root, file, { allowMissingLeaf: true });
}
// No import-time data-root reads: process tracking is also imported before
// configuration initialization. Flush first, rename second, then remove only
// this publication's uniquely named temporary file.
function publishRecord(dir: string, path: string, value: unknown): void {
  mkdirSync(dir, { recursive: true });
  const temporary = join(dir, `.receipt-${randomUUID()}.tmp`);
  try { writeFileSynced(temporary, JSON.stringify(value) + "\n"); replaceFile(temporary, path); }
  finally { try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } }
}
export function sameRun(a: RunIdentity, b: RunIdentity): boolean {
  return a.runId === b.runId && a.tabId === b.tabId && a.taskId === b.taskId;
}
export function validateRun(run: RunIdentity): void {
  for (const value of [run?.runId, run?.tabId, ...(run?.taskId === null ? [] : [run?.taskId])]) {
    if (typeof value !== "string" || !/^[A-Za-z0-9._-]{1,200}$/.test(value)) throw new Error("Invalid process run identity");
  }
}
export function validRecord(tree: ProcessRecord): boolean {
  return Number.isSafeInteger(tree?.pid) && tree.pid > 0
    && (tree.rootCreated === null || Number.isSafeInteger(tree.rootCreated) && tree.rootCreated > 0)
    && (tree.rootExitedAt === undefined || Number.isSafeInteger(tree.rootExitedAt) && tree.rootExitedAt > 0)
    && Array.isArray(tree.known) && tree.known.every((pair) => Array.isArray(pair) && pair.length === 2
      && pair.every((n) => Number.isSafeInteger(n) && n > 0));
}
export function recoveryPath(dir: string, run: RunIdentity, kind = "end"): string {
  validateRun(run);
  const key = createHash("sha256").update(JSON.stringify([run.runId, run.tabId, run.taskId])).digest("hex");
  const path = join(dir, `.run-${kind}-${key}.json`);
  refuseLinks(path, dir);
  return path;
}
export function publishEndReceipt(dir: string, tree: ProcessRecord): EndReceipt {
  if (!tree.run || !validRecord(tree) || tree.rootCreated === null && !Number.isSafeInteger(tree.rootExitedAt)) throw new Error("Cannot confirm an unidentified process tree");
  validateRun(tree.run);
  const receipt: EndReceipt = { version: 1, run: tree.run, tree: structuredClone(tree), confirmedAt: new Date().toISOString(), processEnded: true };
  publishRecord(dir, recoveryPath(dir, tree.run), receipt);
  return receipt;
}
export function readEndReceipt(dir: string, run: RunIdentity): EndReceipt | null {
  try {
    const receipt: EndReceipt = JSON.parse(readFileSync(recoveryPath(dir, run), "utf8"));
    if (receipt.version !== 1 || receipt.processEnded !== true || !receipt.run || !sameRun(receipt.run, run)
      || !validRecord(receipt.tree) || receipt.tree.rootCreated === null && !Number.isSafeInteger(receipt.tree.rootExitedAt) || !receipt.tree.run || !sameRun(receipt.tree.run, run)
      || !Number.isFinite(Date.parse(receipt.confirmedAt))) return null;
    return receipt;
  } catch { return null; }
}
export function processRecords(dir: string, run: RunIdentity): ProcessRecord[] {
  validateRun(run);
  let names: string[];
  try { names = readdirSync(dir).filter((name) => /^\.children-\d+\.json$/.test(name)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const records: ProcessRecord[] = [];
  for (const name of names) {
    const path = join(dir, name); refuseLinks(path, dir);
    const body = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(body.roots)) throw new Error("Unreadable process registry");
    for (const record of body.roots) if (record.run && sameRun(record.run, run)) {
      if (!validRecord(record)) throw new Error("Invalid process registry identity");
      records.push(record);
    }
  }
  return records;
}
export function treeState(tree: ProcessRecord, list: ProcInfo[]): "unknown" | "running" | "ended" {
  if (!validRecord(tree) || tree.rootCreated === null && !Number.isSafeInteger(tree.rootExitedAt)) return "unknown";
  const identities = [...(tree.rootCreated === null ? [] : [[tree.pid, tree.rootCreated]]), ...tree.known];
  if (list.some((p) => p.created <= 0 && identities.some(([pid]) => pid === p.pid || pid === p.ppid))) return "unknown";
  return identities.some(([pid, created]) => list.some((p) => p.pid === pid && p.created === created)) ? "running" : "ended";
}
// Each kill gets a fresh identity check. A successful kill request alone is never a receipt.
export async function stopRecordedTree(tree: ProcessRecord, deps: RecoveryDeps): Promise<boolean> {
  if (!validRecord(tree) || tree.rootCreated === null && !Number.isSafeInteger(tree.rootExitedAt)) return false;
  const identities = [...tree.known, ...(tree.rootCreated === null ? [] : [[tree.pid, tree.rootCreated]])];
  for (const [pid, created] of identities) {
    const list = await deps.list();
    if (!list || treeState(tree, list) === "unknown") return false;
    if (list.some((p) => p.pid === pid && p.created === created) && !await deps.kill(pid)) return false;
  }
  const after = await deps.list();
  return after !== null && treeState(tree, after) === "ended";
}
export function publishOwnerRelease(dir: string, run: RunIdentity, ownerSessionId: string, reason: string, policyRevision?: number): OwnerRelease {
  validateRun(run);
  if (!/^[A-Za-z0-9._-]{1,200}$/.test(ownerSessionId) || !reason.trim() || reason.length > 4000) throw new Error("Owner identity and release reason required");
  const record: OwnerRelease = { version: 1, run, ownerSessionId, reason, releasedAt: new Date().toISOString(), processEnded: false, ...(policyRevision === undefined ? {} : { policyRevision }) };
  publishRecord(dir, recoveryPath(dir, run, "release"), record);
  return record;
}
export function readOwnerRelease(dir: string, run: RunIdentity): OwnerRelease | null {
  try {
    const record: OwnerRelease = JSON.parse(readFileSync(recoveryPath(dir, run, "release"), "utf8"));
    return record.version === 1 && record.processEnded === false && sameRun(record.run, run)
      && typeof record.reason === "string" && !!record.reason.trim() && typeof record.ownerSessionId === "string"
      && !!record.ownerSessionId && Number.isFinite(Date.parse(record.releasedAt)) ? record : null;
  } catch { return null; }
}
