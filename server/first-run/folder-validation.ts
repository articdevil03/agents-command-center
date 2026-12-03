import { noteOwnEntryWrite } from "../own-writes.ts";
import { accessSync, closeSync, constants, existsSync, lstatSync, openSync, readdirSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { validateFolderPath } from "../main/workspace.ts";

// Shared by the early check and Start. Windows accessSync alone does not prove ACL write access.
export function validateFirstRunFolder(value: unknown): string {
  const folder = validateFolderPath(value, "project folder");
  let current = resolve((value as string).trim());
  while (true) {
    if (lstatSync(current).isSymbolicLink()) throw new Error("Choose a project folder without links or junctions in its path.");
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  try { accessSync(folder, constants.R_OK); readdirSync(folder); }
  catch { throw new Error("Command Center cannot read this project folder."); }
  const probe = join(folder, `.command-center-setup-${randomUUID()}.tmp`);
  let created = false;
  try {
    accessSync(folder, constants.W_OK);
    const fd = openSync(probe, "wx"); created = true; noteOwnEntryWrite(probe); closeSync(fd);
  }
  catch { throw new Error("Command Center cannot write to this project folder."); }
  finally { if (created) cleanupProbe(probe); }
  return folder;
}

function cleanupProbe(probe: string, retryLater = true): void {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { unlinkSync(probe); noteOwnEntryWrite(probe); return; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      if (attempt < 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  if (existsSync(probe)) {
    console.warn("Project folder is valid, but its setup probe could not be removed:", probe);
    if (retryLater) setTimeout(() => cleanupProbe(probe, false), 100).unref();
  }
}
