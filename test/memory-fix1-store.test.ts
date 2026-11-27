import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readdirSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratchDir } from "./temp-root.ts";
import { createSafeFiles } from "../server/memory/files.ts";
import { removeIfUnchanged } from "../server/memory/checked-copy.ts";
import { assertVaultOwner, publishFile } from "../server/memory/publish.ts";
import { recordSaveReceipt, retryPending } from "../server/memory/handovers.ts";
import { sha256 } from "../server/memory/schema.ts";
import { file, setup } from "./memory-fix1-helpers.ts";

const pend = (id: string, kind: "project" | "vault", action: "write" | "delete", path: string, expectHash: string | null) =>
  ({ id, kind, action, path, expectHash, reason: "failed", at: "2026-11-26T00:00:00.000Z" });
const failingVaultWrite = (x: ReturnType<typeof setup>) => { let writes = 0; return { ...x.ctx, io: { writeFileSync: (fd: number, text: string, enc: "utf8") => { if (++writes === 2) throw new Error("vault disk failed"); writeFileSync(fd, text, enc); } } }; };

test("F1 fix1: an owner edit of the vault note made while a retry waits to rename is never overwritten", async () => {
  const x = setup(); await x.saveLike("v1");
  let writes = 0;
  const ownerEdits = { ...x.ctx, io: { writeFileSync: (fd: number, text: string, enc: "utf8") => { writeFileSync(fd, text, enc); if (++writes === 2) writeFileSync(x.vaultPath, file(x.vaultPath) + "\nOWNER-LINE"); } } };
  const result = await x.edit("v2", ownerEdits);
  assert.equal(result.vault.status, "failed"); assert.match(result.vault.reason!, /vault copy was changed outside the app, left in place/);
  assert.match(file(x.vaultPath), /OWNER-LINE/); assert.equal(file(x.vaultPath).includes("v2"), false, "the owner's edit survived");
  assert.equal(x.memory().pendingCopies.length, 1, "the failed copy is a durable pending entry");
});

test("F1 fix1: a delete only removes the bytes it checked (an edit between the check and the delete keeps the file)", async () => {
  const x = setup(); await x.saveLike("v1");
  const racing = { ...x.ctx, remove: (path: string) => { if (path === x.own) writeFileSync(x.vaultPath, file(x.vaultPath) + "\nOWNER-LINE"); unlinkSync(path); } };
  const result = await x.remove(racing);
  assert.equal(result.project.status, "deleted"); assert.equal(result.vault.status, "failed");
  assert.match(file(x.vaultPath), /OWNER-LINE/, "the owner's note is still there");
  assert.deepEqual(x.memory().pendingCopies.map((e: any) => `${e.kind}:${e.action}`), ["vault:delete"]);
  const dir = scratchDir("cc-mm-rm-"), path = join(dir, "a.md");
  writeFileSync(path, "bytes");
  assert.equal(removeIfUnchanged(path, 100, sha256("other"), unlinkSync), "changed"); assert.ok(existsSync(path));
  assert.equal(removeIfUnchanged(path, 100, sha256("bytes"), unlinkSync), "removed"); assert.equal(existsSync(path), false);
  assert.equal(removeIfUnchanged(path, 100, sha256("bytes"), unlinkSync), "gone");
});

test("F2 fix1: a retry that waited while a Save wrote other text, or while the notes changed, writes nothing", async () => {
  const x = setup(); await x.saveLike("v1");
  assert.equal((await x.edit("v2", failingVaultWrite(x))).vault.status, "failed");
  let n = 0;
  const saveWins = { ...x.ctx, io: { writeFileSync: (fd: number, text: string, enc: "utf8") => { writeFileSync(fd, text, enc); if (++n === 1) writeFileSync(x.own, "B-FROM-A-SAVE"); } } };
  const first = await retryPending(saveWins, { expectedRevision: x.memory().revision });
  assert.equal(first.results[0].status, "failed"); assert.match(first.results[0].reason!, /changed while the copy was waiting/);
  assert.match(file(x.vaultPath), /v1$/, "the older text did not overwrite anything");
  writeFileSync(x.own, "v2");
  let m = 0;
  const notesChange = { ...x.ctx, io: { writeFileSync: (fd: number, text: string, enc: "utf8") => { writeFileSync(fd, text, enc); if (++m === 1) x.store.addNote(x.ctx.tabId, x.memory().revision, { title: "t", body: "b" }); } } };
  const second = await retryPending(notesChange, { expectedRevision: x.memory().revision });
  assert.equal(second.results[0].status, "failed"); assert.match(second.results[0].reason!, /changed since you opened/);
  assert.match(file(x.vaultPath), /v1$/, "a stale revision wrote nothing either");
});

test("F3 fix1: the delete is recorded BEFORE any file goes; if it cannot be recorded nothing is deleted", async () => {
  const x = setup(); await x.saveLike("v1");
  let during: unknown = null;
  const spy = { ...x.ctx, remove: (path: string) => { during ??= { hidden: x.memory().handoverSuppressed, pending: x.memory().pendingCopies.map((e: any) => `${e.kind}:${e.action}`) }; unlinkSync(path); } };
  const done = await x.remove(spy);
  assert.deepEqual(during, { hidden: true, pending: ["project:delete", "vault:delete"] }, "intent was on disk when the first file was removed");
  assert.equal(done.ok, true); assert.deepEqual(x.memory().pendingCopies, []);
  const y = setup(); await y.saveLike("v1");
  y.store.update(y.ctx.tabId, null, (m: any) => { for (let i = 0; i < 8; i++) m.pendingCopies.push(pend(`p${i}`, "project", "delete", join(y.ctx.folder, `other-${i}.md`), null)); });
  const refused = await y.remove();
  assert.equal(refused.ok, false); assert.equal(refused.recorded.ok, false); assert.match(refused.recorded.reason!, /Nothing was deleted/);
  assert.ok(existsSync(y.own) && existsSync(y.vaultPath), "both copies are still there");
  assert.equal(y.memory().handoverSuppressed, false, "and the fallback is not hidden by a half-done delete");
});

test("F5 fix1: a pending delete is never retried outside the connected vault or this tab's current folder", async () => {
  const x = setup(); await x.saveLike("v1");
  let locked = true;
  const lockedVault = { ...x.ctx, remove: (path: string) => { if (locked && path === x.vaultPath) throw new Error("vault file is locked"); unlinkSync(path); } };
  await x.remove(lockedVault);
  const elsewhere = scratchDir("cc-mm-vault2-");
  const other = await retryPending({ ...x.ctx, vaultRoot: elsewhere }, { expectedRevision: x.memory().revision });
  assert.equal(other.results[0].status, "left"); assert.match(other.results[0].reason!, /not in the connected notes vault/); assert.ok(existsSync(x.vaultPath));
  const y = setup(); await y.saveLike("v1");
  y.store.update(y.ctx.tabId, null, (m: any) => { m.pendingCopies.push(pend("p1", "project", "delete", y.own, sha256("v1"))); });
  const moved = await retryPending({ ...y.ctx, folder: scratchDir("cc-mm-proj2-") }, { expectedRevision: y.memory().revision });
  assert.equal(moved.results[0].status, "left"); assert.match(moved.results[0].reason!, /not in this tab's current folder/);
  assert.equal(file(y.own), "v1", "the old project copy was not touched");
  locked = false;
});

test("F6 fix1: a Save clears only the retries it replaced; a vault write that failed or was skipped keeps its entry", async () => {
  const x = setup(); await x.saveLike("v1");
  const other = join(x.ctx.folder, "elsewhere.md");
  x.store.update(x.ctx.tabId, null, (m: any) => { m.pendingCopies.push(pend("v", "vault", "write", x.vaultPath, sha256("x")), pend("p", "project", "delete", x.own, sha256("v1")), pend("o", "vault", "delete", other, sha256("y"))); });
  const save = (vaultText: string | null) => recordSaveReceipt(x.ctx, { projectPath: x.own, projectContent: "v3", vaultPath: x.vaultPath, vaultText });
  save(null);
  assert.deepEqual(x.memory().pendingCopies.map((e: any) => e.id).sort(), ["o", "v"], "the project retry this Save replaced is gone; the failed vault write and the unrelated one stay");
  save(x.vaultText("v3"));
  assert.deepEqual(x.memory().pendingCopies.map((e: any) => e.id), ["o"], "a successful vault write replaces only its own retry");
});

test("F7 fix1: a vault file larger than the app ever writes is refused before it is read", () => {
  const x = setup();
  mkdirSync(dirname(x.vaultPath), { recursive: true });
  writeFileSync(x.vaultPath, x.vaultText("fine")); assert.equal(assertVaultOwner(x.vaultPath, "alpha", "alpha-dev"), true);
  writeFileSync(x.vaultPath, x.vaultText("x".repeat(99_000)) + "y".repeat(150_000));
  assert.throws(() => assertVaultOwner(x.vaultPath, "alpha", "alpha-dev"), /larger than the app ever writes/);
  truncateSync(x.vaultPath, 300 * 1024 * 1024); // sparse: reading it would be 300 MB
  assert.throws(() => assertVaultOwner(x.vaultPath, "alpha", "alpha-dev"), /larger than the app ever writes/);
});

test("F8 fix1: a leaf swapped for a hard link or another file between the name check and the open is refused", () => {
  const root = scratchDir("cc-mm-root-"), outside = scratchDir("cc-mm-out-");
  writeFileSync(join(outside, "secret.txt"), "SECRET-BYTES"); writeFileSync(join(root, "a.txt"), "PUBLIC-BYTES");
  const linked = createSafeFiles(root, { io: { beforeOpen: (path) => { unlinkSync(path); linkSync(join(outside, "secret.txt"), path); } } });
  assert.throws(() => linked.read(join(root, "a.txt"), 1000), /one name|hard link/);
  writeFileSync(join(root, "b.txt"), "PUBLIC-BYTES");
  const swapped = createSafeFiles(root, { io: { beforeOpen: (path) => { unlinkSync(path); writeFileSync(path, "OTHER-BYTES!"); } } });
  assert.throws(() => swapped.read(join(root, "b.txt"), 1000), /replaced while it was opened/);
  assert.equal(createSafeFiles(root).read(join(root, "b.txt"), 1000)!.length, 12, "an untouched plain file still reads");
});

test("F13 fix1: a Leader that stops while its approved edit waits to rename writes nothing more", async () => {
  const x = setup(); await x.saveLike("v1");
  let calls = 0;
  const projectStop = await x.edit("v2", { ...x.ctx, isCurrent: () => ++calls < 2 });
  assert.equal(projectStop.project.status, "failed"); assert.match(projectStop.project.reason!, /Leader, the tab or the notes vault changed/);
  assert.equal(file(x.own), "v1"); assert.match(file(x.vaultPath), /v1$/);
  calls = 0;
  const vaultStop = await x.edit("v2", { ...x.ctx, isCurrent: () => ++calls < 4 });
  assert.equal(vaultStop.project.status, "saved"); assert.equal(vaultStop.vault.status, "failed"); assert.match(vaultStop.vault.reason!, /Leader, the tab or the notes vault changed/);
  assert.equal(file(x.own), "v2"); assert.match(file(x.vaultPath), /v1$/, "the vault copy was never replaced");
  assert.equal(x.memory().pendingCopies.length, 1, "what could not be written is a pending entry the owner sees");
  await assert.rejects(x.remove({ ...x.ctx, isCurrent: () => false }), /Leader, the tab or the notes vault changed/);
  assert.ok(existsSync(x.own) && existsSync(x.vaultPath) && x.memory().handoverSuppressed === false, "a stopped Leader deletes nothing and hides nothing");
});

test("F15 fix1: a handover publish that fails halfway leaves the old bytes and no temp file (a direct write would leave half a file)", async () => {
  const dir = scratchDir("cc-mm-pub-"), path = join(dir, "RESUME.md");
  await publishFile(path, "OLD-BYTES", () => {});
  const half = { writeFileSync: (fd: number, text: string, enc: "utf8") => { writeFileSync(fd, text.slice(0, 3), enc); throw new Error("disk full"); } };
  await assert.rejects(publishFile(path, "NEW-BYTES-THAT-ARE-LONGER", () => {}, half), /disk full/);
  assert.equal(file(path), "OLD-BYTES"); assert.deepEqual(readdirSync(dir), ["RESUME.md"]);
});
