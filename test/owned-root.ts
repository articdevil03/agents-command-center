import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { removeWithRetry } from "../scripts/mutation-proof.mjs";

// Shared removal of a test data root a test file created itself (test/pack-b-isolation.ts). A late writer (a server queue that drains, a timer)
// can write after the file's own cleanup hook ran, so the same removal also runs when the process exits. The deletion itself is the repo's one
// non-recursive walker (removeWithRetry): files first, then verified-empty directories, retry on locked handles, never through a link.

// The CANONICAL path (every link and 8.3 short name resolved) when `path` is a real directory strictly inside the canonical temp folder `temp`, else null.
// Spelling alone is not enough: a junction inside the temp folder that points elsewhere makes <temp>/alias/app spell as "inside" while being the real repo.
// A path or temp folder whose real path cannot be read is refused. Windows compares case-insensitively.
export function insideTemp(path: string, temp: string): string | null {
  let real: string, base: string;
  try { real = realpathSync.native(resolve(path)); base = realpathSync.native(resolve(temp)); }
  catch { return null; }
  const fold = (value: string): string => process.platform === "win32" ? value.toLowerCase() : value;
  const within = relative(fold(base), fold(real));
  if (!within || within === ".." || within.startsWith("..\\") || within.startsWith("../") || isAbsolute(within)) return null;
  try { return lstatSync(real).isDirectory() ? real : null; } catch { return null; }
}

function firstLink(directory: string): string | null {
  for (const name of readdirSync(directory)) {
    const file = join(directory, name), info = lstatSync(file);
    if (info.isSymbolicLink()) return file;
    if (info.isDirectory()) { const inner = firstLink(file); if (inner) return inner; }
  }
  return null;
}

function leftover(root: string, why: string): false {
  console.error(`TEMP_CLEANUP_LEFTOVER: root="${root}" error=${why}`);
  if (Number(process.exitCode ?? 0) === 0) process.exitCode = 1;
  return false;
}

// `owned` is false for a borrowed or inherited root: it is never touched. A root is removed only when it is provably ours: a direct child of the OS
// temp folder (the one it was made in: a test may change TEMP later), named with the prefix its creator used. Anything else (or a link inside it) is left in place and reported, never silent.
export function removeOwnedRoot(root: string, owned: boolean, prefix: string, parent: string, attempts = 41): boolean {
  if (!owned) return true;
  let info;
  try { info = lstatSync(root); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return true; return leftover(root, String(error)); }
  if (info.isSymbolicLink()) return leftover(root, "refusing linked test data root");
  try {
    if (!basename(root).startsWith(prefix) || resolve(dirname(root)).toLowerCase() !== resolve(parent).toLowerCase()) {
      return leftover(root, `not provably ours (expected a direct child of the temp folder named ${prefix}*)`);
    }
    const link = firstLink(root);
    if (link) return leftover(root, `refusing linked entry ${link}`);
  } catch (error) { return leftover(root, String(error)); }
  return removeWithRetry(root, attempts);
}

export function removeOwnedRootAtExit(root: string, owned: boolean, prefix: string, parent: string, attempts = 41): void {
  process.on("exit", () => { removeOwnedRoot(root, owned, prefix, parent, attempts); });
}
