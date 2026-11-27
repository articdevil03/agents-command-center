// A tab's latest handover as the Memory manager sees it: read it, edit or delete it together with the project and vault copies
// the app itself made, and keep honest, durable results when only one copy changed. It never scans the vault and never guesses old paths.
import { unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { handoverPath, legacyHandoverPath } from "../changes.ts";
import { vaultHandoverText } from "../vault.ts";
import { createSafeFiles } from "./files.ts";
import { hashOnDisk, removeIfUnchanged } from "./checked-copy.ts";
import { plainReason } from "./plain-reason.ts";
import { MAX_VAULT_FILE_BYTES, assertVaultOwner, publishFile, type PublishIo } from "./publish.ts";
import { MAX_HANDOVER_BYTES, assertRevision, sha256, validateHandoverContent, type HandoverReceipt, type MemoryFile, type PendingCopy } from "./schema.ts";
import { memoryStoreFor } from "./store.ts";

export type HandoverContext = { dataRoot: string; tabId: string; folder: string; projectId: string; projectName: string; tabName: string; vaultRoot: string | null; io?: PublishIo; remove?: (path: string) => void;
  /** A Leader-started change: false once that Leader was stopped or the tab changed. Checked inside every publication step, so a Stop prevents the write. */
  isCurrent?: () => boolean;
  /** Why isCurrent said no, in one plain sentence (the Leader, the tab or the notes vault), or null when unknown. Optional: a caller with only yes/no still works. */
  lost?: () => string | null };
export type CopyOutcome = { status: "saved" | "deleted" | "failed" | "skipped"; path: string | null; reason: string | null };
export type HandoverRead =
  | { state: "present"; source: "own" | "shared"; path: string; content: string; hash: string; revision: number }
  | { state: "none"; suppressed: boolean; revision: number }
  | { state: "unavailable"; reason: string };
export type ChangeResult = { ok: boolean; project: CopyOutcome; vault: CopyOutcome; revision: number; recorded: { ok: boolean; reason: string | null } };
const STALE = "These notes changed since you opened them. Reload and try again.";
const STOPPED = "The Leader, the tab or the notes vault changed, so this change was not written";
const VAULT_CHANGED = "The vault copy was changed outside the app, left in place";
export const VAULT_GONE = "The vault copy is no longer there";
const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

// What the owner may be told about a handover that cannot be read. Our own fixed refusals (too large, not a plain file) are plain words and stay;
// a system error names a path and a parser error quotes text, so those become one fixed sentence. The log line carries the kind of error only.
function plainHandoverReason(error: unknown): string {
  const e = error as { code?: unknown; name?: unknown; message?: unknown } | null, message = typeof e?.message === "string" ? e.message : "";
  console.warn(`handover read failed: ${typeof e?.code === "string" ? e.code : typeof e?.name === "string" ? e.name : "error"}`);
  if (typeof e?.code === "string" || e instanceof SyntaxError || !message || /[\\/]|\b[A-Za-z]:/.test(message)) return "the file could not be opened.";
  return message;
}

/** The tab's own handover, else the folder's older shared one (read only). Whole or unavailable: never a cut-off copy. */
export function readHandover(ctx: HandoverContext): HandoverRead {
  const memory = memoryStoreFor(ctx.dataRoot).read(ctx.tabId);
  if (!memory.available) return { state: "unavailable", reason: memory.reason };
  const { revision, handoverSuppressed } = memory.memory;
  if (handoverSuppressed) return { state: "none", suppressed: true, revision };
  try {
    const files = createSafeFiles(ctx.folder, { allowRootLink: true });
    for (const [source, path] of [["own", handoverPath(ctx.folder, ctx.tabId)], ["shared", legacyHandoverPath(ctx.folder)]] as const) {
      const bytes = files.read(path, MAX_HANDOVER_BYTES);
      if (bytes !== null) return { state: "present", source, path, content: bytes.toString("utf8"), hash: sha256(bytes), revision };
    }
  } catch (error) { return { state: "unavailable", reason: `The handover cannot be read: ${plainHandoverReason(error)}` }; }
  return { state: "none", suppressed: false, revision };
}

function insideVault(vaultRoot: string, path: string): boolean {
  const rel = relative(resolve(vaultRoot), resolve(path));
  return !(!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}
// Checked inside every publication step (the first and again before each rename attempt), never only before the operation starts.
const stillCurrent = (ctx: HandoverContext) => { if (ctx.isCurrent && !ctx.isCurrent()) throw new Error(ctx.lost?.() ?? STOPPED); };
// The vault copy must still be exactly the bytes the app last wrote at this moment, not just when the operation began.
function vaultUnchanged(ctx: HandoverContext, path: string, expectHash: string | null): void {
  if (!assertVaultOwner(path, ctx.projectId, ctx.tabId) || hashOnDisk(path, MAX_VAULT_FILE_BYTES) !== expectHash) throw new Error(VAULT_CHANGED);
}

type VaultCopy = { ready: true; path: string } | { ready: false; reason: string; forget: boolean };
// A vault copy is touched only when it sits in the connected vault, still carries this tab's ownership ids and still has the bytes the app last wrote.
function validatedVaultCopy(ctx: HandoverContext, receipt: HandoverReceipt | null): VaultCopy {
  if (!receipt?.vaultPath || !receipt.vaultHash) return { ready: false, reason: "No vault copy of this handover is on record", forget: false };
  const path = receipt.vaultPath;
  if (!ctx.vaultRoot) return { ready: false, reason: "The notes vault is not connected, so its copy was left in place", forget: false };
  if (!insideVault(ctx.vaultRoot, path) || receipt.projectId !== ctx.projectId) return { ready: false, reason: "The recorded vault copy is not inside the connected vault, so it was left in place", forget: false };
  try {
    if (!assertVaultOwner(path, ctx.projectId, ctx.tabId)) return { ready: false, reason: VAULT_GONE, forget: true };
    if (hashOnDisk(path, MAX_VAULT_FILE_BYTES) !== receipt.vaultHash) return { ready: false, reason: "The vault copy was changed outside the app, left in place", forget: true };
  } catch { return { ready: false, reason: "The vault copy was changed outside the app, left in place", forget: true }; }
  return { ready: true, path };
}

// A vault copy on record that was skipped (changed outside the app, not connected) is a requested copy NOT done: the result is not ok, so it is partial, never applied.
// (No copy on record has no path: nothing was requested. A delete finding its copy already gone has reached its goal.)
export const vaultLeft = (vault: CopyOutcome, goneIsDone = false) => vault.status === "skipped" && vault.path !== null && !(goneIsDone && vault.reason === VAULT_GONE);
const outcome = (status: CopyOutcome["status"], path: string | null, reason: string | null = null): CopyOutcome => ({ status, path, reason });
const describe = plainReason; // every error text a result, an outcome or a stored pending reason carries goes through this one helper

function checkSource(ctx: HandoverContext, expectedRevision: number, sourceHash: unknown) {
  assertRevision(expectedRevision);
  if (typeof sourceHash !== "string" || !/^[0-9a-f]{64}$/.test(sourceHash)) throw new Error("The handover you saw cannot be identified. Reload and try again.");
  const before = readHandover(ctx);
  if (before.state === "unavailable") throw new Error(before.reason);
  if (before.revision !== expectedRevision) throw new Error(STALE);
  if (before.state !== "present") throw new Error("There is no saved handover to change");
  if (before.hash !== sourceHash) throw new Error("The handover changed since you opened it. Reload and try again.");
  return before;
}
const revisionIs = (ctx: HandoverContext, expected: number) => () => {
  const now = memoryStoreFor(ctx.dataRoot).read(ctx.tabId);
  if (!now.available || now.memory.revision !== expected) throw new Error(STALE);
};
/**
 * Records what a handover operation did. When the tab's scope was lost (the tab removed or moved, the vault changed, the Leader replaced) and NO copy was written, nothing is
 * recorded: a lost tab gets no receipt or pending state from an operation that did nothing. When a copy WAS written, the record is still made (the receipt of the written
 * project copy and the pending vault write), so a written file is never forgotten.
 */
export function commit(ctx: HandoverContext, expectedRevision: number, change: (memory: MemoryFile) => void, wroteACopy = true): { revision: number; recorded: ChangeResult["recorded"] } {
  if (!wroteACopy && ctx.isCurrent && !ctx.isCurrent()) return { revision: expectedRevision, recorded: { ok: true, reason: null } };
  try { return { revision: memoryStoreFor(ctx.dataRoot).update(ctx.tabId, expectedRevision, change).revision, recorded: { ok: true, reason: null } }; }
  catch (error) { return { revision: expectedRevision, recorded: { ok: false, reason: `The copies were changed but the record of them could not be saved: ${describe(error)}` } }; }
}
const pending = (kind: PendingCopy["kind"], action: PendingCopy["action"], path: string, expectHash: string | null, reason: string): PendingCopy => ({ id: randomUUID(), kind, action, path, expectHash, reason: reason.slice(0, 500) || "failed", at: new Date().toISOString() });
const withoutPending = (list: PendingCopy[], kind: PendingCopy["kind"], path: string) => list.filter((entry) => !(entry.kind === kind && entry.path === path));

/** Edit the latest handover: the project copy first, then the vault copy only when it is still the app's own. */
export async function editHandover(ctx: HandoverContext, args: { expectedRevision: number; sourceHash: string; content: string }): Promise<ChangeResult> {
  const content = validateHandoverContent(args.content);
  const before = checkSource(ctx, args.expectedRevision, args.sourceHash);
  const stored = memoryStoreFor(ctx.dataRoot).read(ctx.tabId);
  const memory = (stored as { memory: MemoryFile }).memory;
  const own = handoverPath(ctx.folder, ctx.tabId), fresh = revisionIs(ctx, args.expectedRevision);
  let project: CopyOutcome;
  try {
    await publishFile(own, content, () => { fresh(); stillCurrent(ctx); if (hashOnDisk(own, MAX_HANDOVER_BYTES) !== (before.source === "own" ? before.hash : null)) throw new Error("The handover changed while it was being saved"); }, ctx.io);
    project = outcome("saved", own);
  } catch (error) {
    return { ok: false, project: outcome("failed", own, describe(error)), vault: outcome("skipped", null, "Not attempted, because the project copy was not written"), revision: args.expectedRevision, recorded: { ok: true, reason: null } };
  }
  const receipt = memory.receipt, copy = validatedVaultCopy(ctx, receipt);
  let vault: CopyOutcome, vaultHash = receipt?.vaultHash ?? null, vaultPath = receipt?.vaultPath ?? null, failedWrite: PendingCopy | null = null;
  if (copy.ready) {
    const text = vaultHandoverText(content, "accept", ctx.projectName, ctx.tabName, new Date().toISOString(), { projectId: ctx.projectId, tabId: ctx.tabId })!;
    try {
      await publishFile(copy.path, text, () => { fresh(); stillCurrent(ctx); vaultUnchanged(ctx, copy.path, receipt!.vaultHash); }, ctx.io);
      vault = outcome("saved", copy.path); vaultHash = sha256(text);
    } catch (error) {
      vault = outcome("failed", copy.path, describe(error));
      failedWrite = pending("vault", "write", copy.path, receipt!.vaultHash, describe(error));
    }
  } else {
    vault = outcome("skipped", receipt?.vaultPath ?? null, copy.reason);
    if (copy.forget) { vaultPath = null; vaultHash = null; }
  }
  const saved = commit(ctx, args.expectedRevision, (next) => {
    next.receipt = { projectPath: own, projectHash: sha256(content), projectId: ctx.projectId, vaultPath, vaultHash, savedAt: new Date().toISOString() };
    next.pendingCopies = withoutPending(next.pendingCopies, "vault", vaultPath ?? "");
    if (failedWrite) next.pendingCopies.push(failedWrite);
  });
  return { ok: vault.status !== "failed" && !vaultLeft(vault) && saved.recorded.ok, project, vault, ...saved };
}

/**
 * Delete the latest handover: the tab's own project file and the known vault copy, then hide the shared fallback for this tab.
 * The intent is written FIRST (the hidden mark and one pending delete per file), then the files are deleted, then the outcome is recorded.
 * A crash, a locked memory file or an exhausted revision can therefore never leave deleted files with the fallback still allowed.
 */
export async function deleteHandover(ctx: HandoverContext, args: { expectedRevision: number; sourceHash: string }): Promise<ChangeResult> {
  const before = checkSource(ctx, args.expectedRevision, args.sourceHash);
  stillCurrent(ctx); // a Leader that was stopped while its delete waited changes nothing
  const memory = (memoryStoreFor(ctx.dataRoot).read(ctx.tabId) as { memory: MemoryFile }).memory;
  const receipt = memory.receipt, copy = validatedVaultCopy(ctx, receipt), remove = ctx.remove ?? unlinkSync;
  const planned: PendingCopy[] = [];
  if (before.source === "own") planned.push(pending("project", "delete", before.path, before.hash, "Deleting"));
  if (copy.ready) planned.push(pending("vault", "delete", copy.path, receipt!.vaultHash, "Deleting"));
  let revision: number;
  try {
    revision = memoryStoreFor(ctx.dataRoot).update(ctx.tabId, args.expectedRevision, (next) => {
      next.handoverSuppressed = true;
      next.receipt = null;
      next.pendingCopies = [...next.pendingCopies.filter((entry) => !(entry.action === "write" || planned.some((item) => item.kind === entry.kind && item.path === entry.path))), ...planned];
    }).revision;
  } catch (error) {
    const reason = `Nothing was deleted, because the delete could not be recorded first: ${describe(error)}`;
    return { ok: false, project: outcome("skipped", before.path, reason), vault: outcome("skipped", receipt?.vaultPath ?? null, reason), revision: args.expectedRevision, recorded: { ok: false, reason } };
  }
  const failed = new Map<string, string>();
  const attempt = (item: PendingCopy, limit: number, check?: () => void): CopyOutcome => {
    try {
      check?.();
      const done = removeIfUnchanged(item.path, limit, item.expectHash, remove);
      if (done === "changed") throw new Error("The file changed while it was being deleted, so it was left in place");
      return outcome("deleted", item.path);
    } catch (error) { failed.set(item.id, describe(error)); return outcome("failed", item.path, describe(error)); }
  };
  const projectItem = planned.find((item) => item.kind === "project"), vaultItem = planned.find((item) => item.kind === "vault");
  const project = projectItem ? attempt(projectItem, MAX_HANDOVER_BYTES)
    : outcome("skipped", before.path, "The older shared handover is read only; it is hidden for this tab and left in place");
  const vault = vaultItem ? attempt(vaultItem, MAX_VAULT_FILE_BYTES, () => assertVaultOwner(vaultItem.path, ctx.projectId, ctx.tabId)) : outcome("skipped", receipt?.vaultPath ?? null, copy.ready ? null : copy.reason);
  if (!planned.length) return { ok: !vaultLeft(vault, true), project, vault, revision, recorded: { ok: true, reason: null } };
  const saved = commit(ctx, revision, (next) => {
    next.pendingCopies = next.pendingCopies.filter((entry) => !planned.some((item) => item.id === entry.id) || failed.has(entry.id));
    for (const entry of next.pendingCopies) if (failed.has(entry.id)) entry.reason = failed.get(entry.id)!.slice(0, 500) || "failed";
  }, project.status === "deleted" || vault.status === "deleted");
  return { ok: project.status !== "failed" && vault.status !== "failed" && !vaultLeft(vault, true) && saved.recorded.ok, project, vault, ...saved };
}

export type RetryResult = { results: Array<{ id: string; kind: PendingCopy["kind"]; action: PendingCopy["action"]; status: "done" | "left" | "failed"; reason: string | null }>; revision: number; recorded: ChangeResult["recorded"] };
async function retryOne(ctx: HandoverContext, entry: PendingCopy, memory: MemoryFile, fresh: () => void): Promise<{ status: "done" | "left" | "failed"; reason: string | null; vaultHash?: string }> {
  try {
    if (entry.action === "delete") {
      // Same as every other step: a Leader that was stopped, a tab that moved or a vault that changed since this retry began deletes nothing.
      if (ctx.isCurrent && !ctx.isCurrent()) return { status: "left", reason: ctx.lost?.() ? `Left in place: ${ctx.lost()}` : "Left in place: the tab or the notes vault changed while this was waiting" };
      // A delete is only ever retried where the app's own copy still is: the connected vault, or this tab's current folder.
      if (entry.kind === "vault" ? !ctx.vaultRoot || !insideVault(ctx.vaultRoot, entry.path)
        : !ctx.folder || !same(resolve(entry.path), resolve(handoverPath(ctx.folder, ctx.tabId)))) return { status: "left", reason: entry.kind === "vault" ? "Left in place: it is not in the connected notes vault" : "Left in place: it is not in this tab's current folder" };
      if (entry.kind === "vault") assertVaultOwner(entry.path, ctx.projectId, ctx.tabId);
      const done = removeIfUnchanged(entry.path, entry.kind === "vault" ? MAX_VAULT_FILE_BYTES : MAX_HANDOVER_BYTES, entry.expectHash, ctx.remove ?? unlinkSync);
      if (done === "gone") return { status: "done", reason: "Already gone" };
      if (done === "changed") return { status: "left", reason: "Left in place: it changed after the delete was requested" };
      return { status: "done", reason: null };
    }
    const current = readHandover(ctx);
    if (current.state !== "present" || current.source !== "own") return { status: "left", reason: "Left in place: there is no handover of this tab to copy any more" };
    const copy = validatedVaultCopy(ctx, { ...(memory.receipt ?? { projectPath: current.path, projectHash: current.hash, projectId: ctx.projectId, savedAt: new Date().toISOString() }), vaultPath: entry.path, vaultHash: entry.expectHash });
    if (!copy.ready) return { status: copy.forget ? "left" : "failed", reason: copy.reason };
    const text = vaultHandoverText(current.content, "accept", ctx.projectName, ctx.tabName, new Date().toISOString(), { projectId: ctx.projectId, tabId: ctx.tabId })!;
    // The text above was built from `current`: right before every rename attempt the revision, the source bytes and the vault bytes must all still be what they were.
    await publishFile(copy.path, text, () => {
      fresh(); stillCurrent(ctx);
      const now = readHandover(ctx);
      if (now.state !== "present" || now.source !== "own" || now.hash !== current.hash) throw new Error("The handover changed while the copy was waiting, so it was not written");
      vaultUnchanged(ctx, copy.path, entry.expectHash);
    }, ctx.io);
    return { status: "done", reason: null, vaultHash: sha256(text) };
  } catch (error) { return { status: "failed", reason: describe(error) }; }
}

/** Try every pending copy again. A copy that cannot be proven the app's own is left in place and removed from the list. */
export async function retryPending(ctx: HandoverContext, args: { expectedRevision: number }): Promise<RetryResult> {
  assertRevision(args.expectedRevision);
  const read = memoryStoreFor(ctx.dataRoot).read(ctx.tabId);
  if (!read.available) throw new Error(read.reason);
  if (read.memory.revision !== args.expectedRevision) throw new Error(STALE);
  const results: RetryResult["results"] = [], hashes = new Map<string, string>();
  for (const entry of read.memory.pendingCopies) {
    const result = await retryOne(ctx, entry, read.memory, revisionIs(ctx, args.expectedRevision));
    if (result.vaultHash) hashes.set(entry.path, result.vaultHash);
    results.push({ id: entry.id, kind: entry.kind, action: entry.action, status: result.status, reason: result.reason });
  }
  const keep = new Set(results.filter((item) => item.status === "failed").map((item) => item.id));
  const saved = commit(ctx, args.expectedRevision, (next) => {
    next.pendingCopies = next.pendingCopies.filter((entry) => keep.has(entry.id));
    // A copy that failed again keeps the latest plain reason, so the list the owner sees says what happened last.
    for (const entry of next.pendingCopies) { const latest = results.find((item) => item.id === entry.id)?.reason; if (latest) entry.reason = latest.slice(0, 500); }
    if (next.receipt?.vaultPath && hashes.has(next.receipt.vaultPath)) next.receipt.vaultHash = hashes.get(next.receipt.vaultPath)!;
    for (const item of results) {
      const entry = read.memory.pendingCopies.find((e) => e.id === item.id)!;
      if (item.status === "left" && entry.kind === "vault" && next.receipt?.vaultPath === entry.path) { next.receipt.vaultPath = null; next.receipt.vaultHash = null; }
    }
  }, results.some((item) => item.status !== "failed"));
  return { results, ...saved };
}

/** The owner gives up on one pending copy: it is removed from the list and its file is not touched. */
export function resolvePending(ctx: HandoverContext, args: { expectedRevision: number; pendingId: string }): { revision: number } {
  const next = memoryStoreFor(ctx.dataRoot).update(ctx.tabId, args.expectedRevision, (memory) => {
    if (!memory.pendingCopies.some((entry) => entry.id === args.pendingId)) throw new Error("That pending copy no longer exists");
    memory.pendingCopies = memory.pendingCopies.filter((entry) => entry.id !== args.pendingId);
  });
  return { revision: next.revision };
}

/** Called after a Save published: remember exactly what was written, lift a deletion, and remove only the retries this Save replaced. */
export function recordSaveReceipt(ctx: HandoverContext, saved: { projectPath: string; projectContent: string; vaultPath: string | null; vaultText: string | null }): number {
  return memoryStoreFor(ctx.dataRoot).update(ctx.tabId, null, (memory) => {
    const old = saved.vaultText === null ? memory.receipt : null;
    memory.receipt = { projectPath: saved.projectPath, projectHash: sha256(saved.projectContent), projectId: ctx.projectId,
      vaultPath: saved.vaultText === null ? old?.vaultPath ?? null : saved.vaultPath, vaultHash: saved.vaultText === null ? old?.vaultHash ?? null : sha256(saved.vaultText), savedAt: new Date().toISOString() };
    memory.handoverSuppressed = false;
    // Only a retry this Save actually replaced goes: the project copy it just wrote, and the vault copy only when that write succeeded.
    // A vault write that failed or was skipped keeps its pending entry.
    memory.pendingCopies = memory.pendingCopies.filter((entry) => !(entry.kind === "project" ? same(entry.path, saved.projectPath)
      : saved.vaultText !== null && saved.vaultPath !== null && same(entry.path, saved.vaultPath)));
  }).revision;
}

/** A Save bound to a memory revision publishes only while that revision is still the stored one. */
export function assertSaveBinding(dataRoot: string, tabId: string, boundRevision: number): void {
  assertRevision(boundRevision);
  if (memoryStoreFor(dataRoot).currentRevision(tabId) !== boundRevision) throw new Error("This tab's saved notes changed while the Save was running. Nothing was published by this result. Tell the owner the notes changed: after their next message you will see the new notes, and they can Save again.");
}
