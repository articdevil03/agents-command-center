import { realpathSync } from "node:fs";
import { dirname, basename, join, resolve } from "node:path";

const LEASE_MS = 10_000;

// Resolve the nearest existing ancestor, including after a file or directory was
// removed. Both sides use this key, so a junction spelling matches its target.
function pathKey(path: string): string {
  let ancestor = resolve(path);
  const missing: string[] = [];
  for (;;) {
    try { ancestor = realpathSync.native(ancestor); break; }
    catch {
      const parent = dirname(ancestor);
      if (parent === ancestor) break;
      missing.unshift(basename(ancestor)); ancestor = parent;
    }
  }
  return join(ancestor, ...missing).replace(/\\/g, "/").toLowerCase();
}

export function createOwnWrites(now: () => number = Date.now) {
  const entries = new Map<string, number>();
  function prune(at: number): void {
    for (const [path, until] of entries) if (until <= at) entries.delete(path);
  }
  return {
    note(path: string): void {
      const at = now(); prune(at);
      entries.set(pathKey(path), at + LEASE_MS);
    },
    matches(path: string): boolean {
      prune(now());
      if (!entries.size) return false;
      return entries.has(pathKey(path));
    },
    clear(): void { entries.clear(); },
  };
}

// Only live enabled watchers subscribe. Low-level writers remain independent of
// main/state, and disabled activity does no attribution work.
const listeners = new Set<(path: string) => void>();
export function observeOwnWrites(note: (path: string) => void): () => void {
  listeners.add(note);
  return () => { listeners.delete(note); };
}
export function noteOwnWrite(path: string): void {
  for (const note of listeners) note(path);
}

// A create/remove/rename also mutates its containing directory entry. Windows
// recursive watchers report that exact directory as a separate change. This
// registers two exact paths, never descendants or a whole-folder exemption.
export function noteOwnEntryWrite(path: string): void {
  noteOwnWrite(path);
  noteOwnWrite(dirname(path));
}
