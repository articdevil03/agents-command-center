import { id } from "../fixed-crew/task-values.ts";
import { readHandover, editHandover, deleteHandover, retryPending, resolvePending, type HandoverContext } from "../memory/handovers.ts";
import { assertRevision, assertTabId, validateNoteInput } from "../memory/schema.ts";
import { assertDraftId, createDraftIds } from "../memory/draft-ids.ts";
import { memoryStoreFor, plainReadReason } from "../memory/store.ts";
import { plainReason } from "../memory/plain-reason.ts";
import { clients, dataRoot, selectedTabId, workspaces } from "./state.ts";
import { tabLocation } from "./tabs.ts";
import { broadcast, stateMessage } from "./broadcast.ts";
import { memoryExclusive, memoryHandoverContext, memoryRunningNote, memoryScope, memoryScopeLoss } from "./memory-context.ts";
import { copyEffect, retryEffect } from "./memory-outcome.ts";
import type { MessageHandler } from "./messages/types.ts";
import { sendError } from "./broadcast.ts";
import { chatRequestErrorDetails } from "../chat-store.ts";

// The Settings page's Memory messages. Owner only (a connection index.ts admitted), exact fields, a request id on everything, a valid scope, and the
// revision the page saw on every write. A tab that was removed keeps its notes: the owner may read and delete them, and nothing else touches them.
const WRITE = ["type", "requestId", "tabId", "expectedRevision"];
const MEMORY_MESSAGES: Record<string, { keys: string[]; write: boolean; removedOk?: boolean; optional?: string[] }> = {
  listMemory: { keys: ["type", "requestId"], write: false },
  getMemory: { keys: ["type", "requestId", "tabId"], write: false, removedOk: true },
  addMemoryNote: { keys: [...WRITE, "note"], write: true, optional: ["draftId"] },
  editMemoryNote: { keys: [...WRITE, "noteId", "note"], write: true },
  deleteMemoryNote: { keys: [...WRITE, "noteId"], write: true, removedOk: true },
  setMemoryEnabled: { keys: [...WRITE, "enabled"], write: true },
  editMemoryHandover: { keys: [...WRITE, "sourceHash", "content"], write: true },
  deleteMemoryHandover: { keys: [...WRITE, "sourceHash"], write: true },
  retryMemoryCopies: { keys: WRITE, write: true },
  resolveMemoryCopy: { keys: [...WRITE, "pendingId"], write: true, removedOk: true },
};
// Exactly the listed fields, plus any of the optional ones.
function memoryExactKeys(message: Record<string, unknown>, keys: string[], optional: string[] = []): void {
  const extra = Object.keys(message).filter((key) => !keys.includes(key));
  if (keys.some((key) => !Object.hasOwn(message, key)) || extra.some((key) => !optional.includes(key))) throw new Error(`This message has exactly these fields: ${keys.join(", ")}${optional.length ? ` (and optionally ${optional.join(", ")})` : ""}`);
}
// Which draft already made which note, per data root and tab, so a repeated add (the first answer was lost) never adds twice. Lost on a restart.
const draftIds = createDraftIds();
const draftScope = (tabId: string) => `${dataRoot}
${tabId}`;
function addNoteOnce(store: ReturnType<typeof memoryStoreFor>, tabId: string, expectedRevision: number, message: Record<string, any>) {
  const { draftId } = message, remembered = draftId === undefined ? undefined : draftIds.find(draftScope(tabId), draftId), known = remembered?.noteId;
  if (remembered !== undefined && known !== undefined) {
    // Whatever the answer for a draft the server already saved (same text, newer text, or a refusal), it names that note: the page keeps the draft as an edit of it.
    try {
      const current = store.read(tabId);
      if (!current.available) throw new Error(current.reason);
      const stored = current.memory.notes.find((note) => note.id === known);
      if (!stored) throw new Error("That note was already added and then removed.");
      // The same draft sent again with other text (the owner kept typing after a lost answer): that text is applied to the SAME note, never dropped and never a second note.
      const value = validateNoteInput(message.note);
      if (stored.title === value.title && stored.body === value.body) return { revision: current.memory.revision, already: true, noteId: known };
      // Changed text applies only when the sender saw the current notes, or nothing but this draft's own last save happened since (its answer was lost).
      // Otherwise another window changed the notes in between: the sender's revision goes to the store, which refuses it as stale.
      const nothingElseChanged = expectedRevision === current.memory.revision || current.memory.revision === remembered.revision;
      const saved = store.editNote(tabId, nothingElseChanged ? current.memory.revision : expectedRevision, known, value);
      draftIds.remember(draftScope(tabId), draftId, known, saved.revision);
      return { revision: saved.revision, updated: true, noteId: known };
    } catch (error) {
      const stillThere = (() => { try { const read = store.read(tabId); return read.available && read.memory.notes.some((note) => note.id === known); } catch { return false; } })();
      throw stillThere ? Object.assign(error instanceof Error ? error : new Error(String(error)), { noteId: known }) : error;
    }
  }
  const saved = store.addNote(tabId, expectedRevision, message.note);
  if (draftId !== undefined) draftIds.remember(draftScope(tabId), draftId, saved.notes[saved.notes.length - 1].id, saved.revision);
  return { revision: saved.revision, noteId: saved.notes[saved.notes.length - 1].id };
}
// An edit that already equals the stored note is done: the first send was applied and only its answer was lost. Anything else keeps the stale refusal.
function editNoteOnce(store: ReturnType<typeof memoryStoreFor>, tabId: string, expectedRevision: number, message: Record<string, any>) {
  const value = validateNoteInput(message.note), current = store.read(tabId);
  if (current.available && current.memory.revision !== expectedRevision) {
    const note = current.memory.notes.find((item) => item.id === message.noteId);
    if (note && note.title === value.title && note.body === value.body) return { revision: current.memory.revision };
  }
  return { revision: store.editNote(tabId, expectedRevision, message.noteId, value).revision };
}

/** One tab's summary, without any note text: what every connected page gets when something changed. */
export function memorySummary(tabId: string) {
  try {
    const read = memoryStoreFor(dataRoot).read(tabId);
    if (!read.available) return { tabId, available: false, reason: read.reason };
    const { memory } = read;
    return { tabId, available: true, revision: memory.revision, enabled: memory.enabled, noteCount: memory.notes.length, pendingCount: memory.pendingCopies.length,
      handoverSuppressed: memory.handoverSuppressed, hasReceipt: memory.receipt !== null };
  } catch (error) { return { tabId, available: false, reason: `Saved notes unavailable: ${plainReadReason(error)}` }; }
}
/** For the page's state message: the selected tab's summary. */
export function memoryState(tabId?: string) {
  if (!dataRoot || !tabId) return { available: false, reason: "No tab is selected" };
  return memorySummary(tabId);
}
export const memoryChangedMessage = (tabId: string) => ({ type: "memoryChanged", ...memorySummary(tabId) });

function memoryList() {
  const live = workspaces.projects.flatMap((project) => project.tabs.map((tab) => ({ tabId: tab.id, tabName: tab.name, projectName: project.name })));
  const stored = new Map(memoryStoreFor(dataRoot).listTabs().map((entry) => [entry.tabId, entry]));
  const fallback = { available: true, revision: 0, enabled: true, noteCount: 0, hasReceipt: false, handoverSuppressed: false, pendingCount: 0 };
  const tabs = live.map((tab) => ({ ...tab, removed: false, ...(stored.get(tab.tabId) ?? { tabId: tab.tabId, ...fallback }) }));
  for (const entry of stored.values()) if (!live.some((tab) => tab.tabId === entry.tabId)) tabs.push({ tabId: entry.tabId, tabName: "(removed tab)", projectName: "", removed: true, ...entry });
  return tabs;
}
// A removed tab has no folder or project any more: only the parts of a context the notes themselves use.
const memoryRemovedContext = (tabId: string): HandoverContext => ({ dataRoot, tabId, folder: "", projectId: "", projectName: "", tabName: "", vaultRoot: null });

function memoryDetail(tabId: string) {
  const live = tabLocation(tabId), read = memoryStoreFor(dataRoot).read(tabId);
  const base = { tabId, tabName: live?.tab.name ?? "(removed tab)", removed: !live };
  if (!read.available) return { ...base, available: false, reason: read.reason };
  const { memory } = read;
  const ctx = memoryHandoverContext(tabId);
  const handover = !ctx ? { state: "retired" as const } : readHandover(ctx);
  return { ...base, available: true, revision: memory.revision, enabled: memory.enabled, notes: memory.notes, handover,
    pendingCopies: memory.pendingCopies, copies: memory.receipt ? { savedAt: memory.receipt.savedAt, vault: memory.receipt.vaultPath !== null } : null };
}

export const TAB_REMOVED = "That tab was removed.";
async function memoryWrite(type: string, message: Record<string, any>) {
  const { tabId, expectedRevision } = message;
  assertRevision(expectedRevision);
  const store = memoryStoreFor(dataRoot), removedOk = MEMORY_MESSAGES[type].removedOk === true;
  // A page change that waits behind another (or on a locked file) is refused if the tab's folder or the notes vault changed in the meantime.
  const live = memoryHandoverContext(tabId), ctx = live ? { ...live, isCurrent: memoryScope(tabId), lost: (() => { const loss = memoryScopeLoss(tabId); return () => loss()?.reason ?? null; })() } : memoryRemovedContext(tabId);
  // Every change to a tab's memory waits its turn behind a running handover edit, delete or retry (and the other way round), so each of them can always record its result.
  // The tab is looked at again when the turn comes, right before the write: a tab removed while this waited takes no change except the two a removed tab allows.
  const queued = <T>(task: () => T | Promise<T>): Promise<T> => memoryExclusive(tabId, async () => { if (!removedOk && !tabLocation(tabId)) throw new Error(TAB_REMOVED); return task(); });
  switch (type) {
    case "addMemoryNote": return queued(() => addNoteOnce(store, tabId, expectedRevision, message));
    case "editMemoryNote": return queued(() => editNoteOnce(store, tabId, expectedRevision, message));
    case "deleteMemoryNote": return queued(() => ({ revision: store.deleteNote(tabId, expectedRevision, message.noteId).revision }));
    case "setMemoryEnabled": return queued(() => ({ revision: store.setEnabled(tabId, expectedRevision, message.enabled).revision }));
    // What a copy change did is decided here, once (memory-outcome.ts), and sent as `outcome`; the page only words it.
    case "resolveMemoryCopy": return queued(() => ({ revision: resolvePending(ctx, { expectedRevision, pendingId: message.pendingId }).revision, outcome: "applied" }));
    case "editMemoryHandover": {
      const result = await queued(() => editHandover(ctx, { expectedRevision, sourceHash: message.sourceHash, content: message.content }));
      return { revision: result.revision, ok: result.ok, changeResult: result, outcome: copyEffect(result, expectedRevision) };
    }
    case "deleteMemoryHandover": {
      const result = await queued(() => deleteHandover(ctx, { expectedRevision, sourceHash: message.sourceHash }));
      return { revision: result.revision, ok: result.ok, changeResult: result, outcome: copyEffect(result, expectedRevision) };
    }
    default: {
      const result = await queued(() => retryPending(ctx, { expectedRevision }));
      return { revision: result.revision, ok: result.results.every((item) => item.status !== "failed") && result.recorded.ok, retry: result, outcome: retryEffect(result, expectedRevision) };
    }
  }
}

// What reaches the page is always a plain sentence, for every owner message, reads and writes alike, including the store being opened: a thrown system
// error (a full disk, a denied read) names a private path and is never sent raw. Our own plain refusals pass through unchanged.
function plainFailure(error: unknown, write: boolean): Error {
  const reason = plainReason(error);
  if (error instanceof Error && error.message === reason) return error;
  return new Error(write ? reason : plainReadReason(error));
}
export function memoryMessages(): Array<[string, MessageHandler]> {
  return Object.entries(MEMORY_MESSAGES).map(([type, spec]): [string, MessageHandler] => [type, (ws, message) => handleMemory(type, spec, ws, message).catch((error) => {
    const plain = plainFailure(error, spec.write), noteId = (error as { noteId?: unknown } | null)?.noteId;
    // A refusal for a draft the server already saved says which note it is, so the page never loses the link.
    if (typeof noteId === "string") { sendError(ws, plain.message, { ...chatRequestErrorDetails(message as { type: string }), noteId }); return; }
    throw plain;
  })]);
}
async function handleMemory(type: string, spec: (typeof MEMORY_MESSAGES)[string], ws: Parameters<MessageHandler>[0], message: Parameters<MessageHandler>[1]): Promise<void> {
  // clients contains only connections admitted by index.ts's host/origin/app-key checks.
  if (!clients.has(ws)) throw new Error("An authenticated owner page connection is required");
  id(message.requestId);
  memoryExactKeys(message, spec.keys, spec.optional);
  if (type === "listMemory") { ws.send(JSON.stringify({ type: "memoryList", requestId: message.requestId, tabs: memoryList() })); return; }
  assertTabId(message.tabId);
  if (message.draftId !== undefined) assertDraftId(message.draftId);
  const live = tabLocation(message.tabId);
  if (live && spec.write && message.tabId !== selectedTabId) throw new Error("Select this tab before changing its saved notes");
  if (!live) {
    if (!memoryStoreFor(dataRoot).exists(message.tabId)) throw new Error("Unknown tab");
    if (!spec.removedOk) throw new Error("This tab was removed. Its saved notes can only be read or deleted.");
  }
  if (!spec.write) { ws.send(JSON.stringify({ type: "memory", requestId: message.requestId, ...memoryDetail(message.tabId) })); return; }
  const done = await memoryWrite(type, message);
  // Every page hears of the change before the answer is composed from the files, so the answer and the broadcast agree.
  broadcast(memoryChangedMessage(message.tabId)); broadcast(stateMessage());
  ws.send(JSON.stringify({ type: "memory", requestId: message.requestId, ok: true, ...memoryDetail(message.tabId), ...done, notice: memoryRunningNote(message.tabId) }));
}
