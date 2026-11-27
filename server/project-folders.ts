import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

import { DATA_FOLDERS, SETTINGS_FILE } from "./data-layout.ts";

export const INTERNAL_DATA_ENTRIES = [...Object.values(DATA_FOLDERS), SETTINGS_FILE];

export function isInternalDataPath(root: string, folder: string): boolean {
  const canonicalRoot = realpathSync(root);
  const within = relative(canonicalRoot, folder);
  if (within === "") return true;
  return INTERNAL_DATA_ENTRIES.some((name) => {
    let boundary = join(canonicalRoot, name);
    try { boundary = realpathSync(boundary); } catch { /* a missing internal folder is still reserved */ }
    const rel = relative(boundary, folder);
    return rel === "" || rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
  });
}
