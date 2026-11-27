import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "./temp-root.ts";
import { createMemoryStore, memoryStoreFor } from "../server/memory/store.ts";
import { applyApprovedMemoryChange, prepareMemoryProposal } from "../server/memory/proposals.ts";

// Block 5: guards that mutation proof showed no other test would catch. Temp data roots only.
const TAB = "alpha-dev";

test("MM mm5 store: a successful write arrives as a NEW file renamed into place (new file identity), never written into the old file", () => {
  const root = scratchDir("cc-mm5-data-"), store = createMemoryStore(root), file = join(root, "config", "memory", `tab-${TAB}.json`);
  store.addNote(TAB, 0, { title: "a", body: "x" });
  const before = statSync(file, { bigint: true });
  assert.ok(before.ino !== 0n, "control: this file system reports a file identity, so an in-place write would show");
  store.addNote(TAB, 1, { title: "b", body: "y" });
  const after = statSync(file, { bigint: true });
  assert.notEqual(after.ino, before.ino, "the new bytes came through a temp file and a rename, so the old file was never half-written");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).notes.length, 2, "control: the second note is in the new file");
});

test("MM mm5 proposals: an approved change is applied only for the Leader and the tab that proposed it, and only when allowed", async () => {
  const root = scratchDir("cc-mm5-data-"), folder = scratchDir("cc-mm5-proj-"), store = memoryStoreFor(root);
  const ctx = { dataRoot: root, tabId: TAB, folder, projectId: "alpha", projectName: "Alpha", tabName: "Dev", vaultRoot: null };
  const proposer = {}, another = {};
  const proposal = prepareMemoryProposal(ctx, proposer, { action: "setEnabled", revision: 0, enabled: false });
  const enabled = () => (store.read(TAB) as { memory: { enabled: boolean } }).memory.enabled;
  await assert.rejects(applyApprovedMemoryChange(ctx, proposal, { tabId: TAB, instance: another }, true), /Leader instance or tab changed/, "another Leader instance");
  await assert.rejects(applyApprovedMemoryChange(ctx, proposal, { tabId: "other-tab", instance: proposer }, true), /Leader instance or tab changed/, "another tab for the actor");
  await assert.rejects(applyApprovedMemoryChange({ ...ctx, tabId: "other-tab" }, proposal, { tabId: TAB, instance: proposer }, true), /Leader instance or tab changed/, "another tab for the context");
  await assert.rejects(applyApprovedMemoryChange(ctx, proposal, { tabId: TAB, instance: proposer }, false), /denied/, "not allowed");
  assert.equal(enabled(), true, "every refusal changed nothing");
  const done = await applyApprovedMemoryChange(ctx, proposal, { tabId: TAB, instance: proposer }, true);
  assert.equal(done.revision, 1);
  assert.equal(enabled(), false, "control: the same proposal applies for its own Leader, tab and an Allow");
});

// X04: an edit touches a vault copy only when the receipt's path is inside the CONNECTED vault and belongs to this project.
import { existsSync } from "node:fs";
import { handoverPath } from "../server/changes.ts";
import { vaultHandoverPath, vaultHandoverText } from "../server/vault.ts";
import { publishFile } from "../server/memory/publish.ts";
import { editHandover, readHandover, recordSaveReceipt, type HandoverContext } from "../server/memory/handovers.ts";

async function savedWith(receiptVault: string, vaultRoot: string, receiptProject: string) {
  const dataRoot = scratchDir("cc-mm5-data-"), folder = scratchDir("cc-mm5-proj-");
  const ctx: HandoverContext = { dataRoot, tabId: TAB, folder, projectId: "alpha", projectName: "Alpha", tabName: "Dev", vaultRoot };
  const own = handoverPath(folder, TAB);
  await publishFile(own, "first", () => {});
  const text = vaultHandoverText("first", "accept", "Alpha", "Dev", new Date().toISOString(), { projectId: receiptProject, tabId: TAB })!;
  await publishFile(receiptVault, text, () => {});
  recordSaveReceipt({ ...ctx, projectId: receiptProject }, { projectPath: own, projectContent: "first", vaultPath: receiptVault, vaultText: text });
  const now = readHandover(ctx);
  assert.equal(now.state, "present");
  const present = now as Extract<typeof now, { state: "present" }>;
  const result = await editHandover(ctx, { expectedRevision: present.revision, sourceHash: present.hash, content: "second" });
  return { result, own, text };
}

test("MM mm5 handover: a vault copy outside the connected vault is left in place and said so", async () => {
  const connected = scratchDir("cc-mm5-vault-"), outside = scratchDir("cc-mm5-outside-"), copy = vaultHandoverPath(outside, "Alpha", "Dev");
  const { result, own, text } = await savedWith(copy, connected, "alpha");
  assert.equal(readFileSync(copy, "utf8"), text, "the outside copy is untouched");
  assert.equal(result.vault.status, "skipped");
  assert.match(result.vault.reason ?? "", /not inside the connected vault/);
  assert.equal(readFileSync(own, "utf8"), "second", "control: the project copy was still edited");
});

test("MM mm5 handover: a vault copy recorded for another project is left in place and said so", async () => {
  const connected = scratchDir("cc-mm5-vault-"), copy = vaultHandoverPath(connected, "Beta", "Dev");
  const { result, text } = await savedWith(copy, connected, "beta");
  assert.equal(readFileSync(copy, "utf8"), text, "the other project's copy is untouched");
  assert.equal(result.vault.status, "skipped");
  assert.match(result.vault.reason ?? "", /not inside the connected vault/);
  assert.ok(!existsSync(vaultHandoverPath(connected, "Alpha", "Dev")), "control: no vault copy was made for this project");
});

// F1 on the retry path: the vault bytes are checked again right before the retry's rename, not only when the retry starts.
import { writeFileSync } from "node:fs";
import { retryPending } from "../server/memory/handovers.ts";
import { file, setup } from "./memory-fix1-helpers.ts";

test("MM mm5 retry: an owner edit of the vault note made while a retry waits to rename is never overwritten", async () => {
  const x = setup(); await x.saveLike("v1");
  let writes = 0;
  const failing = { ...x.ctx, io: { writeFileSync: (fd: number, text: string, enc: "utf8") => { if (++writes === 2) throw new Error("vault disk failed"); writeFileSync(fd, text, enc); } } };
  assert.equal((await x.edit("v2", failing)).vault.status, "failed", "control: the vault copy of the edit failed and is pending");
  assert.equal(x.memory().pendingCopies.length, 1);
  let n = 0;
  const ownerEdits = { ...x.ctx, io: { writeFileSync: (fd: number, text: string, enc: "utf8") => { writeFileSync(fd, text, enc); if (++n === 1) writeFileSync(x.vaultPath, file(x.vaultPath) + "\nOWNER-LINE"); } } };
  const result = await retryPending(ownerEdits, { expectedRevision: x.memory().revision });
  assert.equal(result.results[0].status, "failed");
  assert.match(result.results[0].reason!, /vault copy was changed outside the app/);
  assert.match(file(x.vaultPath), /OWNER-LINE/, "the owner's line is still there");
  assert.equal(file(x.vaultPath).includes("v2"), false, "the retry did not overwrite the owner's edit");
});

test("MM mm5 proposals: while notes are off only the switch itself can be proposed", () => {
  const root = scratchDir("cc-mm5-data-"), folder = scratchDir("cc-mm5-proj-"), store = memoryStoreFor(root);
  store.setEnabled(TAB, 0, false);
  const ctx = { dataRoot: root, tabId: TAB, folder, projectId: "alpha", projectName: "Alpha", tabName: "Dev", vaultRoot: null };
  assert.throws(() => prepareMemoryProposal(ctx, {}, { action: "addNote", revision: 1, note: { title: "t", body: "b" } }), /switched off/, "a note cannot be proposed while notes are off");
  assert.throws(() => prepareMemoryProposal(ctx, {}, { action: "deleteHandover", revision: 1, sourceHash: "0".repeat(64) }), /switched off/, "a handover change cannot be proposed while notes are off");
  const back = prepareMemoryProposal(ctx, {}, { action: "setEnabled", revision: 1, enabled: true });
  assert.match(back.summary, /Use saved notes: off[\s\S]*Use saved notes: on/, "control: the switch itself can still be proposed");
});
