import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import unzipper from "unzipper";
import { createMemoryStore, memoryStoreFor } from "../server/memory/store.ts";
import { buildMemoryExport } from "../server/memory/export.ts";
import { assertSafeEntryName } from "../server/memory/zip.ts";
import { scratchDir } from "./temp-root.ts";

// Fix round 1, part 2: export folder names (F20) and plain reasons that never carry a path or file text (F19). Temp data roots only.
const WHEN = new Date(Date.UTC(2026, 10, 26, 13, 45, 30));
const paths = async (zip: Buffer) => (await unzipper.Open.buffer(zip)).files.map((entry: any) => entry.path as string);
const SEPARATORS = /[\/]/;

test("MM fix2 F20: an all-tabs export gives every tab a safe, unique folder name (con, nul, aux, com1 and a plain one)", async () => {
  const root = scratchDir("cc-mmf2-data-"), store = memoryStoreFor(root);
  const ids = ["con", "nul", "aux", "com1", "a", "alpha-dev"];
  for (const id of ids) store.addNote(id, store.currentRevision(id), { title: "Note", body: `body of ${id}` });
  const result = buildMemoryExport(root, ids.map((tabId) => ({ tabId, ctx: null })), true, WHEN);
  assert.ok(result.ok, JSON.stringify(result));
  const names = await paths(result.bytes), folders = names.map((name) => name.split("/")[0]);
  assert.equal(names.length, ids.length, "every tab's note is in the zip");
  for (const folder of folders) assert.doesNotMatch(folder, /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i, `${folder} is not a Windows device name`);
  assert.equal(new Set(folders.map((folder) => folder.toLowerCase())).size, folders.length, "folder names are unique ignoring case");
  assert.deepEqual([...folders].sort(), ["_aux", "_com1", "_con", "_nul", "a", "alpha-dev"], "device names are prefixed, normal ids are unchanged");
  assert.ok(names.includes("alpha-dev/Note.md"), "a normal tab keeps its folder name");
});

test("MM fix2 F20: the folder allocator makes a. A and a safe and unique, and the ZIP name check refuses the same reserved names", async () => {
  const { nameAllocator } = await import("../server/memory/export.ts") as any;
  const next = nameAllocator("");
  const got = ["con", "nul", "a.", "A", "a", "A"].map((id) => next(id));
  assert.deepEqual(got.slice(0, 2), ["_con", "_nul"]);
  assert.equal(new Set(got.map((name: string) => name.toLowerCase())).size, got.length, `unique ignoring case: ${got.join(", ")}`);
  for (const name of got) assert.doesNotMatch(name, /[. ]$/, `${name} has no trailing dot or space`);
  for (const bad of ["con/x.md", "a/NUL.txt", "COM1/x.md", "lpt\u00b9/x.md", "Aux.tar/x.md", "a/b./c.md"]) assert.throws(() => assertSafeEntryName(bad), /not safe to write/, bad);
  for (const good of ["conx/y.md", "_con/Note.md", "console/Note.md", "a/Latest handover.md"]) assert.doesNotThrow(() => assertSafeEntryName(good), good);
});

test("MM fix2 F19: a denied read and a malformed file give plain reasons with no path and no file text", () => {
  const root = scratchDir("cc-mmf2-data-");
  memoryStoreFor(root).addNote("alpha-dev", 0, { title: "t", body: "b" });
  const denied = createMemoryStore(root, { io: { beforeOpen: (file: string) => { throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), { code: "EACCES" }); } } }).read("alpha-dev");
  assert.equal(denied.available, false);
  const reason = (denied as { reason: string }).reason;
  assert.doesNotMatch(reason, SEPARATORS, `no path separator: ${reason}`); assert.doesNotMatch(reason, /EACCES|permission denied|alpha-dev\.json/, reason);
  assert.equal(reason, "Saved notes unavailable: The saved notes file could not be read.");
  mkdirSync(join(root, "config", "memory"), { recursive: true });
  writeFileSync(join(root, "config", "memory", "tab-bad-json.json"), '{ "secret": "PARSED-TEXT-1f3a" not json');
  const damaged = memoryStoreFor(root).read("bad-json") as { available: boolean; reason: string };
  assert.equal(damaged.available, false);
  assert.doesNotMatch(damaged.reason, SEPARATORS); assert.doesNotMatch(damaged.reason, /PARSED-TEXT|Unexpected|JSON|position/i, damaged.reason);
  assert.equal(damaged.reason, "Saved notes unavailable: The saved notes file is damaged or from a newer version.");
  // The export refuses the whole thing with the same plain words.
  const refused = buildMemoryExport(root, [{ tabId: "bad-json", ctx: null }], false, WHEN) as { ok: false; reason: string };
  assert.equal(refused.ok, false);
  assert.doesNotMatch(refused.reason, /PARSED-TEXT|Unexpected|EACCES/); assert.doesNotMatch(refused.reason, new RegExp(root.replace(/[\^$.*+?()[\]{}|]/g, "\$&")));
  assert.match(refused.reason, /damaged or from a newer version/);
});

test("MM fix2 F19: our own fixed refusals stay as they were, and a zip failure is one plain sentence", async () => {
  const { plainZipReason } = await import("../server/memory/export.ts") as any;
  assert.equal(plainZipReason(new Error("EPERM: operation not permitted, open 'C:/Users/me/secret.md'")), "The export file could not be built.");
  assert.equal(plainZipReason(new Error("The export has two files with the same name")), "The export has two files with the same name");
  const root = scratchDir("cc-mmf2-data-");
  mkdirSync(join(root, "config", "memory"), { recursive: true });
  writeFileSync(join(root, "config", "memory", "tab-new-ver.json"), JSON.stringify({ schemaVersion: 2 }));
  assert.match((memoryStoreFor(root).read("new-ver") as { reason: string }).reason, /newer version/);
});
