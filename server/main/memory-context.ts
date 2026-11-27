import { buildMemoryContext, MEMORY_UNAVAILABLE_LINE, type MemoryContext } from "../memory/prompt-context.ts";
import type { HandoverContext } from "../memory/handovers.ts";
import { resolvedVault } from "../vault.ts";
import { activeLeaderTurns, dataRoot, leaderInstances, leaders, runContexts, savingTabs, settingsService } from "./state.ts";
import { tabLocation } from "./tabs.ts";

// The delivery seam for saved notes. Each Leader message and each worker launch loads the CURRENT memory and carries a fixed copy of it
// (no task-long snapshot). A Leader remembers what it was last shown; when the owner changes that, its session is retired before its NEXT
// message, so a deleted or edited note does not live on in an old session. A reply already running keeps what it started with.
export function memoryHandoverContext(tabId: string): HandoverContext | null {
  const location = tabLocation(tabId);
  if (!location) return null;
  return { dataRoot, tabId, folder: location.tab.folder, projectId: location.project.id, projectName: location.project.name, tabName: location.tab.name,
    vaultRoot: resolvedVault(settingsService?.state?.vault?.path) };
}
/**
 * "Still the same place" for a write that waits: the same tab ID in the same folder, the same notes vault (connected, or not connected) and the same data root,
 * and, for a Leader's change, the same Leader. Compared by value, never by object identity (a workspace save clones every tab). Checked inside every publication step.
 */
export function memoryScope(tabId: string, instance?: object): () => boolean {
  const start = memoryHandoverContext(tabId), root = dataRoot;
  return () => {
    const now = memoryHandoverContext(tabId);
    return !!start && !!now && now.tabId === start.tabId && now.folder === start.folder && now.vaultRoot === start.vaultRoot && root === dataRoot
      && (instance === undefined || leaderInstances.get(tabId) === instance);
  };
}
// Why a change is no longer "the same place", in one short plain sentence each (the server decides which; the page shows it as sent).
export const SCOPE_LEADER = "The Leader was stopped or replaced.";
export const SCOPE_TAB = "The tab was changed or removed.";
export const SCOPE_VAULT = "The notes vault was changed or disconnected.";
/** The cause when memoryScope said no (null when nothing is known to have changed): the Leader first, then the tab, then the notes vault. */
export function memoryScopeLoss(tabId: string, instance?: object): () => { cause: "leader" | "tab" | "vault"; reason: string } | null {
  const start = memoryHandoverContext(tabId), root = dataRoot;
  return () => {
    if (instance !== undefined && leaderInstances.get(tabId) !== instance) return { cause: "leader", reason: SCOPE_LEADER };
    const now = memoryHandoverContext(tabId);
    if (!start || !now || now.tabId !== start.tabId || now.folder !== start.folder || root !== dataRoot) return { cause: "tab", reason: SCOPE_TAB };
    return now.vaultRoot !== start.vaultRoot ? { cause: "vault", reason: SCOPE_VAULT } : null;
  };
}
const memoryUnavailable = (): MemoryContext => ({ mode: "unavailable", revision: null, text: MEMORY_UNAVAILABLE_LINE, key: "unavailable", handoverHash: null, bytes: 0 });
/** The tab's memory right now, as text. Reads only; nothing is recorded. */
export function memoryNow(tabId: string): MemoryContext {
  const ctx = memoryHandoverContext(tabId);
  return ctx ? buildMemoryContext(ctx) : memoryUnavailable();
}

// What each tab's live Leader was last shown: the Leader instance, the revision it saw (its Save is bound to it) and the content key.
// forSave: the message was the one a Save sent, so that Save is bound to this revision.
// saveRevision: the revision the Save's own message carried. It is fixed for that Save and nothing else (a re-read, a receipt) changes it.
// readKey: the content key of the notes the Leader last SAW (its message carried them, or it read them with read_memory). A worker brief is only as current as that.
// staleAtSave: the Leader had already been shown older notes when the Save was sent, so the Save and its receipt never make it current.
const memorySeen = new Map<string, { instance: object; revision: number | null; key: string; forSave: boolean; saveRevision: number | null; staleAtSave: boolean; readKey: string }>();
/** The copy one Leader message carries. The live Leader is remembered as having seen it. */
export function memoryForLeaderMessage(tabId: string): MemoryContext {
  const memory = memoryNow(tabId), instance = leaderInstances.get(tabId);
  if (instance) {
    const saving = savingTabs.has(tabId), prior = memorySeen.get(tabId);
    // A Save's message runs on the Leader as it is: if that Leader holds older notes it stays stale (it is replaced at the next ordinary message), so its remembered key is kept.
    const keep = saving && prior?.instance === instance;
    memorySeen.set(tabId, { instance, revision: memory.revision, key: keep ? prior.key : memory.key, forSave: saving, saveRevision: saving ? memory.revision : null, staleAtSave: keep && prior.key !== memory.key, readKey: memory.key });
  }
  return memory;
}
/** The copy one worker launch carries. It is built at the moment the prompt is built, so a launch never holds an older revision than the owner's. */
export const memoryForWorkerLaunch = (tabId: string): MemoryContext => memoryNow(tabId);
/** The revision a running Save is bound to: the one its own message carried (undefined until that message went out, or when nothing could be read). */
export function memorySaveBoundRevision(tabId: string): number | undefined {
  const seen = memorySeen.get(tabId);
  return seen?.forSave ? seen.saveRevision ?? undefined : undefined;
}
/** A new Save starts with no binding until its own message goes out. */
export function memoryResetSaveBinding(tabId: string): void {
  const seen = memorySeen.get(tabId);
  if (seen) seen.forSave = false;
}
export const forgetLeaderMemory = (tabId: string): void => { memorySeen.delete(tabId); };
/** True when the tab's live Leader was shown notes that have since changed, were deleted or were switched off. */
export function memoryLeaderIsStale(tabId: string): boolean {
  const seen = memorySeen.get(tabId), instance = leaderInstances.get(tabId);
  if (!seen || !instance || seen.instance !== instance || !leaders.has(tabId)) return false;
  return memoryNow(tabId).key !== seen.key;
}
/** The Leader wrote the new handover itself: it knows it, so its own Save does not make it stale (a Save is still bound to the revision it saw). */
export function memoryLeaderSavedHandover(tabId: string, instance: object): void {
  const seen = memorySeen.get(tabId);
  if (!seen || seen.instance !== instance) return;
  if (seen.staleAtSave) return; // it was shown older notes before this Save: the Save does not make it current
  const memory = memoryNow(tabId);
  memorySeen.set(tabId, { ...seen, revision: memory.revision, key: memory.key, readKey: memory.key });
}
/** The owner-facing sentence that goes with a change while something is still working. */
export function memoryRunningNote(tabId: string): string | null {
  const working = activeLeaderTurns.has(tabId) || [...runContexts.values()].some((context) => context.tabId === tabId);
  return working ? "A reply or crew run that is already running keeps what it started with. The next message or launch uses these changes." : null;
}
// Handover edits and deletes publish files in several steps: one at a time per tab, from the page or from a Leader's approved proposal.
const memoryQueues = new Map<string, Promise<unknown>>();
export function memoryExclusive<T>(tabId: string, task: () => Promise<T>): Promise<T> {
  const result = (memoryQueues.get(tabId) ?? Promise.resolve()).then(task, task);
  const tail = result.then(() => undefined, () => undefined);
  memoryQueues.set(tabId, tail);
  void tail.then(() => { if (memoryQueues.get(tabId) === tail) memoryQueues.delete(tabId); });
  return result;
}
/** True while any change to this tab's notes or handover copies is queued or running (a note write, a handover edit, delete or retry, a Save). A tab in that state is not removed or moved. */
export const memoryBusy = (tabId: string): boolean => memoryQueues.has(tabId);
export const MEMORY_BUSY_REASON = "This tab is busy saving notes. Try again in a moment.";
/** The one refusal every tab removal or folder change uses while a memory operation is queued or running for the tab. */
export function assertMemoryIdle(tabId: string): void { if (memoryBusy(tabId)) throw new Error(MEMORY_BUSY_REASON); }
/** The Leader read the notes again with its tool. A running Save stays bound to the revision its own message carried, and its session still holds the older copy, so it is still retired. */
export function memoryLeaderReread(tabId: string, instance: object, revision: number | null, key: string): void {
  const seen = memorySeen.get(tabId);
  if (seen && seen.instance === instance) memorySeen.set(tabId, { ...seen, revision, readKey: key });
}
/** A worker brief is written by the Leader from what it saw. Refused when the owner changed, deleted or switched off notes since: the brief may carry old text. */
export function assertLeaderBriefIsCurrent(tabId: string, instance: object): void {
  const seen = memorySeen.get(tabId);
  if (!seen || seen.instance !== instance) return;
  if (memoryNow(tabId).key !== seen.readKey) throw new Error("The saved notes changed (or were switched off) since you last read them, so this brief may carry old text. Call read_memory, write the brief again from what it returns, then request this again.");
}
