// The Memory export: Markdown only. For each chosen tab, the manual notes (the body exactly as saved) and the latest handover (the project
// copy's text, never the vault file with its frontmatter). Nothing else is ever read here: no transcripts, settings, credentials, rule
// prompts, receipts or pending-copy data. The owner's "Use saved notes" switch only controls what the AI is given, so it does not limit an export.
import { readHandover, type HandoverContext } from "./handovers.ts";
import { memoryStoreFor } from "./store.ts";
import { buildZip, RESERVED_NAME, type ZipEntry } from "./zip.ts";

// label: the tab's name for the owner's eyes (the id when it has none). leftOut: plain phrases for what the zip does NOT contain.
export type ExportTab = { tabId: string; ctx: HandoverContext | null; label?: string };
export type ExportResult = { ok: true; bytes: Buffer; files: string[]; warnings: string[]; leftOut: string[] } | { ok: false; reason: string };

const UNSAFE = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩<>:"/\\|?*]/g;
const MAX_BASE_BYTES = 120;
const HANDOVER_TITLE = "Latest handover";
const UNREADABLE_ONLY = "Nothing was exported: a latest handover could not be read, and there are no saved notes to export.";

/** A title as a safe Windows and ZIP file name stem: no separators, drive letters, control characters, trailing dots or spaces, reserved names; never empty. */
export function safeFileBase(title: string): string {
  let base = String(title).normalize("NFC").replace(UNSAFE, "_").replace(/^[. ]+/, "");
  let kept = "";
  for (const character of base) { if (Buffer.byteLength(kept + character, "utf8") > MAX_BASE_BYTES) break; kept += character; }
  base = kept.replace(/[. ]+$/, "");
  if (!base) base = "Untitled";
  if (RESERVED_NAME.test(base.split(".")[0].trimEnd())) base = `_${base}`;
  return base;
}

// Names stay unique ignoring case (Windows folds it), so two titles that differ only in case, or that sanitize to the same stem, never share a file.
// Files and tab folders both come from here, so a tab called "con" or "A" next to "a" gets a safe, unique folder name too.
export function nameAllocator(extension = ".md") {
  const used = new Set<string>();
  return (title: string): string => {
    const base = safeFileBase(title);
    for (let n = 1; ; n++) {
      const name = `${n === 1 ? base : `${base} (${n})`}${extension}`;
      const key = name.normalize("NFC").toLowerCase();
      if (!used.has(key)) { used.add(key); return name; }
    }
  };
}

// Only these refusals are our own plain words; anything else becomes one plain sentence, never a raw error (it could carry a path).
const PLAIN_ZIP = /^(?:The export would hold more than \d+ files, so nothing was exported|The export is larger than 16 MiB, so nothing was exported|The export has two files with the same name|The export has a file name that is not safe to write)$/;
export const plainZipReason = (error: unknown): string => { const text = error instanceof Error ? error.message : ""; return PLAIN_ZIP.test(text) ? text : "The export file could not be built."; };

export function buildMemoryExport(dataRoot: string, tabs: ExportTab[], withFolders: boolean, now: Date): ExportResult {
  const store = memoryStoreFor(dataRoot), entries: ZipEntry[] = [], warnings: string[] = [], leftOut: string[] = [], folder = nameAllocator("");
  for (const { tabId, ctx, label } of tabs) {
    const memory = store.read(tabId);
    if (!memory.available) return { ok: false, reason: `Nothing was exported: the saved notes of ${tabId} cannot be read (${memory.reason})` };
    const name = nameAllocator(), prefix = withFolders ? `${folder(tabId)}/` : "";
    if (ctx) {
      const handover = readHandover(ctx);
      if (handover.state === "present") entries.push({ name: prefix + name(HANDOVER_TITLE), data: Buffer.from(handover.content, "utf8") });
      else if (handover.state === "unavailable") {
        warnings.push(`The latest handover of ${tabId} could not be read, so it is not in the export.`);
        leftOut.push(`the handover for ${label || tabId}, it could not be read`);
      }
    }
    for (const note of memory.memory.notes) entries.push({ name: prefix + name(note.title), data: Buffer.from(note.body, "utf8") });
  }
  // A handover that could not be read is not an absent one: with nothing else to export, say so instead of claiming there is nothing here.
  if (!entries.length) return { ok: false, reason: leftOut.length ? UNREADABLE_ONLY : "Nothing to export: there are no saved notes or handover here." };
  try { return { ok: true, bytes: buildZip(entries, now), files: entries.map((entry) => entry.name), warnings, leftOut }; }
  catch (error) { return { ok: false, reason: plainZipReason(error) }; }
}
