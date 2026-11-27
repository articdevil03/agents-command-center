import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratchDir } from "./temp-root.ts";
import { handoverPath, legacyHandoverPath } from "../server/changes.ts";
import { vaultHandoverPath, vaultHandoverText } from "../server/vault.ts";
import { createMemoryStore, memoryStoreFor } from "../server/memory/store.ts";
import { publishFile } from "../server/memory/publish.ts";
import { sha256 } from "../server/memory/schema.ts";
import { assertSaveBinding, deleteHandover, editHandover, readHandover, recordSaveReceipt, resolvePending, retryPending, type HandoverContext, type HandoverRead } from "../server/memory/handovers.ts";

type Present = Extract<HandoverRead, { state: "present" }>;
function setup(connected = true) {
  const dataRoot = scratchDir("cc-mm-data-"), folder = scratchDir("cc-mm-proj-"), vault = scratchDir("cc-mm-vault-");
  const ctx: HandoverContext = { dataRoot, tabId: "alpha-dev", folder, projectId: "alpha", projectName: "Alpha", tabName: "Dev", vaultRoot: connected ? vault : null };
  const own = handoverPath(folder, ctx.tabId), vaultPath = vaultHandoverPath(vault, "Alpha", "Dev"), store = memoryStoreFor(dataRoot);
  const vaultText = (content: string, tabId = "alpha-dev") => vaultHandoverText(content, "accept", "Alpha", "Dev", new Date().toISOString(), { projectId: "alpha", tabId })!;
  // What a successful Save leaves behind: the project file, the vault copy and the receipt.
  async function saveLike(content: string, withVault = true) {
    await publishFile(own, content, () => {});
    const text = withVault ? vaultText(content) : null;
    if (text) await publishFile(vaultPath, text, () => {});
    return recordSaveReceipt(ctx, { projectPath: own, projectContent: content, vaultPath: withVault ? vaultPath : null, vaultText: text });
  }
  const read = () => readHandover(ctx) as Present;
  const memory = (): any => { const r = store.read(ctx.tabId); assert.ok(r.available); return (r as any).memory; };
  const edit = (content: string, extra: Partial<{ expectedRevision: number; sourceHash: string }> = {}, c = ctx) => editHandover(c, { expectedRevision: memory().revision, sourceHash: read().hash, content, ...extra });
  const remove = (extra: Partial<{ expectedRevision: number; sourceHash: string }> = {}, c = ctx) => deleteHandover(c, { expectedRevision: memory().revision, sourceHash: read().hash, ...extra });
  return { ctx, own, vaultPath, store, saveLike, read, memory, edit, remove, vaultText };
}
const file = (path: string) => readFileSync(path, "utf8");

test("MM handover: reads own, then the shared fallback for any tab, full-size, and an oversized or missing one is explicit", async () => {
  const x = setup();
  assert.deepEqual(x.read(), { state: "none", suppressed: false, revision: 0 });
  assert.equal(existsSync(join(x.ctx.dataRoot, "config")), false, "reading wrote nothing");
  mkdirSync(dirname(legacyHandoverPath(x.ctx.folder)), { recursive: true });
  writeFileSync(legacyHandoverPath(x.ctx.folder), "older shared");
  assert.ok(x.read().state === "present" && x.read().source === "shared" && x.read().content === "older shared");
  const full = "é".repeat(50_000);
  await publishFile(x.own, full, () => {});
  assert.ok(x.read().source === "own" && Buffer.byteLength(x.read().content) === 100_000, "a 100,000 byte handover is read whole");
  writeFileSync(x.own, "x".repeat(100_001));
  const big = readHandover(x.ctx);
  assert.ok(big.state === "unavailable" && /larger than 100000/.test(big.reason), JSON.stringify(big));
});

test("MM handover: editing rewrites the project and the app's own vault copy, with new receipts and exact text", async () => {
  const x = setup();
  await x.saveLike("first handover");
  const before = x.memory(), content = "# Edited\r\n\r\nline ☃ \u{1F600}\n";
  const result = await x.edit(content);
  assert.equal(result.ok, true); assert.equal(result.project.status, "saved"); assert.equal(result.vault.status, "saved");
  assert.equal(file(x.own), content, "project copy has exactly the owner's text");
  const vault = file(x.vaultPath);
  assert.match(vault, /^---\ntype: command-center-handover\n[\s\S]*projectId: "alpha"\ntabId: "alpha-dev"\n/);
  assert.ok(vault.endsWith(`\n\n${content}`));
  const after = x.memory();
  assert.equal(after.revision, before.revision + 1);
  assert.equal(after.receipt.projectHash, sha256(content)); assert.equal(after.receipt.vaultHash, sha256(vault));
  assert.equal(result.revision, after.revision);
});

test("MM handover: a stale revision or a changed source refuses the edit and delete and touches nothing", async () => {
  const x = setup();
  await x.saveLike("original");
  const revision = x.memory().revision, hash = x.read().hash, vaultBefore = file(x.vaultPath);
  await assert.rejects(x.edit("nope", { expectedRevision: revision - 1 }), /changed since you opened/);
  await assert.rejects(x.remove({ expectedRevision: revision + 5 }), /changed since you opened/);
  writeFileSync(x.own, "changed by someone else");
  await assert.rejects(editHandover(x.ctx, { expectedRevision: revision, sourceHash: hash, content: "mine" }), /handover changed since you opened/);
  await assert.rejects(deleteHandover(x.ctx, { expectedRevision: revision, sourceHash: hash }), /handover changed since you opened/);
  assert.equal(file(x.own), "changed by someone else"); assert.equal(file(x.vaultPath), vaultBefore); assert.equal(x.memory().revision, revision);
  await assert.rejects(editHandover(x.ctx, { expectedRevision: revision, sourceHash: "bad", content: "mine" }), /cannot be identified/);
  await assert.rejects(x.edit("a\u0000b"), /nonempty text/);
  await assert.rejects(x.edit("   "), /nonempty text/);
});

test("MM handover: editing the shared fallback creates this tab's own copy and never writes the shared file", async () => {
  const x = setup();
  mkdirSync(dirname(legacyHandoverPath(x.ctx.folder)), { recursive: true });
  writeFileSync(legacyHandoverPath(x.ctx.folder), "older shared");
  const result = await x.edit("my own version");
  assert.equal(result.project.status, "saved"); assert.equal(result.project.path, x.own);
  assert.equal(file(legacyHandoverPath(x.ctx.folder)), "older shared", "the shared file keeps its bytes");
  assert.equal(file(x.own), "my own version");
  assert.equal(result.vault.status, "skipped");
  assert.ok(x.read().source === "own");
});

test("MM handover: a vault copy that was changed, foreign, missing or in a disconnected vault is left in place and said so", async () => {
  const x = setup();
  await x.saveLike("v1");
  writeFileSync(x.vaultPath, file(x.vaultPath) + "\nowner added a line in Obsidian");
  const changed = await x.edit("v2");
  assert.equal(changed.project.status, "saved"); assert.equal(changed.vault.status, "skipped");
  assert.match(changed.vault.reason!, /changed outside the app, left in place/);
  assert.match(file(x.vaultPath), /owner added a line in Obsidian/);
  assert.equal(x.memory().receipt.vaultPath, null, "a copy the app no longer owns is not tracked");
  const y = setup();
  await y.saveLike("v1");
  writeFileSync(y.vaultPath, y.vaultText("someone else's", "other-tab"));
  const foreign = await y.edit("v2");
  assert.match(foreign.vault.reason!, /changed outside the app/); assert.match(file(y.vaultPath), /someone else's/);
  const z = setup(); await z.saveLike("v1"); const removed = file(z.vaultPath);
  const off = await z.edit("v2", {}, { ...z.ctx, vaultRoot: null });
  assert.match(off.vault.reason!, /not connected/); assert.equal(file(z.vaultPath), removed); assert.ok(z.memory().receipt.vaultPath, "still tracked for when it reconnects");
  const w = setup(); await w.saveLike("v1"); unlinkSync(w.vaultPath);
  assert.match((await w.edit("v2")).vault.reason!, /no longer there/);
});

test("MM handover: a failed vault copy is reported as failed, survives a restart as a pending copy, and a retry completes it", async () => {
  const x = setup();
  await x.saveLike("v1");
  let writes = 0;
  const flaky = { ...x.ctx, io: { writeFileSync: (fd: number, text: string, enc: "utf8") => { if (++writes === 2) throw new Error("vault disk failed"); writeFileSync(fd, text, enc); } } };
  const result = await x.edit("v2", {}, flaky);
  assert.equal(result.ok, false); assert.equal(result.project.status, "saved"); assert.equal(result.vault.status, "failed"); assert.match(result.vault.reason!, /vault disk failed/);
  assert.equal(file(x.own), "v2"); assert.match(file(x.vaultPath), /v1$/, "the vault still holds the old text, honestly");
  const restarted = createMemoryStore(x.ctx.dataRoot).read(x.ctx.tabId);
  assert.ok(restarted.available && restarted.memory.pendingCopies.length === 1 && restarted.memory.pendingCopies[0].kind === "vault");
  const retry = await retryPending(x.ctx, { expectedRevision: x.memory().revision });
  assert.deepEqual(retry.results.map((item) => item.status), ["done"]);
  assert.match(file(x.vaultPath), /v2$/); assert.equal(x.memory().pendingCopies.length, 0); assert.equal(x.memory().receipt.vaultHash, sha256(file(x.vaultPath)));
});

test("MM handover: a failed project write leaves the old project file and the vault copy untouched and records nothing", async () => {
  const x = setup();
  await x.saveLike("v1");
  const revision = x.memory().revision, vaultBefore = file(x.vaultPath);
  const broken = { ...x.ctx, io: { writeFileSync: () => { throw new Error("project disk failed"); } } };
  const result = await x.edit("v2", {}, broken);
  assert.equal(result.ok, false); assert.equal(result.project.status, "failed"); assert.equal(result.vault.status, "skipped");
  assert.equal(file(x.own), "v1"); assert.equal(file(x.vaultPath), vaultBefore); assert.equal(x.memory().revision, revision);
  assert.deepEqual(readdirSync(dirname(x.own)), ["RESUME.md"], "no temp file left");
});

test("MM handover: deleting removes the project file and the app's vault copy, hides the shared fallback, and a later Save lifts it", async () => {
  const x = setup();
  await x.saveLike("v1");
  mkdirSync(dirname(legacyHandoverPath(x.ctx.folder)), { recursive: true });
  writeFileSync(legacyHandoverPath(x.ctx.folder), "older shared");
  const result = await x.remove();
  assert.equal(result.ok, true); assert.equal(result.project.status, "deleted"); assert.equal(result.vault.status, "deleted");
  assert.equal(existsSync(x.own), false); assert.equal(existsSync(x.vaultPath), false);
  assert.equal(file(legacyHandoverPath(x.ctx.folder)), "older shared", "the shared file itself is never deleted");
  assert.deepEqual(readHandover(x.ctx), { state: "none", suppressed: true, revision: result.revision }, "the shared fallback does not come back");
  assert.equal(x.memory().receipt, null);
  await x.saveLike("fresh save");
  assert.ok(x.read().source === "own" && x.read().content === "fresh save"); assert.equal(x.memory().handoverSuppressed, false);
});

test("MM handover: deleting a shared-only handover hides it for this tab and leaves the file; a vault copy edited outside the app is kept", async () => {
  const x = setup();
  mkdirSync(dirname(legacyHandoverPath(x.ctx.folder)), { recursive: true });
  writeFileSync(legacyHandoverPath(x.ctx.folder), "older shared");
  const result = await x.remove();
  assert.equal(result.project.status, "skipped"); assert.match(result.project.reason!, /read only/);
  assert.equal(file(legacyHandoverPath(x.ctx.folder)), "older shared"); assert.equal(x.memory().handoverSuppressed, true);
  const y = setup(); await y.saveLike("v1");
  writeFileSync(y.vaultPath, file(y.vaultPath) + "\nmy own words");
  const kept = await y.remove();
  assert.equal(kept.project.status, "deleted"); assert.equal(kept.vault.status, "skipped"); assert.match(kept.vault.reason!, /changed outside the app/);
  assert.match(file(y.vaultPath), /my own words/);
});

test("MM handover: a delete where one copy fails keeps the result, survives a restart, and a retry finishes only what is still the app's", async () => {
  const x = setup();
  await x.saveLike("v1");
  let locked = true;
  const lockedVault = { ...x.ctx, remove: (path: string) => { if (locked && path === x.vaultPath) throw new Error("vault file is locked"); unlinkSync(path); } };
  const result = await x.remove({}, lockedVault);
  assert.equal(result.ok, false); assert.equal(result.project.status, "deleted"); assert.equal(result.vault.status, "failed");
  assert.equal(x.memory().handoverSuppressed, true); assert.equal(x.memory().pendingCopies[0].action, "delete");
  const restarted = createMemoryStore(x.ctx.dataRoot).read(x.ctx.tabId);
  assert.ok(restarted.available && restarted.memory.pendingCopies.length === 1 && restarted.memory.pendingCopies[0].kind === "vault", "the partial result survives a restart");
  const stillThere = await retryPending(lockedVault, { expectedRevision: x.memory().revision });
  assert.deepEqual(stillThere.results.map((item) => item.status), ["failed"], "a failing retry stays pending");
  assert.equal(x.memory().pendingCopies.length, 1);
  locked = false;
  const done = await retryPending(lockedVault, { expectedRevision: x.memory().revision });
  assert.deepEqual(done.results.map((item) => item.status), ["done"]); assert.equal(existsSync(x.vaultPath), false); assert.equal(x.memory().pendingCopies.length, 0);
});

test("MM handover: a pending delete never removes a file that changed after the request, and resolve removes an entry without touching files", async () => {
  const x = setup();
  await x.saveLike("v1");
  const revision = x.memory().revision;
  x.store.update(x.ctx.tabId, revision, (m) => { m.pendingCopies.push({ id: "p1", kind: "project", action: "delete", path: x.own, expectHash: sha256("something older"), reason: "failed", at: "2026-11-26T00:00:00.000Z" }); });
  const retry = await retryPending(x.ctx, { expectedRevision: x.memory().revision });
  assert.equal(retry.results[0].status, "left"); assert.match(retry.results[0].reason!, /changed after the delete/); assert.equal(file(x.own), "v1");
  x.store.update(x.ctx.tabId, x.memory().revision, (m) => { m.pendingCopies.push({ id: "p2", kind: "vault", action: "write", path: x.vaultPath, expectHash: null, reason: "failed", at: "2026-11-26T00:00:00.000Z" }); });
  const resolved = resolvePending(x.ctx, { expectedRevision: x.memory().revision, pendingId: "p2" });
  assert.equal(x.memory().pendingCopies.length, 0); assert.equal(resolved.revision, x.memory().revision); assert.equal(file(x.own), "v1");
  assert.throws(() => resolvePending(x.ctx, { expectedRevision: x.memory().revision, pendingId: "p2" }), /no longer exists/);
});

test("MM handover: a Save bound to a memory revision is refused once the notes changed, and an unreadable memory file blocks every change", async () => {
  const x = setup();
  await x.saveLike("v1");
  const revision = x.memory().revision;
  assert.doesNotThrow(() => assertSaveBinding(x.ctx.dataRoot, x.ctx.tabId, revision));
  x.store.addNote(x.ctx.tabId, revision, { title: "t", body: "b" });
  assert.throws(() => assertSaveBinding(x.ctx.dataRoot, x.ctx.tabId, revision), /changed while the Save was running/);
  const memoryFile = join(x.ctx.dataRoot, "config", "memory", "tab-alpha-dev.json"), good = readFileSync(memoryFile);
  const hash = x.read().hash;
  writeFileSync(memoryFile, "{broken");
  assert.equal(readHandover(x.ctx).state, "unavailable");
  await assert.rejects(editHandover(x.ctx, { expectedRevision: 1, sourceHash: hash, content: "x" }), /unavailable/);
  assert.equal(file(x.own), "v1"); assert.equal(file(memoryFile), "{broken", "a failed read never became empty defaults");
  writeFileSync(memoryFile, good);
});
