import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "./temp-root.ts";
import { memoryStoreFor } from "../server/memory/store.ts";
import { sha256 } from "../server/memory/schema.ts";
import { vaultHandoverPath } from "../server/vault.ts";
import { loadFixed, connect, tick } from "./round2-helpers.ts";

// A real Save through the registered submit_handover tool, with the memory manager watching.
async function fixture(t: any, mode = "bypass", vault = true) {
  const f = await loadFixed({ skipHealth: true, hangSave: true }), ws = connect(f), tabId = "alpha-dev";
  const vaultRoot = vault ? scratchDir("cc-mm-save-vault-") : null;
  f.settingsService.state.vault.path = vaultRoot;
  f.settingsService.state.permissionModes[tabId] = mode;
  ws.message({ type: "chat", tabId, text: "current work" }); await tick(30);
  t.after(async () => { for (const id of [...f.leaders.keys()]) f.stopLeaderSession(id, true); await f.flush(); });
  const local = join(f.stateMessage().projects[0].tabs[0].folder, ".command-center", tabId, "RESUME.md");
  const store = memoryStoreFor(f.testRoot);
  const start = async (extra: Record<string, unknown> = {}) => {
    ws.message({ type: "save", tabId, ...extra }); await tick(2);
    const requestId = f.chats.at(-1).text.match(/with requestId ([a-f0-9-]+)\./)?.[1];
    assert.ok(requestId, "FOUND the Save request id");
    const spec = f.fixedLeaderSpecs(tabId, f.leaderInstances.get(tabId)).find((s: any) => s.name === "submit_handover");
    assert.ok(spec, "FOUND registered submit_handover");
    return { submit: (content = "new handover") => spec.handler({ requestId, content }) };
  };
  return { f, ws, tabId, local, store, start };
}

test("MM save: a successful Save records what it wrote (paths and hashes), lifts a deleted-handover mark and clears pending copies", async (t) => {
  const x = await fixture(t);
  // The old retry is for the vault copy this Save writes (the fix-round-1 rule: a Save clears only the retries it replaced; unrelated ones are tested in memory-fix1-store).
  const project = x.f.stateMessage().projects[0], superseded = vaultHandoverPath(x.f.settingsService.state.vault.path, project.name, project.tabs[0].name);
  x.store.update(x.tabId, null, (m) => { m.handoverSuppressed = true; m.pendingCopies.push({ id: "old", kind: "vault", action: "write", path: superseded, expectHash: null, reason: "failed", at: "2026-11-26T00:00:00.000Z" }); });
  const save = await x.start();
  const receipt = JSON.parse((await save.submit("# Saved\r\nwith \u2603")).content[0].text);
  assert.equal(receipt.local.status, "saved"); assert.equal(receipt.vault.status, "saved"); assert.equal(receipt.vault.path, superseded, "the old retry was for exactly the path this Save wrote");
  const memory = (x.store.read(x.tabId) as any).memory;
  assert.equal(memory.receipt.projectPath, x.local);
  assert.equal(memory.receipt.projectHash, sha256(readFileSync(x.local)), "the receipt hash is the hash of the bytes on disk");
  assert.equal(memory.receipt.vaultPath, receipt.vault.path);
  assert.equal(memory.receipt.vaultHash, sha256(readFileSync(receipt.vault.path)));
  assert.equal(memory.handoverSuppressed, false); assert.deepEqual(memory.pendingCopies, []);
  assert.equal(memory.revision, 2, "the Save record is one more write");
});

test("MM save: a Save bound to a memory revision is refused once the notes changed, and publishes nothing", async (t) => {
  const x = await fixture(t);
  x.store.addNote(x.tabId, 0, { title: "t", body: "b" });
  const save = await x.start({ boundRevision: 1 });
  x.store.addNote(x.tabId, 1, { title: "u", body: "c" });
  await assert.rejects(save.submit("must not publish"), /saved notes changed while the Save was running/);
  assert.equal(existsSync(x.local), false, "nothing was published by the refused Save");
  assert.equal((x.store.read(x.tabId) as any).memory.receipt, null);
});

test("MM save: a bound Save whose notes did not change publishes, and its own receipt does not make it stale", async (t) => {
  const x = await fixture(t);
  x.store.addNote(x.tabId, 0, { title: "t", body: "b" });
  const save = await x.start({ boundRevision: 1 });
  const receipt = JSON.parse((await save.submit("bound and fine")).content[0].text);
  assert.equal(receipt.local.status, "saved"); assert.equal(readFileSync(x.local, "utf8"), "bound and fine");
  assert.equal((x.store.read(x.tabId) as any).memory.revision, 2);
  assert.equal(receipt.vault.status, "saved", "the vault copy after the local copy still passes the binding");
});

test("MM save: plan mode and a missing vault record the project copy only and keep an earlier vault receipt", async (t) => {
  const x = await fixture(t, "accept", false);
  const save = await x.start();
  const receipt = JSON.parse((await save.submit("local only")).content[0].text);
  assert.equal(receipt.vault.status, "skipped");
  const memory = (x.store.read(x.tabId) as any).memory;
  assert.equal(memory.receipt.vaultPath, null); assert.equal(memory.receipt.vaultHash, null);
  assert.equal(memory.receipt.projectHash, sha256("local only"));
});
