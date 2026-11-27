// One memory file per tab: <dataRoot>/config/memory/tab-<tabId>.json. Reading never writes; every write names the revision it saw.
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { createSafeFiles, type FileIo } from "./files.ts";
import { MAX_MEMORY_FILE_BYTES, assertRevision, assertTabId, emptyMemory, validateMemoryFile, validateNoteInput, type MemoryFile } from "./schema.ts";

export type MemoryRead = { available: true; exists: boolean; memory: MemoryFile } | { available: false; reason: string };
export type MemorySummary = { tabId: string } & ({ available: true; revision: number; enabled: boolean; noteCount: number; hasReceipt: boolean; handoverSuppressed: boolean; pendingCount: number } | { available: false; reason: string });
const MAX_TABS_LISTED = 2000;
const NAME = /^tab-([a-z0-9]+(?:-[a-z0-9]+)*)\.json$/;

// What the owner may be told about a file that cannot be used. Never a raw error: a system error names a path and a parser error quotes the
// file's own text. Our own fixed refusals (too large, hard link, newer version, malformed) are plain words already and stay. The log line
// carries the kind of error only.
export function plainReadReason(error: unknown): string {
  const e = error as { code?: unknown; name?: unknown; message?: unknown } | null, message = typeof e?.message === "string" ? e.message : "";
  console.warn(`memory store read failed: ${typeof e?.code === "string" ? e.code : typeof e?.name === "string" ? e.name : "error"}`);
  if (e instanceof SyntaxError) return "The saved notes file is damaged or from a newer version.";
  if (typeof e?.code === "string" || !message || /[\\/]|\b[A-Za-z]:/.test(message)) return "The saved notes file could not be read.";
  return message;
}

export function createMemoryStore(dataRoot: string, options: { io?: Partial<FileIo> } = {}) {
  const files = createSafeFiles(dataRoot, { allowRootLink: true, io: options.io });
  const directory = join(resolve(dataRoot), "config", "memory");
  const fileOf = (tabId: string) => { assertTabId(tabId); return join(directory, `tab-${tabId}.json`); };

  function read(tabId: string): MemoryRead {
    try {
      const bytes = files.read(fileOf(tabId), MAX_MEMORY_FILE_BYTES);
      if (bytes === null) return { available: true, exists: false, memory: emptyMemory() };
      return { available: true, exists: true, memory: validateMemoryFile(JSON.parse(bytes.toString("utf8"))) };
    } catch (error) { return { available: false, reason: `Saved notes unavailable: ${plainReadReason(error)}` }; }
  }
  // The one write path. expectedRevision null means "whatever is stored now" and is only for the app's own records (a Save receipt).
  function update(tabId: string, expectedRevision: number | null, change: (memory: MemoryFile) => void): MemoryFile {
    if (expectedRevision !== null) assertRevision(expectedRevision);
    const before = read(tabId);
    if (!before.available) throw new Error(before.reason);
    if (expectedRevision !== null && before.memory.revision !== expectedRevision) throw new Error("These notes changed since you opened them. Reload and try again.");
    if (before.memory.revision === Number.MAX_SAFE_INTEGER) throw new Error("These notes cannot be changed again: the revision counter is used up");
    const next = structuredClone(before.memory);
    change(next);
    next.revision = before.memory.revision + 1;
    const checked = validateMemoryFile(next);
    const bytes = JSON.stringify(checked, null, 2) + "\n";
    if (Buffer.byteLength(bytes, "utf8") > MAX_MEMORY_FILE_BYTES) throw new Error("These notes are too large to save");
    files.write(fileOf(tabId), bytes);
    return checked;
  }
  const now = () => new Date().toISOString();
  const findNote = (memory: MemoryFile, noteId: unknown) => {
    const note = memory.notes.find((item) => item.id === noteId);
    if (!note) throw new Error("That note no longer exists");
    return note;
  };

  return {
    files, read, update,
    /** Current revision for a bound Save; throws when the notes cannot be read. */
    currentRevision(tabId: string): number {
      const result = read(tabId);
      if (!result.available) throw new Error(result.reason);
      return result.memory.revision;
    },
    listTabs(): MemorySummary[] {
      const summaries: MemorySummary[] = [];
      for (const name of files.names(directory, MAX_TABS_LISTED)) {
        const tabId = NAME.exec(name)?.[1];
        if (!tabId) continue;
        const result = read(tabId);
        summaries.push(!result.available ? { tabId, available: false, reason: result.reason }
          : { tabId, available: true, revision: result.memory.revision, enabled: result.memory.enabled, noteCount: result.memory.notes.length,
            hasReceipt: result.memory.receipt !== null, handoverSuppressed: result.memory.handoverSuppressed, pendingCount: result.memory.pendingCopies.length });
      }
      return summaries.sort((a, b) => a.tabId.localeCompare(b.tabId));
    },
    /** True when the owner deleted this tab's handover (a failed read hides nothing: the handover then shows as before). */
    handoverSuppressed(tabId: string): boolean {
      const result = read(tabId);
      return result.available && result.memory.handoverSuppressed;
    },
    /** True when anything at all sits at this tab's memory path, even an unreadable file or a link: an id must not be reused over it. */
    exists(tabId: string): boolean {
      try { files.check(fileOf(tabId)); lstatSync(fileOf(tabId)); return true; }
      catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
    },
    /** True when the tab has notes, a receipt, a suppressed handover, a pending copy, the switch off, or a file the app cannot read. */
    touched(tabId: string): boolean {
      const result = read(tabId);
      if (!result.available) return true;
      const { notes, receipt, enabled, handoverSuppressed, pendingCopies } = result.memory;
      return notes.length > 0 || receipt !== null || !enabled || handoverSuppressed || pendingCopies.length > 0;
    },
    addNote(tabId: string, expectedRevision: number, input: unknown): MemoryFile {
      const value = validateNoteInput(input);
      return update(tabId, expectedRevision, (memory) => {
        let id = randomUUID();
        while (memory.notes.some((note) => note.id === id)) id = randomUUID();
        memory.notes.push({ id, ...value, createdAt: now(), updatedAt: now() });
      });
    },
    editNote(tabId: string, expectedRevision: number, noteId: string, input: unknown): MemoryFile {
      const value = validateNoteInput(input);
      return update(tabId, expectedRevision, (memory) => { Object.assign(findNote(memory, noteId), value, { updatedAt: now() }); });
    },
    deleteNote(tabId: string, expectedRevision: number, noteId: string): MemoryFile {
      return update(tabId, expectedRevision, (memory) => { findNote(memory, noteId); memory.notes = memory.notes.filter((note) => note.id !== noteId); });
    },
    setEnabled(tabId: string, expectedRevision: number, enabled: unknown): MemoryFile {
      if (typeof enabled !== "boolean") throw new Error("Use saved notes must be on or off");
      return update(tabId, expectedRevision, (memory) => { memory.enabled = enabled; });
    },
  };
}

export type MemoryStore = ReturnType<typeof createMemoryStore>;
const stores = new Map<string, MemoryStore>();
/** The app's store for a data root; one per root so every caller sees the same pinned root. */
export function memoryStoreFor(dataRoot: string): MemoryStore {
  const key = resolve(dataRoot).toLowerCase();
  let store = stores.get(key);
  if (!store) { store = createMemoryStore(dataRoot); stores.set(key, store); }
  return store;
}
