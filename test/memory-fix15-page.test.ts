import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, delay, deliver } from "./pack18-editor-harness.ts";
import { setUp } from "./memory-draft-states.ts";
import { protectedFields, settle } from "./memory-draft-invariants.ts";

// Fix round 13. Z1: a read answered AFTER its deadline takes the line "Could not check the saved note yet. Press Reload." (and its Reload) off the page.
// Z2: at any moment the tab shows exactly one Reload, never the stale box's and the note form's together.
const LATE = "Could not check the saved note yet. Press Reload.";
const RELOAD = '#s-memory [data-mm="reload"]';
const reads = (ev: any) => ev("window.__mem.served.filter((m)=>m.type==='getMemory').length");
const statusText = (ev: any) => ev("document.querySelector('#s-memory [data-mm-status]').textContent");
const reloadKeys = async (ev: any) => JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(RELOAD)})].filter((b)=>!b.disabled).map((b)=>b.dataset.focusKey))`)) as string[];
const saveOpen = (ev: any) => ev("document.querySelector('#s-memory [data-mm=\"save\"]')?.disabled === false");
const release = async (ev: any) => { await ev("window.__mem.holdReads=false;window.__mem.release();true"); await settle(ev); };

/** A linked edit, then a reconnect whose automatic read is held past the deadline: the late line and its one Reload are up. */
async function lateLine(page: any, where: string) {
  const { ev, waitFor } = page;
  await ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
  await setUp(page, "linked edit");
  const before = (await reads(ev)) as number;
  await ev("window.__mem.holdReads=true;window.__socket.close();true");
  await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${before}`, `FOUND ${where}: the automatic read is held`);
  await delay(1500);
  assert.equal(await statusText(ev), LATE, `${where}: the late line is up before the answer`);
  assert.deepEqual(await reloadKeys(ev), ["mm-reload-late"], `${where}: exactly one Reload before the answer`);
}

test("MM fix15 Z1a: a late read answered with the note present takes the late line and its Reload off the page, the draft is unchanged", async () => {
  await withPage(async (page) => {
    const { ev } = page;
    await lateLine(page, "late answer, note present");
    const draft = await protectedFields(ev), canSave = await saveOpen(ev);
    await release(ev);
    assert.equal(await statusText(ev), "", "the late line is gone after the answer");
    assert.deepEqual(await reloadKeys(ev), [], "no Reload is left over from the late line");
    assert.deepEqual(await protectedFields(ev), draft, "the draft's note id, draft id and removed flag are unchanged");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-field=body]').value"), "one two", "the text is unchanged");
    assert.equal(await saveOpen(ev), canSave, "Save is open exactly as before the answer");
  });
});

test("MM fix15 Z1b: a late read answered with the note gone still turns the draft into a new note, and the late line is gone", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await lateLine(page, "late answer, note missing");
    // The automatic read after a reconnect never replaces what the owner sees by itself (relink runs for a read the owner asked for): Reload is that read, and it is late too.
    const mid = (await reads(ev)) as number;
    await click(ev, RELOAD);
    await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${mid}`, "FOUND Reload sent a new read");
    await delay(1500);
    assert.equal(await statusText(ev), LATE, "the new read is late too");
    await ev(`(()=>{const t=window.__mem.tabs[${JSON.stringify(fixed.id)}];t.notes=t.notes.filter((n)=>n.title!=='Draft');return true})()`);
    const draft = await protectedFields(ev);
    await release(ev);
    assert.equal(await statusText(ev), "", "the late line is gone after the answer");
    assert.equal((await protectedFields(ev))?.removed, true, "the deletion conversion still happens");
    assert.equal((await protectedFields(ev))?.noteId, null, "it is a new-note draft now");
    assert.notEqual((await protectedFields(ev))?.draftId, draft?.draftId, "with a fresh draft id");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-gone]')?.textContent"), "This note was deleted somewhere else. Save adds it as a new note.");
    assert.deepEqual(await reloadKeys(ev), [], "no Reload is left over from the late line");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-field=body]').value"), "one two", "the text is unchanged");
  });
});

test("MM fix15 Z1c: a Reload pressed after the deadline, answered late, takes the late line off the page", async () => {
  await withPage(async (page) => {
    const { ev, waitFor } = page;
    await lateLine(page, "Reload after the deadline");
    const mid = (await reads(ev)) as number;
    await click(ev, RELOAD);
    await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${mid}`, "FOUND Reload sent a new read");
    await delay(1500);
    assert.equal(await statusText(ev), LATE, "the new read has the deadline too");
    await release(ev);
    assert.equal(await statusText(ev), "", "the late line is gone after the answer");
    assert.deepEqual(await reloadKeys(ev), [], "no Reload is left over from the late line");
  });
});

test("MM fix15 Z2: note missing, check pending, memoryChanged, deadline: exactly one Reload on the page", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
    await setUp(page, "sent, reply lost");
    await ev("window.__mem.refuse='Plain refusal.';window.__mem.holdReads=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("window.__mem.held.some(([m])=>m.type==='getMemory')", "FOUND the check is held");
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: 99 });
    await waitFor("document.querySelector('#s-memory [data-mm-stale]') !== null", "FOUND the stale box");
    await delay(1500);
    assert.equal(await statusText(ev), LATE, "the page says Press Reload");
    assert.deepEqual(await reloadKeys(ev), ["mm-reload"], "exactly one Reload: the stale box's");
    const mid = (await reads(ev)) as number;
    await click(ev, RELOAD);
    await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${mid}`, "FOUND Reload sent a new read");
    await release(ev);
  });
});

test("MM fix15 Z1d: an answered read never removes another message (the save result stays when the automatic read after a reconnect is answered)", async () => {
  await withPage(async (page) => {
    const { ev, waitFor } = page;
    await setUp(page, "linked edit");
    const result = (await statusText(ev)) as string;
    assert.ok(result.startsWith("Added “Draft”."), `the save result is up (${result})`);
    const before = (await reads(ev)) as number;
    await ev("window.__socket.close();true");
    await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${before}`, "FOUND the automatic read after the reconnect");
    await settle(ev);
    assert.equal(await statusText(ev), result, "the answered read left the save result alone");
  });
});
