import { readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { TreeDeps } from "./process-tree.ts";
import { publishEndReceipt, stopRecordedTree, inspectTree, killEach, killOrder, validRecord, type ProcessRecord } from "./process-receipts.ts";
import { SWEEP_CAP_MS } from "./types.ts";

export type RegistryFile = { owner: { pid: number; created: number | null }; roots: ProcessRecord[] };
const REGISTRY_FILE = /^\.children-(\d+)\.json$/;

// Run at start: the registry files of servers that no longer exist name children that survived them. Each is killed only if it is still
// alive with the creation time that was recorded (a reused pid is left alone).
// The whole sweep has one cap (the server waits for it before listening, and Electron waits longer for the server: READY_TIMEOUT_MS); what is not done by then keeps running: `late` settles with the final counts, and anything unfinished stays in its registry file for the next start.
export { SWEEP_CAP_MS };
type SweepCounts = { checked: number; killed: number; unchecked: boolean };
export type SweepResult = SweepCounts & { finished: boolean; late: Promise<SweepCounts> };
export async function sweepOrphanedChildren(deps: Pick<TreeDeps, "list" | "kill" | "registryDir"> & { capMs?: number }): Promise<SweepResult> {
  const result = { checked: 0, killed: 0, unchecked: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<boolean>((done) => { timer = setTimeout(() => done(false), deps.capMs ?? SWEEP_CAP_MS); timer.unref(); });
  const late = sweepFiles(deps, result).then(() => ({ ...result }));
  late.catch(() => { /* a failure after the cap is read by whoever reads `late` */ });
  let finished: boolean;
  try { finished = await Promise.race([late.then(() => true), cap]); } finally { clearTimeout(timer); }
  return { ...result, finished, late };
}
// What the server start says about its sweep, line by line.
export function describeStartupSweep(swept: { killed: number; finished: boolean; unchecked?: boolean }, capMs: number, alreadyKilled = 0): string[] {
  const lines: string[] = [];
  if (!swept.finished) lines.push(`[cleanup] the check for processes left by an earlier server did not finish within ${Math.round(capMs / 1000)} s; the server starts now and finishes it in the background`);
  if (swept.unchecked) lines.push("[cleanup] could not check for processes left by an earlier server; their registry files are kept for the next start");
  const killed = swept.killed - alreadyKilled;
  if (killed > 0) lines.push(`[cleanup] stopped ${killed} processes left by an earlier server`);
  return lines;
}
// The whole start-up report: the lines for the result at the cap, then (when the cap won) the late lines with only the kills made after it.
export function reportStartupSweep(swept: SweepResult, capMs: number, log: (line: string) => void, describe: (err: unknown) => string = String): void {
  for (const line of describeStartupSweep(swept, capMs)) log(line);
  if (swept.finished) return;
  swept.late.then((final) => { for (const line of describeStartupSweep({ ...final, finished: true }, capMs, swept.killed)) log(line); }, (err) => log(`Orphan sweep failed: ${describe(err)}`));
}
type Registry = { kind: "gone" } | { kind: "damaged" } | { kind: "unreadable" } | { kind: "malformed" } | { kind: "body"; body: RegistryFile };
// Damaged JSON is the one deliberate removal. A file that cannot be read, or parses to the wrong shape, is evidence that is kept and reported.
function readRegistry(file: string): Registry {
  let text: string;
  try { text = readFileSync(file, "utf8"); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "gone" } : { kind: "unreadable" }; }
  let body: RegistryFile;
  try { body = JSON.parse(text) as RegistryFile; } catch { return { kind: "damaged" }; }
  const owner = body?.owner as { pid?: unknown; created?: unknown } | undefined;
  const wellFormed = body !== null && typeof body === "object" && owner !== null && typeof owner === "object" && Number.isSafeInteger(owner.pid)
    && (owner.created === null || typeof owner.created === "number") && Array.isArray(body.roots)
    && body.roots.every((root) => root !== null && typeof root === "object");
  return wellFormed ? { kind: "body", body } : { kind: "malformed" };
}
async function sweepFiles(deps: Pick<TreeDeps, "list" | "kill" | "registryDir">, result: SweepCounts): Promise<void> {
  const dir = deps.registryDir?.();
  if (!dir) return;
  let names: string[];
  try { names = readdirSync(dir).filter((name) => REGISTRY_FILE.test(name)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.unchecked = true; return; } // no logs folder yet is nothing to sweep
  if (!names.length) return;
  const list = await deps.list();
  if (!list) { result.unchecked = true; return; }
  const alive = new Map(list.map((proc) => [proc.pid, proc.created]));
  const removeFile = (file: string): void => {
    try { unlinkSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.unchecked = true; } // a locked file is reported and retried at the next start
  };
  // Every file's kills run at once, so one hung kill does not queue the others behind it.
  await Promise.all(names.map(async (name) => {
    const file = join(dir, name);
    const read = readRegistry(file);
    if (read.kind === "gone") return;
    if (read.kind === "unreadable" || read.kind === "malformed") { result.unchecked = true; return; }
    if (read.kind === "damaged") { removeFile(file); return; }
    const { body } = read;
    const ownerCreated = alive.get(body.owner.pid);
    const ownerAlive = body.owner.pid === process.pid && (body.owner.created === null || ownerCreated === undefined)
      || ownerCreated !== undefined && (body.owner.created === null || Math.abs(ownerCreated - body.owner.created) < 2_000);
    if (ownerAlive) return;
    if (!body.roots.every((root) => validRecord(root))) { result.unchecked = true; return; }
    for (const root of body.roots.filter((root) => root.run)) {
      // Publishing first keeps the recovery brake on if the disk write fails.
      const ended = await stopRecordedTree(root, { ...deps, kill: async (pid) => {
        result.checked++; const killed = await deps.kill(pid); if (killed) result.killed++; return killed;
      } });
      if (!ended) { result.unchecked = true; return; }
      try { publishEndReceipt(dir, ended); } catch { result.unchecked = true; return; }
    }
    // Leaders (no run) are held to the same standard as run roots: decided from a fresh list, an unknown tree is kept and reported, and the file goes
    // only after a list read after the last kill shows the tree ended.
    const counted = { list: deps.list, kill: async (pid: number) => { result.checked++; const killed = await deps.kill(pid); if (killed) result.killed++; return killed; } };
    for (const root of body.roots.filter((root) => !root.run)) {
      const now = await deps.list();
      if (!now) { result.unchecked = true; return; }
      const decided = inspectTree(root, now);
      if (decided.state === "unknown") { result.unchecked = true; return; }
      // One at a time, deepest first, each after a fresh identity check: killing a root also ends its children, and a pid that changed hands is never killed.
      if ((await killEach(killOrder(decided.live, now), counted)).includes(false)) { result.unchecked = true; return; } // a failed kill keeps the file, so the next start retries
      const after = await deps.list();
      if (!after || inspectTree(decided.tree, after).state !== "ended") { result.unchecked = true; return; }
    }
    removeFile(file);
  }));
}
