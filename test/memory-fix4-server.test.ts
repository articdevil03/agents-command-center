import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NEW, OLD, TAB, hookWrites, rig, type Rig } from "./memory-fix3-helpers.ts";
import { tick } from "./round2-helpers.ts";

// Fix round 3, H2: every error the owner's memory messages can send is a plain sentence. H5: a proposal that ends "stopped" says which cause it was.
const WU = ["C:", "Users"].join("\\");
const SECRET = WU + "\\private-owner\\AppData\\command-center\\config\\memory\\tab-alpha-dev.json";
const failMemoryWrite = (code: string) => hookWrites((content) => { if (content.includes('"schemaVersion"')) throw Object.assign(new Error(`${code}: operation failed, open '${SECRET}'`), { code }); });
const PLAIN: Record<string, string> = { ENOSPC: "The disk is full.", EACCES: "Permission to write the file was denied." };
const file = (path: string) => readFileSync(path, "utf8");
const pathFree = (text: string) => assert.equal(/[\\/]|\bC:|private-owner/.test(text), false, `no path in: ${text}`);

// ---- H2 ----
for (const code of ["ENOSPC", "EACCES"]) {
  test(`MM fix4 H2: a ${code} on every owner note, switch and resolve action reaches the page as one plain sentence, never the raw error or a path`, async (t) => {
    const x = await rig(t);
    x.store.addNote(TAB, 0, { title: "One", body: "first" });
    const id = (x.store.read(TAB) as any).memory.notes[0].id as string;
    x.store.update(TAB, x.revision(), (m) => { m.pendingCopies.push({ id: "p1", kind: "project", action: "delete", path: "C:/work/RESUME.md", expectHash: null, reason: "Deleting", at: "2026-11-26T00:00:00.000Z" }); });
    const revision = x.revision(), seen = await x.read();
    const actions: Array<[string, Record<string, unknown>]> = [
      ["addMemoryNote", { note: { title: "New", body: "text" } }], ["editMemoryNote", { noteId: id, note: { title: "One", body: "changed" } }],
      ["deleteMemoryNote", { noteId: id }], ["setMemoryEnabled", { enabled: false }], ["resolveMemoryCopy", { pendingId: "p1" }],
    ];
    const restore = failMemoryWrite(code);
    try {
      for (const [type, fields] of actions) {
        const reply = await x.owner(type, { expectedRevision: revision, ...fields });
        assert.equal(reply.type, "error", `${type} failed`); assert.equal(reply.message, PLAIN[code], `${type}: one plain sentence`);
      }
      // The handover actions answer with a result that carries the reason of the record that could not be saved: plain too.
      for (const [type, fields] of [["editMemoryHandover", { sourceHash: seen.handoverHash, content: NEW }], ["deleteMemoryHandover", { sourceHash: seen.handoverHash }], ["retryMemoryCopies", {}]] as const) {
        const reply = await x.owner(type, { expectedRevision: revision, ...fields });
        // The copies' own file paths are part of a result by design; what the owner READS (every reason) must be path free.
        const r = reply.changeResult ?? {}, reasons = [r.project?.reason, r.vault?.reason, r.recorded?.reason, ...(reply.retry?.results ?? []).map((item: any) => item.reason), reply.message].filter((text) => typeof text === "string");
        for (const text of reasons) pathFree(text);
        if (type !== "retryMemoryCopies") assert.ok(reasons.length > 0, `${type}: the result carries a reason to check`);
      }
    } finally { restore(); }
    assert.equal((x.store.read(TAB) as any).memory.notes.length, 1, "nothing was saved");
  });
}
test("MM fix4 H2: control: our own plain refusals (stale revision, a limit) reach the page word for word", async (t) => {
  const x = await rig(t);
  const stale = await x.owner("addMemoryNote", { expectedRevision: x.revision() + 5, note: { title: "t", body: "b" } });
  assert.equal(stale.message, "These notes changed since you opened them. Reload and try again.");
  const long = await x.owner("addMemoryNote", { expectedRevision: x.revision(), note: { title: "x".repeat(81), body: "b" } });
  assert.equal(long.message, "A note title can be at most 80 characters");
});

// ---- H5: the cause is said, by the server ----
const R = { leader: "The Leader was stopped or replaced.", tab: "The tab was changed or removed.", vault: "The notes vault was changed or disconnected." };
async function open(x: Rig) {
  const seen = await x.read();
  const run = x.propose({ action: "editHandover", revision: seen.revision, sourceHash: seen.handoverHash, content: NEW }).then((value: any) => ({ value }), (error: Error) => ({ error: error.message }));
  await x.card();
  return { run: run as Promise<{ value?: unknown; error?: string }> }; // wrapped: a bare promise returned here would be awaited before the owner has answered
}
const last = (x: Rig) => x.outcomes().at(-1);
// The owner's answer, settled on the open card itself (a replaced Leader would never be reached by the page's own answer message).
const decide = async (x: Rig, allow: boolean) => { (await x.card()).settle(allow); await tick(8); };
const causes: Array<[string, string, (x: Rig) => void]> = [
  ["the Leader was replaced", R.leader, (x) => x.f.leaderInstances.set(TAB, {})],
  ["the tab's folder changed", R.tab, (x) => { x.f.tabLocation(TAB).tab.folder = `${x.folder}-elsewhere`; }],
  ["the notes vault was disconnected", R.vault, (x) => { x.f.settingsService.state.vault.path = null; }],
];
for (const [label, reason, change] of causes) {
  test(`MM fix4 H5: Allow after ${label}: stopped with its own reason, and nothing is written`, async (t) => {
    const x = await rig(t, { vault: true });
    const { run } = await open(x), vaultBefore = file(x.vaultPath!);
    change(x);
    await decide(x, true);
    const done = await run;
    assert.equal(last(x).result, "stopped"); assert.equal(last(x).reason, reason);
    assert.equal(done.error, reason, "the Leader hears the same plain sentence");
    assert.equal(file(x.own), OLD, "the project copy is unchanged"); assert.equal(file(x.vaultPath!), vaultBefore, "the vault copy is unchanged");
    assert.equal(x.outcomes().filter((m: any) => m.result === "applied" || m.result === "partial").length, 0);
  });
}
test("MM fix4 H5: Deny while only the notes vault changed is denied, never stopped; Deny after the tab or the Leader changed is stopped with that cause", async (t) => {
  const vault = await rig(t, { vault: true });
  const first = await open(vault);
  vault.f.settingsService.state.vault.path = null;
  await decide(vault, false); await first.run;
  assert.equal(last(vault).result, "denied"); assert.equal(last(vault).reason, null);
  for (const [change, reason] of [[causes[1][2], R.tab], [causes[0][2], R.leader]] as const) {
    const x = await rig(t);
    const { run } = await open(x);
    change(x);
    await decide(x, false); await run;
    assert.equal(last(x).result, "stopped"); assert.equal(last(x).reason, reason);
  }
});
