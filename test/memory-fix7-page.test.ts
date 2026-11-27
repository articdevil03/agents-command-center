import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, deliver } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, status, typeInto } from "./memory-page-helpers.ts";

// Fix round 5. R1 (page side): a draft whose first answer was lost and whose text changed is saved as an update of the SAME note, and the page says "Saved", not "Already saved".
// R2: an edit whose note was deleted elsewhere becomes an add, which has its own draft id from that moment, so a lost answer plus a second Save adds ONE note.
const formOpen = (ev: any) => ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))");
const serverNotes = (ev: any, tabId: string) => ev(`window.__mem.tabs[${JSON.stringify(tabId)}].notes.map((n)=>[n.title,n.body])`);
const appliedThenDropped = (ev: any) => ev("(()=>{const m=window.__mem;for(const [msg] of m.held)m.reply(msg);m.held=[];m.hold=false;window.__socket.close();return true})()");
const reconnected = async (waitFor: any, reads: number) => waitFor(`connState==='on'&&window.__mem.served.filter(m=>m.type==='getMemory').length>${reads}`, "FOUND the notes read again after reconnecting", 20_000);
const starts = (text: string) => `document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith(${JSON.stringify(text)})===true`;
const DROPPED = "The connection dropped. Press Save again.";

test("MM fix7 R1: a draft saved before the link dropped, then edited and saved again, updates the SAME note and says Saved (not Already saved)", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }]);
    await openMemory(ev, waitFor, "[data-mm-empty],[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "T"); await typeInto(ev, "body", "first");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const reads = (await memSent(ev, "getMemory")).length;
    await appliedThenDropped(ev);
    await reconnected(waitFor, reads);
    await waitFor(starts(DROPPED), "FOUND the page asks for a second Save");
    await typeInto(ev, "body", "second");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Saved"), "FOUND saved (the changed text was applied)");
    assert.equal((await status(ev)).startsWith("Already saved"), false, "never claimed as already saved");
    assert.deepEqual(await serverNotes(ev, fixed.id), [["T", "second"]], "ONE note holding the second text");
    assert.equal(await formOpen(ev), false);
    const sent = await memSent(ev, "addMemoryNote");
    assert.equal(sent.length, 2); assert.equal(sent[0].draftId, sent[1].draftId);
  });
});

test("MM fix7 R2: an edit whose note was deleted elsewhere becomes an add WITH a draft id; the server applies it, the link drops before the answer, Save again adds exactly ONE new note", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n1", title: "Deploy", body: "old text" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm-row="n1"] [data-mm="edit"]');
    await typeInto(ev, "body", "edited text");
    // Another window deletes the note; this page hears of it and the owner reloads.
    await ev(`(()=>{const t=window.__mem.tabs[${JSON.stringify(fixed.id)}];t.notes=[];t.revision+=1;return true})()`);
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: 2 });
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", "FOUND the Reload button");
    await click(ev, '#s-memory [data-mm="reload"]');
    await waitFor(`window.__mem.served.filter(m=>m.type==='getMemory').length>=2&&!document.querySelector('#s-memory [data-mm="reload"]')`, "FOUND reloaded");
    assert.equal(await formOpen(ev), true, "the draft is kept");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const reads = (await memSent(ev, "getMemory")).length;
    const firstAdd = await memSent(ev, "addMemoryNote");
    assert.equal(firstAdd.length, 1, "the converted Save was sent as an add"); assert.equal(typeof firstAdd[0].draftId, "string", "a draft id was sent"); assert.match(String(firstAdd[0].draftId), /^[A-Za-z0-9_-]{1,64}$/, "the converted add carries a draft id from the first send");
    await appliedThenDropped(ev);
    await reconnected(waitFor, reads);
    await waitFor(starts(DROPPED), "FOUND the page asks for Save again");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("Array.isArray(window.__mem.served)&&window.__mem.served.filter(m=>m.type==='addMemoryNote').length>=2&&!document.querySelector('#s-memory [data-mm-form]')", "FOUND the second Save answered");
    const sent = await memSent(ev, "addMemoryNote");
    assert.equal(sent.length, 2, "both were adds (the note was gone)"); assert.equal(await memSent(ev, "editMemoryNote").then((l) => l.length), 0);
    assert.equal(typeof sent[0].draftId, "string"); assert.match(String(sent[0].draftId), /^[A-Za-z0-9_-]{1,64}$/, "the add carries a draft id"); assert.equal(sent[0].draftId, sent[1].draftId, "the same id on both sends");
    assert.deepEqual(await serverNotes(ev, fixed.id), [["Deploy", "edited text"]], "exactly ONE new note");
  });
});
