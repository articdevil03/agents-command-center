import { noteOwnEntryWrite } from "../own-writes.ts";
// Reading and removing a copy of a handover only while it still has the bytes the app last wrote.
import { closeSync, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { checkedPath } from "./publish.ts";
import { sha256 } from "./schema.ts";

// Hash of a regular, unlinked file now on disk, or null when it is not there. The size is checked before any byte is read.
export function hashOnDisk(path: string, limit: number): string | null {
  checkedPath(path);
  let info;
  try { info = lstatSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  if (!info.isFile() || info.size > limit) throw new Error("The file is not a plain file of a readable size");
  return sha256(readFileSync(path));
}

/**
 * Remove `path` only when it still holds `expectHash`. The file is opened once and its bytes are hashed from that descriptor; the path is
 * checked again (same file identity) and removed immediately after. Node cannot unlink "the open file" itself, so the few
 * instructions between that last check and the unlink are the platform's limit: a process that swaps the name in that gap
 * is outside what any pathname delete can prevent. Returns "gone" when nothing was there and "changed" when the bytes differ (nothing removed).
 */
export function removeIfUnchanged(path: string, limit: number, expectHash: string | null, remove: (path: string) => void): "removed" | "gone" | "changed" {
  checkedPath(path);
  let descriptor: number;
  try { descriptor = openSync(path, "r"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "gone"; throw error; }
  try {
    const opened = fstatSync(descriptor);
    if (!opened.isFile() || opened.nlink > 1 || opened.size > limit) throw new Error("The file is not a plain file of a readable size");
    if (expectHash === null || sha256(readFileSync(descriptor)) !== expectHash) return "changed";
    const named = lstatSync(path);
    if (named.isSymbolicLink() || !named.isFile() || (named.ino !== 0 && opened.ino !== 0 && (named.ino !== opened.ino || named.dev !== opened.dev))) return "changed";
    remove(path); noteOwnEntryWrite(path);
    return "removed";
  } finally { closeSync(descriptor); }
}
