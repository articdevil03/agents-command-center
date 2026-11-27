import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { legacyHandoverPath } from "../server/changes.ts";
import { retryPending, type ChangeResult } from "../server/memory/handovers.ts";
import { memoryEffect } from "../server/main/memory-outcome.ts";
import { failRename, hookWrites, isVaultText } from "./memory-fix3-helpers.ts";
import { setup } from "./memory-fix1-helpers.ts";

// Fix round 3, H1: a skipped copy is a requested copy NOT done. Every combination of the project copy, the vault copy and the memory record, for edit and delete.
// H3: a queued delete retry checks the current tab and notes vault. H4: a raw pending reason stored by an earlier build never reaches the page.
const OLD = "OLD-TEXT", NEW = "NEW-TEXT";
const busy = (path: string) => Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${path}'`), { code: "EBUSY" });
const effectOf = (action: "editHandover" | "deleteHandover", before: number, r: ChangeResult) => memoryEffect({ action, revision: r.revision, handover: r }, before);

type Vault = "done" | "failed" | "changed" | "gone" | "disconnected" | "none";
const VAULTS: Vault[] = ["done", "failed", "changed", "gone", "disconnected", "none"];
const WHY: Record<Vault, RegExp | null> = { done: null, failed: /Vault copy: not done/, changed: /vault copy was changed outside the app, left in place/i, gone: /no longer there/i, disconnected: /not connected/i, none: null };

async function world(vault: Vault) {
  const x = setup(true);
  await x.saveLike(OLD, vault !== "none");
  if (vault === "changed") writeFileSync(x.vaultPath, "edited by someone else");
  if (vault === "gone") unlinkSync(x.vaultPath);
  const ctx = vault === "disconnected" ? { ...x.ctx, vaultRoot: null } : { ...x.ctx };
  return { x, ctx };
}
const memoryFile = (x: ReturnType<typeof setup>) => `tab-${x.ctx.tabId}.json`;

// ---- edit: project (done, failed) x vault (6 states) x memory record (saved, not saved) ----
for (const projectFails of [false, true]) for (const vault of VAULTS) for (const recordFails of [false, true]) {
  const name = `MM fix4 H1 edit: project ${projectFails ? "fails" : "done"}, vault ${vault}, record ${recordFails ? "not saved" : "saved"}`;
  test(name, async () => {
    const { x, ctx } = await world(vault);
    const write = (fd: number, content: string, encoding: "utf8") => {
      if (projectFails && content === NEW) throw Object.assign(new Error("EACCES: denied 'C:\\p\\.handover-x.tmp'"), { code: "EACCES" });
      if (vault === "failed" && isVaultText(content)) throw Object.assign(new Error("ENOSPC: full 'C:\\v\\x.tmp'"), { code: "ENOSPC" });
      writeFileSync(fd, content, encoding);
    };
    const restore = recordFails ? failRename((to) => to.endsWith(memoryFile(x)), "ENOSPC") : () => {};
    const before = x.memory().revision;
    let r: ChangeResult; try { r = await x.edit(NEW, { ...ctx, io: { writeFileSync: write } }); } finally { restore(); }
    const effect = effectOf("editHandover", before, r);
    if (projectFails) {
      assert.equal(effect.result, "refused", "nothing changed"); assert.equal(r.vault.status, "skipped");
      assert.equal(readFileSync(x.own, "utf8"), OLD);
      return;
    }
    assert.equal(readFileSync(x.own, "utf8"), NEW, "the project copy changed");
    const wholeOk = (vault === "done" || vault === "none") && !recordFails;
    assert.equal(effect.result, wholeOk ? "applied" : "partial", `${name}: ${JSON.stringify(effect)}`);
    assert.equal(r.ok, wholeOk);
    if (!wholeOk) {
      assert.match(effect.reason!, /^Saved only in part\. Project copy: done\./);
      if (WHY[vault]) assert.match(effect.reason!, WHY[vault]!);
      if (recordFails) assert.match(effect.reason!, /record of the copies was not saved/);
    } else assert.equal(effect.reason, null);
    if (vault === "changed") assert.equal(readFileSync(x.vaultPath, "utf8"), "edited by someone else", "the changed vault copy was left exactly as it was");
  });
}

// ---- delete: project (done, fails, shared and read only) x vault (6 states) x memory record (saved, not saved) ----
type Project = "done" | "fails" | "shared";
for (const project of ["done", "fails", "shared"] as Project[]) for (const vault of VAULTS) for (const recordFails of [false, true]) {
  const name = `MM fix4 H1 delete: project ${project}, vault ${vault}, record ${recordFails ? "not saved" : "saved"}`;
  test(name, async () => {
    const { x, ctx } = await world(vault);
    if (project === "shared") {
      unlinkSync(x.own); mkdirSync(dirname(legacyHandoverPath(x.ctx.folder)), { recursive: true }); writeFileSync(legacyHandoverPath(x.ctx.folder), "older shared");
    }
    const remove = (path: string) => { if ((project === "fails" && path === x.own) || (vault === "failed" && path === x.vaultPath)) throw busy(path); unlinkSync(path); };
    // The first memory write is the delete's intent; only the second (the recorded outcome) fails.
    let writes = 0;
    const restore = recordFails ? failRename((to) => to.endsWith(memoryFile(x)) && ++writes === 2, "ENOSPC") : () => {};
    const before = x.memory().revision;
    let r: ChangeResult; try { r = await x.remove({ ...ctx, remove }); } finally { restore(); }
    const effect = effectOf("deleteHandover", before, r);
    // A file was really planned for deletion (so a second memory write records the outcome) unless the project copy is the read-only shared one and no vault copy is deletable.
    const planned = project !== "shared" || vault === "done";
    const copiesOk = project !== "fails" && (vault === "done" || vault === "gone" || vault === "none");
    const wholeOk = copiesOk && !(recordFails && planned);
    assert.equal(effect.result, wholeOk ? "applied" : "partial", `${name}: ${JSON.stringify(effect)}`);
    assert.equal(r.ok, wholeOk);
    if (!wholeOk) {
      if (vault === "changed") { assert.match(effect.reason!, WHY.changed!); assert.equal(readFileSync(x.vaultPath, "utf8"), "edited by someone else"); }
      if (vault === "disconnected") assert.match(effect.reason!, WHY.disconnected!);
      if (project === "fails") assert.equal(existsSync(x.own), true, "the locked project copy is still there");
    }
  });
}

// ---- H3: a queued DELETE retry changes nothing once the tab or the notes vault is no longer the one it began with ----
async function pendingDeletes() {
  const x = setup(true);
  await x.saveLike(OLD, true);
  const locked = (path: string) => { throw busy(path); };
  await x.remove({ ...x.ctx, remove: locked });
  const pending = x.memory().pendingCopies as Array<{ kind: string }>;
  assert.deepEqual(pending.map((p) => p.kind).sort(), ["project", "vault"], "both deletes are pending");
  return x;
}
test("MM fix4 H3: a pending delete retried after the vault (or the tab) changed leaves both files in place and says so in plain words", async () => {
  const x = await pendingDeletes();
  const control = await retryPending({ ...x.ctx, isCurrent: () => true }, { expectedRevision: x.memory().revision });
  assert.deepEqual(control.results.map((item) => item.status), ["done", "done"], "control: with the scope unchanged the deletes go ahead");
  assert.equal(existsSync(x.own), false); assert.equal(existsSync(x.vaultPath), false);
  const y = await pendingDeletes();
  // The vault was disconnected after the retry captured it, before its queued delete ran.
  const stale = await retryPending({ ...y.ctx, isCurrent: () => false }, { expectedRevision: y.memory().revision });
  assert.equal(existsSync(y.own), true, "the project file is still there"); assert.equal(existsSync(y.vaultPath), true, "the vault file is still there");
  assert.deepEqual(stale.results.map((item) => item.status), ["left", "left"]);
  for (const item of stale.results) { assert.match(item.reason!, /changed while this was waiting/); assert.equal(/[\\/]/.test(item.reason!), false); }
  assert.equal(y.memory().pendingCopies.length, 0, "left entries leave the list");
});

// ---- H4: a reason an earlier build stored as raw system text ----
const WU = ["C:", "Users"].join("\\");
const RAW = "EACCES: permission denied, open '" + WU + "\\private-owner\\Notes\\RESUME.md'";
function plant(x: ReturnType<typeof setup>, reason: string) {
  const file = join(x.ctx.dataRoot, "config", "memory", `tab-${x.ctx.tabId}.json`);
  mkdirSync(dirname(file), { recursive: true });
  const entry = (id: string, why: string) => ({ id, kind: "vault", action: "write", path: "C:/vault/Alpha/Dev.md", expectHash: null, reason: why, at: "2026-11-01T00:00:00.000Z" });
  const memory = { schemaVersion: 1, revision: 3, enabled: true, notes: [], receipt: null, handoverSuppressed: false,
    pendingCopies: [entry("p1", reason), entry("p2", "The disk is full."), entry("p3", "Left in place: it changed after the delete was requested"), entry("p4", "failed at " + WU + "\\private-owner\\x")] };
  writeFileSync(file, JSON.stringify(memory, null, 2) + "\n");
  return file;
}
test("MM fix4 H4: a stored raw pending reason is plain in the read, the list and the summary, and is replaced the next time the file is written; our own reasons stay", () => {
  const x = setup(true), file = plant(x, RAW);
  const read = x.store.read(x.ctx.tabId) as any;
  assert.deepEqual(read.memory.pendingCopies.map((p: any) => p.reason), ["Permission to write the file was denied.", "The disk is full.", "Left in place: it changed after the delete was requested", "The file could not be written."]);
  assert.equal(JSON.stringify([read, x.store.listTabs()]).includes("private-owner"), false, "no path in the read or the list");
  assert.equal(readFileSync(file, "utf8").includes("private-owner"), true, "control: the stored file still holds the raw text until it is written");
  x.store.update(x.ctx.tabId, 3, (m) => { m.notes.push({ id: "n1", title: "t", body: "b", createdAt: "x", updatedAt: "x" }); });
  assert.equal(readFileSync(file, "utf8").includes("private-owner"), false, "written back plain");
});
