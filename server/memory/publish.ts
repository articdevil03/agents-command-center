import { noteOwnEntryWrite } from "../own-writes.ts";
// Project and vault copies of a handover: the checked write used by Save and by the Memory manager, so both refuse the same things.
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, parse, relative, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { replaceFileAsync } from "../safe-file.ts";
import { MAX_HANDOVER_BYTES } from "./schema.ts";

// A vault handover is the text plus a small frontmatter; anything larger was not written by this app and is never loaded.
export const MAX_VAULT_FILE_BYTES = MAX_HANDOVER_BYTES + 64 * 1024;

// Synchronous validation and final rename keep app events from changing the binding between those steps.
// Each existing component is checked before use; newly created directories are never recursive.
export function checkedPath(candidate: string, createParents = false): void {
  const absolute = resolve(candidate), root = parse(absolute).root;
  let current = root;
  for (const part of relative(root, absolute).split(sep)) {
    current = join(current, part);
    let info;
    try { info = lstatSync(current); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (current === absolute) return;
      if (!createParents) return;
      mkdirSync(current); noteOwnEntryWrite(current); info = lstatSync(current);
    }
    if (info.isSymbolicLink() || info.nlink > 1 && info.isFile()) throw new Error("Save refuses links or junctions in its destination path");
    if (current === absolute ? !info.isFile() : !info.isDirectory()) throw new Error("Save destination is not a regular file path");
  }
}

// `io.writeFileSync` is the seam Save's tests use to inject a disk failure into the one write.
export type PublishIo = { writeFileSync: (descriptor: number, content: string, encoding: "utf8") => void };
export async function publishFile(destination: string, content: string, current: () => void, io: PublishIo = { writeFileSync }): Promise<void> {
  current(); checkedPath(destination, true);
  const temporary = join(dirname(destination), `.handover-${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, "wx", 0o600);
    noteOwnEntryWrite(temporary);
    io.writeFileSync(descriptor, content, "utf8");
    noteOwnEntryWrite(temporary);
    fsyncSync(descriptor); closeSync(descriptor); descriptor = undefined;
    await replaceFileAsync(temporary, destination, () => { current(); checkedPath(destination); });
    noteOwnEntryWrite(temporary); noteOwnEntryWrite(destination);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    try { unlinkSync(temporary); noteOwnEntryWrite(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
}

// True when an app-owned handover for exactly this project and tab is there; false when nothing is there; throws when something foreign is.
export function assertVaultOwner(path: string, projectId: string, tabId: string): boolean {
  checkedPath(path);
  let text: string;
  try {
    // Size first: an enlarged file is refused before a byte of it is loaded.
    if (lstatSync(path).size > MAX_VAULT_FILE_BYTES) throw new Error("The vault handover is larger than the app ever writes; it was left intact");
    text = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
  if (!text.startsWith("---\ntype: command-center-handover\n")) throw new Error("The vault destination is not an app-owned handover; it was left intact");
  const end = text.indexOf("\n---", 4);
  if (end < 0) throw new Error("The vault handover belongs to a different owner; it was left intact");
  const frontmatter = text.slice(4, end);
  const hasOwner = /^(?:projectId|tabId)(?::|\s|$)/m.test(frontmatter);
  for (const [key, expected] of [["projectId", projectId], ["tabId", tabId]]) {
    const entry = frontmatter.match(new RegExp(`^${key}:[ \t]*(.*)$`, "m"));
    let owner: unknown;
    try { owner = entry ? JSON.parse(entry[1]) : hasOwner ? null : expected; }
    catch { owner = null; }
    if (owner !== expected) throw new Error("The vault handover belongs to a different owner; it was left intact");
  }
  return true;
}

export function vaultDestination(path: string, projectId: string, tabId: string, legacy: string): string {
  try {
    if (assertVaultOwner(path, projectId, tabId)) return path;
    // Keep an earlier install's destination when its ownership permits it.
    if (legacy !== path) {
      try { if (assertVaultOwner(legacy, projectId, tabId)) return legacy; }
      catch { /* An unsafe or foreign old destination stays intact; use the new path. */ }
    }
    return path;
  }
  catch (error) {
    if (!(error instanceof Error) || !error.message.includes("different owner")) throw error;
    const hash = createHash("sha256").update(tabId).digest("hex").slice(0, 10);
    const distinct = path.replace(/ RESUME\.md$/, `-${hash} RESUME.md`);
    assertVaultOwner(distinct, projectId, tabId);
    return distinct;
  }
}
