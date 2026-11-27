// Memory manager: shapes, limits and validation. Owner text is Markdown, so line breaks and Unicode must survive byte for byte
// (the Work rules text validator rejects line breaks and is deliberately not reused).
import { createHash } from "node:crypto";
import { storedReason } from "./plain-reason.ts";

export const MEMORY_SCHEMA_VERSION = 1;
export const MAX_NOTES_PER_TAB = 20;
export const MAX_TITLE_CHARS = 80;
export const MAX_NOTE_BYTES = 8 * 1024;
export const MAX_COMBINED_NOTE_BYTES = 64 * 1024;
export const MAX_HANDOVER_BYTES = 100_000;
export const MAX_MEMORY_CONTEXT_BYTES = 512 * 1024;
export const MAX_MEMORY_FILE_BYTES = 256 * 1024;
export const MAX_PENDING_COPIES = 8;

export type MemoryNote = { id: string; title: string; body: string; createdAt: string; updatedAt: string };
export type NoteInput = { title: string; body: string };
// The handover itself stays in the project RESUME.md; this only remembers what the app last published, so a copy is touched only when it is still the app's own.
export type HandoverReceipt = { projectPath: string; projectHash: string; projectId: string; vaultPath: string | null; vaultHash: string | null; savedAt: string };
export type PendingCopy = { id: string; kind: "project" | "vault"; action: "write" | "delete"; path: string; expectHash: string | null; reason: string; at: string };
export type MemoryFile = {
  schemaVersion: 1; revision: number; enabled: boolean; notes: MemoryNote[];
  receipt: HandoverReceipt | null; handoverSuppressed: boolean; pendingCopies: PendingCopy[];
};

export function emptyMemory(): MemoryFile {
  return { schemaVersion: 1, revision: 0, enabled: true, notes: [], receipt: null, handoverSuppressed: false, pendingCopies: [] };
}
export const sha256 = (bytes: string | Buffer): string => createHash("sha256").update(bytes).digest("hex");

// Tab and tab-like ids are the app's own slugs; anything else never reaches a path.
export function assertTabId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) || value.length > 128) throw new Error("Unknown tab for memory");
}
export function assertRevision(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("A memory revision must be a whole number");
}

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
function plainText(value: unknown, what: string): asserts value is string {
  if (typeof value !== "string") throw new Error(`${what} must be text`);
  if (!value.isWellFormed()) throw new Error(`${what} has an invalid character`);
  if (CONTROL.test(value)) throw new Error(`${what} has a control character that cannot be saved`);
}
export function validateTitle(value: unknown): string {
  plainText(value, "A note title");
  if (/[\r\n\t]/.test(value)) throw new Error("A note title must be a single line");
  if (!value.trim()) throw new Error("A note title cannot be empty");
  if (value.length > MAX_TITLE_CHARS) throw new Error(`A note title can be at most ${MAX_TITLE_CHARS} characters`);
  return value;
}
export function validateBody(value: unknown): string {
  plainText(value, "A note");
  if (!value.trim()) throw new Error("A note cannot be empty");
  if (Buffer.byteLength(value, "utf8") > MAX_NOTE_BYTES) throw new Error(`A note can be at most ${MAX_NOTE_BYTES} bytes`);
  return value;
}
export function validateNoteInput(raw: unknown): NoteInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("A note needs a title and text");
  const keys = Object.keys(raw);
  if (keys.length !== 2 || !keys.includes("title") || !keys.includes("body")) throw new Error("A note has exactly a title and text");
  const { title, body } = raw as Record<string, unknown>;
  return { title: validateTitle(title), body: validateBody(body) };
}
export function validateHandoverContent(value: unknown): string {
  // Same contract as Save: any text except NUL, nonempty, at most 100000 bytes.
  if (typeof value !== "string" || !value.trim() || !value.isWellFormed() || value.includes("\u0000") || Buffer.byteLength(value, "utf8") > MAX_HANDOVER_BYTES) {
    throw new Error(`A handover must be nonempty text, at most ${MAX_HANDOVER_BYTES} bytes, without NUL characters`);
  }
  return value;
}
// Count and size limits for the whole list.
export function validateNoteList(notes: MemoryNote[]): void {
  if (notes.length > MAX_NOTES_PER_TAB) throw new Error(`A tab can keep at most ${MAX_NOTES_PER_TAB} notes`);
  let combined = 0;
  for (const note of notes) combined += Buffer.byteLength(note.body, "utf8");
  if (combined > MAX_COMBINED_NOTE_BYTES) throw new Error(`The notes of one tab can hold at most ${MAX_COMBINED_NOTE_BYTES} bytes together`);
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
function exactKeys(value: unknown, keys: string[], what: string): asserts value is Record<string, unknown> {
  if (!isObject(value)) throw new Error(`${what} is malformed`);
  const actual = Object.keys(value);
  if (actual.length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) throw new Error(`${what} is malformed`);
}
const text = (value: unknown, what: string, max = 4096): string => {
  if (typeof value !== "string" || !value || value.length > max || !value.isWellFormed()) throw new Error(`${what} is malformed`);
  return value;
};
const hashText = (value: unknown, what: string): string => {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw new Error(`${what} is malformed`);
  return value;
};
const nullable = <T>(value: unknown, read: (v: unknown) => T): T | null => (value === null ? null : read(value));

// A file that fails here is reported unavailable and left exactly as it is; it is never replaced by defaults.
export function validateMemoryFile(raw: unknown): MemoryFile {
  if (isObject(raw) && raw.schemaVersion !== MEMORY_SCHEMA_VERSION) {
    throw new Error(typeof raw.schemaVersion === "number" && raw.schemaVersion > MEMORY_SCHEMA_VERSION ? "This memory file was written by a newer version of the app" : "This memory file has an unknown version");
  }
  exactKeys(raw, ["schemaVersion", "revision", "enabled", "notes", "receipt", "handoverSuppressed", "pendingCopies"], "The memory file");
  assertRevision(raw.revision);
  if (typeof raw.enabled !== "boolean" || typeof raw.handoverSuppressed !== "boolean") throw new Error("The memory file is malformed");
  if (!Array.isArray(raw.notes) || !Array.isArray(raw.pendingCopies)) throw new Error("The memory file is malformed");
  const ids = new Set<string>();
  const notes = raw.notes.map((note): MemoryNote => {
    exactKeys(note, ["id", "title", "body", "createdAt", "updatedAt"], "A saved note");
    const id = text(note.id, "A note id", 64);
    if (ids.has(id)) throw new Error("The memory file repeats a note id");
    ids.add(id);
    return { id, title: validateTitle(note.title), body: validateBody(note.body), createdAt: text(note.createdAt, "A note date", 40), updatedAt: text(note.updatedAt, "A note date", 40) };
  });
  validateNoteList(notes);
  const receipt = nullable(raw.receipt, (value): HandoverReceipt => {
    exactKeys(value, ["projectPath", "projectHash", "projectId", "vaultPath", "vaultHash", "savedAt"], "The handover receipt");
    return { projectPath: text(value.projectPath, "A receipt path"), projectHash: hashText(value.projectHash, "A receipt hash"), projectId: text(value.projectId, "A receipt project", 128),
      vaultPath: nullable(value.vaultPath, (v) => text(v, "A receipt path")), vaultHash: nullable(value.vaultHash, (v) => hashText(v, "A receipt hash")), savedAt: text(value.savedAt, "A receipt date", 40) };
  });
  if (receipt && (receipt.vaultPath === null) !== (receipt.vaultHash === null)) throw new Error("The handover receipt is malformed");
  if (raw.pendingCopies.length > MAX_PENDING_COPIES) throw new Error("The memory file is malformed");
  const pendingCopies = raw.pendingCopies.map((entry): PendingCopy => {
    exactKeys(entry, ["id", "kind", "action", "path", "expectHash", "reason", "at"], "A pending copy");
    if (!["project", "vault"].includes(entry.kind as string) || !["write", "delete"].includes(entry.action as string)) throw new Error("A pending copy is malformed");
    return { id: text(entry.id, "A pending id", 64), kind: entry.kind as PendingCopy["kind"], action: entry.action as PendingCopy["action"], path: text(entry.path, "A pending path"),
      expectHash: nullable(entry.expectHash, (v) => hashText(v, "A pending hash")), reason: storedReason(text(entry.reason, "A pending reason", 600)), at: text(entry.at, "A pending date", 40) };
  });
  if (new Set(pendingCopies.map((entry) => entry.id)).size !== pendingCopies.length) throw new Error("The memory file repeats a pending id");
  return { schemaVersion: 1, revision: raw.revision, enabled: raw.enabled, notes, receipt, handoverSuppressed: raw.handoverSuppressed, pendingCopies };
}
