// Safe file access for the memory store: every path is checked against a pinned owned root, links and hard links are refused,
// reads are bounded before any bytes load, and a write goes to an owned temp file first so the old bytes survive any failure.
import { closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { assertOwnedPath, resolveOwnedRoot } from "../owned-path.js";
import { replaceFile } from "../safe-file.ts";

// beforeOpen is the seam a test uses to swap the leaf between the check of its name and the open of it.
export type FileIo = { writeFileSync: (descriptor: number, bytes: string | Buffer) => void; beforeOpen: (file: string) => void };
export type SafeFiles = ReturnType<typeof createSafeFiles>;

function leafInfo(file: string) {
  try { return lstatSync(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
// A leaf must be a plain file with one name: a hard link could be the same bytes as something outside the root.
function assertPlainLeaf(file: string, info: ReturnType<typeof lstatSync>): void {
  if (info.isSymbolicLink() || !info.isFile()) throw new Error("Memory refuses a path that is not a plain file");
  if (info.nlink > 1) throw new Error("Memory refuses a file with more than one hard link");
}

export function createSafeFiles(rootDir: string, options: { allowRootLink?: boolean; io?: Partial<FileIo> } = {}) {
  const root = resolveOwnedRoot(rootDir, { allowRootLink: options.allowRootLink ?? false });
  const writeBytes = options.io?.writeFileSync ?? ((descriptor: number, bytes: string | Buffer) => writeFileSync(descriptor, bytes));
  const check = (path: string) => assertOwnedPath(root, path, { allowMissingLeaf: true }) as string;

  function ensureDirectory(directory: string): void {
    const target = check(directory);
    const parts = relative(root.path, target).split(sep).filter(Boolean);
    let current = root.path;
    for (const part of parts) {
      current = join(current, part);
      if (!leafInfo(current)) mkdirSync(current);
      assertOwnedPath(root, current);
      if (!lstatSync(current).isDirectory()) throw new Error("Memory refuses a path that is not a folder");
    }
  }

  return {
    root,
    check,
    /** Null when the file is not there. Throws for a link, a hard link, a non-file, a file over the bound or a read that changed underneath. */
    read(path: string, maxBytes: number): Buffer | null {
      const file = check(path), info = leafInfo(file);
      if (!info) return null;
      assertPlainLeaf(file, info);
      if (info.size > maxBytes) throw new Error(`This file is larger than ${maxBytes} bytes, so it is not read`);
      options.io?.beforeOpen?.(file);
      const descriptor = openSync(file, "r");
      try {
        const opened = fstatSync(descriptor);
        // The descriptor must be the very file lstat judged: a plain file with one name. Node exposes dev and ino on Windows too; where either is 0 the identity
        // check cannot be made and only the type, link count and size checks apply (best effort, a ponytail: ceiling).
        if (!opened.isFile() || opened.nlink > 1) throw new Error("Memory refuses a path that is not a plain file with one name");
        if (info.ino !== 0 && opened.ino !== 0 && (opened.ino !== info.ino || opened.dev !== info.dev)) throw new Error("The file was replaced while it was opened");
        if (opened.size !== info.size) throw new Error("The file changed while it was opened");
        const bytes = Buffer.alloc(info.size + 1);
        let size = 0;
        while (size < bytes.length) {
          const count = readSync(descriptor, bytes, size, bytes.length - size, null);
          if (!count) break;
          size += count;
        }
        if (size !== info.size) throw new Error("The file changed while it was read");
        const result = bytes.subarray(0, size);
        if (!Buffer.from(result.toString("utf8"), "utf8").equals(result)) throw new Error("The file is not valid UTF-8 text");
        check(file);
        return result;
      } finally { closeSync(descriptor); }
    },
    write(path: string, bytes: string | Buffer, beforeRename: () => void = () => {}): void {
      const file = check(path);
      ensureDirectory(dirname(file));
      const existing = leafInfo(file);
      if (existing) assertPlainLeaf(file, existing);
      const temporary = join(dirname(file), `.mm-${randomUUID()}.tmp`);
      let descriptor: number | undefined;
      try {
        descriptor = openSync(temporary, "wx", 0o600);
        writeBytes(descriptor, bytes);
        fsyncSync(descriptor); closeSync(descriptor); descriptor = undefined;
        beforeRename();
        check(file);
        const again = leafInfo(file);
        if (again) assertPlainLeaf(file, again);
        replaceFile(temporary, file);
      } finally {
        if (descriptor !== undefined) closeSync(descriptor);
        try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
    },
    /** Returns false when there was nothing to remove. */
    remove(path: string): boolean {
      const file = check(path), info = leafInfo(file);
      if (!info) return false;
      assertPlainLeaf(file, info);
      unlinkSync(file);
      return true;
    },
    /** Names in a folder, empty when it is missing; refuses a folder with more than `max` entries. */
    names(directory: string, max: number): string[] {
      const folder = check(directory);
      if (!leafInfo(folder)) return [];
      assertOwnedPath(root, folder);
      const names = readdirSync(folder);
      if (names.length > max) throw new Error("A memory folder holds more entries than the app reads");
      return names;
    },
  };
}
