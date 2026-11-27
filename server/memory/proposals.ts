// An AI change to memory is a PROPOSAL: the Leader sends only the change, the server computes the complete Before and After the owner sees,
// and nothing is written until the owner's Allow (in every permission mode). Ids, paths and scope are never the Leader's to choose.
import { editHandover, deleteHandover, readHandover, type ChangeResult, type HandoverContext } from "./handovers.ts";
import { assertRevision, sha256, validateHandoverContent, validateNoteInput, validateNoteList, type MemoryNote } from "./schema.ts";
import { memoryStoreFor } from "./store.ts";

export type MemoryChange =
  | { action: "addNote"; revision: number; note: { title: string; body: string } }
  | { action: "editNote"; revision: number; noteId: string; note: { title: string; body: string } }
  | { action: "deleteNote"; revision: number; noteId: string }
  | { action: "editHandover"; revision: number; sourceHash: string; content: string }
  | { action: "deleteHandover"; revision: number; sourceHash: string }
  | { action: "setEnabled"; revision: number; enabled: boolean };
export type MemoryProposal = { change: MemoryChange; tabId: string; instance: object; before: string; after: string; scopeDigest: string; summary: string };
export type MemoryApplied = { action: MemoryChange["action"]; revision: number; handover?: ChangeResult };

const KEYS: Record<MemoryChange["action"], string[]> = {
  addNote: ["note"], editNote: ["noteId", "note"], deleteNote: ["noteId"], editHandover: ["sourceHash", "content"], deleteHandover: ["sourceHash"], setEnabled: ["enabled"],
};
const LABEL: Record<MemoryChange["action"], string> = {
  addNote: "Add a note", editNote: "Edit a note", deleteNote: "Delete a note", editHandover: "Edit the latest handover", deleteHandover: "Delete the latest handover", setEnabled: "Switch saved notes on or off",
};
// A handover shown twice (Before and After) is the largest card: 2 x 100000 bytes plus the labels.
export const MEMORY_CARD_LIMIT = 300_000;
const STALE = "The saved notes changed since you read them. Read them again, then propose the change again.";
const noteText = (note: Pick<MemoryNote, "title" | "body">) => `Title: ${note.title}\n\n${note.body}`;

function strictKeys(value: unknown, keys: string[]): asserts value is Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    throw new Error(`A memory change has exactly these fields: ${keys.join(", ")}`);
  }
}
/** Validate `raw`, read the real current state and build the exact preview. Throws a plain reason for anything it will not do. */
export function prepareMemoryProposal(ctx: HandoverContext, instance: object, raw: unknown, card = true): MemoryProposal {
  const action = (raw as { action?: unknown } | null)?.action as MemoryChange["action"];
  if (typeof action !== "string" || !Object.hasOwn(KEYS, action)) throw new Error("Unknown memory action");
  strictKeys(raw, ["action", "revision", ...KEYS[action]]);
  const change = raw as MemoryChange;
  assertRevision(change.revision);
  const stored = memoryStoreFor(ctx.dataRoot).read(ctx.tabId);
  if (!stored.available) throw new Error(stored.reason);
  const { memory } = stored;
  if (memory.revision !== change.revision) throw new Error(STALE);
  // Off means off: nothing but the switch itself can change while the owner has notes switched off.
  if (!memory.enabled && action !== "setEnabled") throw new Error("Saved notes are switched off for this tab. Ask the owner to switch them on first.");
  let before = "", after = "", extra = "", handoverHash: string | null = null;
  if (action === "addNote" || action === "editNote") {
    const value = validateNoteInput((change as { note: unknown }).note);
    const existing = action === "editNote" ? memory.notes.find((note) => note.id === (change as { noteId: unknown }).noteId) : undefined;
    if (action === "editNote" && !existing) throw new Error("That note no longer exists");
    validateNoteList(action === "addNote" ? [...memory.notes, { id: "new", ...value, createdAt: "", updatedAt: "" }]
      : memory.notes.map((note) => (note === existing ? { ...note, ...value } : note)));
    before = existing ? noteText(existing) : "(no note)"; after = noteText(value);
  } else if (action === "deleteNote") {
    const existing = memory.notes.find((note) => note.id === (change as { noteId: unknown }).noteId);
    if (!existing) throw new Error("That note no longer exists");
    before = noteText(existing); after = "(this note is deleted)";
  } else if (action === "setEnabled") {
    const { enabled } = change as { enabled: unknown };
    if (typeof enabled !== "boolean") throw new Error("Use saved notes must be on or off");
    before = `Use saved notes: ${memory.enabled ? "on" : "off"}`; after = `Use saved notes: ${enabled ? "on" : "off"}`;
  } else {
    const current = readHandover(ctx);
    if (current.state === "unavailable") throw new Error(current.reason);
    if (current.state !== "present") throw new Error("There is no saved handover to change");
    if (current.revision !== change.revision) throw new Error(STALE);
    if (current.hash !== (change as { sourceHash: unknown }).sourceHash) throw new Error("The handover changed since you read it. Read the notes again, then propose the change again.");
    handoverHash = current.hash; before = current.content;
    if (action === "editHandover") {
      after = validateHandoverContent((change as { content: unknown }).content);
      extra = "\nThis also changes the project copy and, when the app made one, the connected vault copy.";
    } else {
      after = "(this handover is deleted)";
      extra = "\nThis also deletes the project copy and the app-made vault copy. An older shared handover of the folder is hidden for this tab and left in place.";
    }
  }
  const summary = `Memory change: ${LABEL[action]}\nScope: This tab (${ctx.tabName})${extra}\nBefore:\n${before}\n\nAfter:\n${after}`;
  if (card && summary.length > MEMORY_CARD_LIMIT) throw new Error("The preview is larger than an approval card can show in full; propose a smaller change");
  const scopeDigest = sha256(JSON.stringify({ revision: memory.revision, enabled: memory.enabled, handoverHash, notes: memory.notes.map((note) => [note.id, note.updatedAt]) }));
  return { change: structuredClone(change), tabId: ctx.tabId, instance, before, after, scopeDigest, summary };
}

/** Write the approved change. Everything is read and checked again first, so a stale approval changes nothing. */
export async function applyApprovedMemoryChange(ctx: HandoverContext, proposal: MemoryProposal, current: { tabId: string; instance: object }, allowed: boolean): Promise<MemoryApplied> {
  if (!allowed) throw new Error("The user denied this action");
  if (current.tabId !== proposal.tabId || current.instance !== proposal.instance || ctx.tabId !== proposal.tabId) throw new Error("The Leader instance or tab changed");
  const fresh = prepareMemoryProposal(ctx, proposal.instance, proposal.change);
  if (fresh.scopeDigest !== proposal.scopeDigest || fresh.before !== proposal.before || fresh.after !== proposal.after) throw new Error("The saved notes changed while approving");
  const change = proposal.change, store = memoryStoreFor(ctx.dataRoot);
  switch (change.action) {
    case "addNote": return { action: change.action, revision: store.addNote(ctx.tabId, change.revision, change.note).revision };
    case "editNote": return { action: change.action, revision: store.editNote(ctx.tabId, change.revision, change.noteId, change.note).revision };
    case "deleteNote": return { action: change.action, revision: store.deleteNote(ctx.tabId, change.revision, change.noteId).revision };
    case "setEnabled": return { action: change.action, revision: store.setEnabled(ctx.tabId, change.revision, change.enabled).revision };
    case "editHandover": { const handover = await editHandover(ctx, { expectedRevision: change.revision, sourceHash: change.sourceHash, content: change.content }); return { action: change.action, revision: handover.revision, handover }; }
    case "deleteHandover": { const handover = await deleteHandover(ctx, { expectedRevision: change.revision, sourceHash: change.sourceHash }); return { action: change.action, revision: handover.revision, handover }; }
  }
}
