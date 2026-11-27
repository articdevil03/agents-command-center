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
// startedAt is the moment the root was spawned: the lower bound that lets recovery prove which children belong to a root it never saw in a process list.
export type ProcessRecord = { pid: number; rootCreated: number | null; startedAt?: number; known: Array<[number, number]>; rootExitedAt?: number; run?: RunIdentity };
export type EndReceipt = { version: 1; run: RunIdentity; tree: ProcessRecord; confirmedAt: string; processEnded: true };
export type OwnerRelease = { version: 1; run: RunIdentity; ownerSessionId: string; reason: string; releasedAt: string; processEnded: false; policyRevision?: number };
export type RecoveryDeps = Pick<TreeDeps, "list" | "kill">;
// A process is the root when it was created within this window around the moment it was spawned.
export const BEFORE_SPAWN_MS = 5_000;
export const AFTER_SPAWN_MS = 2_000;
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
    && (tree.startedAt === undefined || Number.isSafeInteger(tree.startedAt) && tree.startedAt > 0)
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
    if (!Array.isArray(body?.roots)) throw new Error("Unreadable process registry");
    for (const record of body.roots) {
      if (record === null || typeof record !== "object") throw new Error("Unreadable process registry");
      if (!record.run || !sameRun(record.run, run)) continue;
      if (!validRecord(record)) throw new Error("Invalid process registry identity");
      records.push(record);
    }
  }
  return records;
}
export type TreeInspection = { state: "unknown" | "running" | "ended"; live: Array<[number, number]>; tree: ProcessRecord };
function childrenByParent(list: ProcInfo[]): Map<number, ProcInfo[]> {
  const byParent = new Map<number, ProcInfo[]>();
  for (const proc of list) { const siblings = byParent.get(proc.ppid); if (siblings) siblings.push(proc); else byParent.set(proc.ppid, [proc]); }
  return byParent;
}
// What a recorded tree is right now, found from the list itself and not only from what the tracker remembered: every process that is provably
// below the root (a live root's descendants by parent pid; a gone root's children created between its start and its end or the reuse of its pid)
// joins `tree.known`, so a child started between two polls is stopped and ends up in the receipt. A process that might belong to the tree but
// cannot be proved (no spawn time, no end bound, creation time unreadable) makes the state "unknown", never "ended". `live` holds only identities
// that matched exactly (pid AND creation time), descendants first and the root last. The input record is never changed.
export function inspectTree(record: ProcessRecord, list: ProcInfo[]): TreeInspection {
  if (!validRecord(record)) return { state: "unknown", live: [], tree: record };
  const tree = structuredClone(record);
  const byPid = new Map(list.map((proc) => [proc.pid, proc]));
  const byParent = childrenByParent(list);
  const at = byPid.get(tree.pid);
  // A root whose creation time was never recorded is never adopted from a spawn window: a stranger can hold the pid. Without an observed exit
  // (or no spawn time to bound the children) nothing bounds its life, so it stays unknown while any live process could belong to it (the pid itself, a known pid, or a child of either).
  const recordedPids = new Set([tree.pid, ...tree.known.map(([pid]) => pid)]);
  const couldBelong = list.some((proc) => recordedPids.has(proc.pid) || recordedPids.has(proc.ppid));
  let unprovable = couldBelong && tree.rootCreated === null && (tree.startedAt === undefined || tree.rootExitedAt === undefined);
  const rootAlive = tree.rootCreated !== null && at?.created === tree.rootCreated;
  const have = new Set(tree.known.map(([pid, created]) => `${pid}:${created}`));
  const seen = new Set<number>(), queue: ProcInfo[] = [];
  const enqueue = (proc: ProcInfo): void => { if (!seen.has(proc.pid)) { seen.add(proc.pid); queue.push(proc); } };
  const adopt = (proc: ProcInfo): void => {
    if (!have.has(`${proc.pid}:${proc.created}`)) { have.add(`${proc.pid}:${proc.created}`); tree.known.push([proc.pid, proc.created]); }
    enqueue(proc);
  };
  // Children of a process that is gone still name its pid as parent: theirs only when created while it lived, so between `lower` and `upper`,
  // and never after another process took the pid. No upper bound at all: such a child cannot be proved ours or not ours.
  const orphansOf = (pid: number, lower: number, upper: number): void => {
    const reused = byPid.get(pid), bound = Math.min(upper, reused ? reused.created : Infinity);
    for (const child of byParent.get(pid) ?? []) {
      if (child.created < lower || child.created >= bound || have.has(`${child.pid}:${child.created}`)) continue;
      if (bound === Infinity) unprovable = true; else adopt(child);
    }
  };
  if (rootAlive) enqueue(at!);
  const remembered = [...tree.known];
  for (const [pid, created] of remembered) { const proc = byPid.get(pid); if (proc?.created === created) enqueue(proc); }
  if (!rootAlive && !unprovable) orphansOf(tree.pid, tree.rootCreated ?? tree.startedAt!, tree.rootExitedAt ?? Infinity);
  for (const [pid, created] of remembered) if (byPid.get(pid)?.created !== created) orphansOf(pid, created, Infinity);
  while (queue.length) {
    const parent = queue.shift()!;
    for (const child of byParent.get(parent.pid) ?? []) if (child.created >= parent.created && !seen.has(child.pid)) adopt(child);
  }
  const owned = new Set([tree.pid, ...tree.known.map(([pid]) => pid)]);
  if (list.some((proc) => proc.created <= 0 && (owned.has(proc.pid) || owned.has(proc.ppid)))) unprovable = true;
  const live = tree.known.filter(([pid, created]) => byPid.get(pid)?.created === created);
  if (rootAlive) live.push([tree.pid, tree.rootCreated!]);
  return { state: unprovable ? "unknown" : live.length ? "running" : "ended", live, tree };
}
export function treeState(tree: ProcessRecord, list: ProcInfo[]): "unknown" | "running" | "ended" {
  return inspectTree(tree, list).state;
}
// Deepest process first: a process always goes before its parent, whatever order the list or the record gives.
export function killOrder(live: Array<[number, number]>, list: ProcInfo[]): Array<[number, number]> {
  const byPid = new Map(list.map((proc) => [proc.pid, proc]));
  const depth = (pid: number): number => {
    let n = 0; const seen = new Set<number>([pid]);
    for (let next = byPid.get(pid)?.ppid; next !== undefined && byPid.has(next) && !seen.has(next); next = byPid.get(next)!.ppid) { seen.add(next); n++; }
    return n;
  };
  return live.map((id, i) => ({ id, i, d: depth(id[0]) })).sort((a, b) => b.d - a.d || a.i - b.i).map((x) => x.id);
}
// One kill at a time, each after a fresh list: a pid whose creation time is no longer the recorded one is gone or replaced and is never killed.
// Returns one result per target in order: true = killed, or already gone; false = the kill was refused or the list could not be read.
export async function killEach(targets: Array<[number, number]>, deps: RecoveryDeps): Promise<boolean[]> {
  const results: boolean[] = [];
  for (const [pid, created] of targets) {
    const list = await deps.list();
    if (!list) { results.push(false); continue; }
    const now = list.find((proc) => proc.pid === pid);
    results.push(now === undefined || now.created !== created ? true : await deps.kill(pid));
  }
  return results;
}
// Every list is fresh: the tree is inspected before deciding, the identity is rechecked right before each kill, and the end is only confirmed by
// a list read after the last kill. A successful kill request alone is never a receipt. Returns the tree as it was proved (discovered descendants
// included) so the receipt carries it, or null when the end was not confirmed.
export async function stopRecordedTree(tree: ProcessRecord, deps: RecoveryDeps): Promise<ProcessRecord | null> {
  const first = await deps.list();
  if (!first) return null;
  const decided = inspectTree(tree, first);
  if (decided.state === "unknown") return null;
  for (const [pid, created] of decided.live) {
    const list = await deps.list();
    if (!list) return null;
    const now = inspectTree(decided.tree, list);
    if (now.state === "unknown") return null;
    if (now.live.some(([livePid, liveCreated]) => livePid === pid && liveCreated === created) && !await deps.kill(pid)) return null;
  }
  const after = await deps.list();
  if (!after) return null;
  const ended = inspectTree(decided.tree, after);
  return ended.state === "ended" ? ended.tree : null;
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
