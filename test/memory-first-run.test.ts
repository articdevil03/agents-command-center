import { api, dataDir, setup } from "./pack29-first-run.setup.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { memoryStoreFor } from "../server/memory/store.ts";

const store = memoryStoreFor(dataDir), memoryFile = join(dataDir, "config", "memory", "tab-example-development.json");
const HASH = "a".repeat(64);
// Each case puts something of the owner's into the example tab's memory; the control puts in a file with nothing left in it.
const CASES: Record<string, () => void> = {
  notes: () => { store.addNote("example-development", 0, { title: "Mine", body: "keep" }); },
  receipt: () => { store.update("example-development", null, (m) => { m.receipt = { projectPath: "x", projectHash: HASH, projectId: "example", vaultPath: null, vaultHash: null, savedAt: "2026-11-26T00:00:00.000Z" }; }); },
  disabled: () => { store.setEnabled("example-development", 0, false); },
  suppressed: () => { store.update("example-development", null, (m) => { m.handoverSuppressed = true; }); },
  unreadable: () => { store.update("example-development", null, () => {}); writeFileSync(memoryFile, "{broken"); },
};

test("MM first-run: setup keeps an example tab that has saved notes, a receipt, a deleted handover, the switch off or an unreadable file", async () => {
  for (const [reason, arrange] of Object.entries(CASES)) {
    const ctx = setup();
    arrange();
    try {
      assert.equal((await ctx.dispatch())?.type, "actionResult", reason);
      assert.deepEqual(api.config.readWorkspaces().projects.map((p: any) => p.id), ["example", "my-project"], `${reason}: the example reference is kept`);
    } finally { unlinkSync(memoryFile); }
  }
});

test("MM first-run: a memory file with nothing left in it does not stop setup removing the untouched example", async () => {
  const ctx = setup();
  store.addNote("example-development", 0, { title: "Temp", body: "x" });
  store.deleteNote("example-development", 1, (store.read("example-development") as any).memory.notes[0].id);
  try {
    assert.equal((await ctx.dispatch())?.type, "actionResult");
    assert.deepEqual(api.config.readWorkspaces().projects.map((p: any) => p.id), ["my-project"]);
  } finally { unlinkSync(memoryFile); }
  assert.equal(existsSync(memoryFile), false);
  rmdirSync(join(dataDir, "config", "memory"));
});
