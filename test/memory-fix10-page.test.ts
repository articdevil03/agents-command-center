import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, typeInto } from "./memory-page-helpers.ts";

// Fix round 8. U1: a successful reply names its note (reply.noteId) and the draft is linked from that, never guessed from the list.
// U2: a draft whose note was deleted elsewhere is an add again with a FRESH draft id.
const dropAfterApplying = (ev: any) => ev("(()=>{const m=window.__mem;for(const [msg] of m.held)m.reply(msg);m.held=[];m.hold=false;window.__socket.close();return true})()");
const reconnected = (waitFor: any, reads: number) => waitFor(`connState==='on'&&window.__mem.served.filter(m=>m.type==='getMemory').length>${reads}`, "FOUND the notes read again after reconnecting", 20_000);
const starts = (text: string) => `document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith(${JSON.stringify(text)})===true`;
const saveDisabled = (ev: any) => ev("document.querySelector('#s-memory [data-mm=\"save\"]')?.disabled");
const formError = (ev: any) => ev("document.querySelector('#s-memory [data-mm-ferr]')?.textContent ?? ''");
const limits = (ev: any) => ev("document.querySelector('#s-memory [data-mm-limits]')?.textContent ?? ''");
const heading = (ev: any) => ev("document.querySelector('#s-memory [data-mm-form] .wr-fhead b')?.textContent ?? null");
const drafts = (ev: any, tabId: string) => ev(`window.__mem.tabs[${JSON.stringify(tabId)}].notes.filter((n)=>n.title==='Twentieth').map((n)=>[n.id,n.body.length])`);
const reload = async (ev: any, waitFor: any) => {
  await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", "FOUND the Reload button");
  await click(ev, '#s-memory [data-mm="reload"]');
  // A value check, not a wait that only times out: poll up to 6 s, then assert what is left on the page.
  let gone = false;
  for (let i = 0; i < 60 && !gone; i++) { gone = (await ev("!document.querySelector('#s-memory [data-mm=\"reload\"]')")) === true; if (!gone) await new Promise((ok) => setTimeout(ok, 100)); }
  assert.equal(gone, true, "the list reloaded: no Reload button is left");
};

test("MM fix10 U1: D saved (reply lost), Reload, D saved again and the owner types more while the reply waits: the reply names the note, so the draft is an edit of it and the 65,692 bytes are counted once", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    const notes = Array.from({ length: 19 }, (_, i) => ({ id: `n${i}`, title: `Note ${i}`, body: "a".repeat(i === 18 ? 3500 : 3000) }));
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "Twentieth"); await typeInto(ev, "body", "y".repeat(8000));
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const reads = (await memSent(ev, "getMemory")).length;
    await dropAfterApplying(ev); await reconnected(waitFor, reads);
    await reload(ev, waitFor);
    await waitFor("document.querySelectorAll('#s-memory [data-mm-row]').length===20", "FOUND the saved note in the list");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]'); // D again: the server answers already (the note was in the previous list)
    await typeInto(ev, "body", "y".repeat(8192)); // typed while the reply waits
    await ev("window.__mem.hold=false;window.__mem.release();true");
    await waitFor(starts("Already saved"), "FOUND the already-saved answer with the draft still open");
    assert.equal(await heading(ev), "Edit note", "the draft is linked to the note the reply named");
    assert.match(await limits(ev), /^20 of 20 notes · 65,692 of 65,536 bytes/, `D counted once at its new size: ${await limits(ev)}`);
    assert.equal(await saveDisabled(ev), true, "Save is held by the byte limit");
    assert.match(await formError(ev), /over 65,536 bytes/);
    assert.equal((await drafts(ev, fixed.id)).length, 1, "one note on the server");
  });
});
test("MM fix10 U2: D saved as note N (draft linked), N deleted by another window, Reload, Save: ONE new note with a new id, and sent again after a lost answer it is not added a third time", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    const tab = JSON.stringify(fixed.id);
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n0", title: "Note 0", body: "s" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "Twentieth"); await typeInto(ev, "body", "one");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]'); await typeInto(ev, "body", "one two");
    await ev("window.__mem.hold=false;window.__mem.release();true");
    await waitFor(starts("Added"), "FOUND the first part saved, the draft still open");
    const first = (await drafts(ev, fixed.id))[0][0];
    await ev(`(()=>{const t=window.__mem.tabs[${tab}];t.notes=t.notes.filter((n)=>n.title!=='Twentieth');t.revision+=1;return true})()`);
    await ev(`__ccDeliver({type:"memoryChanged",tabId:${tab},available:true,revision:window.__mem.tabs[${tab}].revision});true`);
    await reload(ev, waitFor);
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]'); // adds a new note with a fresh draft id
    await waitFor("window.__mem.served.filter((m)=>m.type==='addMemoryNote').length===2", "FOUND the add after the deletion sent");
    const afterDeletion = (await memSent(ev, "addMemoryNote"));
    assert.notEqual(afterDeletion[1].draftId, afterDeletion[0].draftId, "the add after the deletion carries a fresh draft id, not the one the server refuses for good");
    const reads = (await memSent(ev, "getMemory")).length;
    await dropAfterApplying(ev); await reconnected(waitFor, reads);
    await reload(ev, waitFor);
    await click(ev, '#s-memory [data-mm="save"]'); // the same draft again: recognised, not a third note
    await waitFor(`${starts("Already saved")}&&!document.querySelector('#s-memory [data-mm-form]')`, "FOUND the draft cleared");
    const adds = await memSent(ev, "addMemoryNote"), mine = await drafts(ev, fixed.id);
    assert.equal(mine.length, 1, `ONE new note: ${JSON.stringify(mine)}`); assert.notEqual(mine[0][0], first, "a new id");
    assert.equal(adds.length, 3, "first add, the add after the deletion, and its repeat");
    assert.notEqual(adds[1].draftId, adds[0].draftId, "the draft id is fresh after the deletion"); assert.equal(adds[2].draftId, adds[1].draftId, "the repeat carries the same fresh id");
  });
});
test("MM fix10 U2b: the server says the old draft id was already added and then removed: the page takes a fresh id and the next Save adds one note", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n0", title: "Note 0", body: "s" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "Twentieth"); await typeInto(ev, "body", "one");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const reads = (await memSent(ev, "getMemory")).length;
    await dropAfterApplying(ev); await reconnected(waitFor, reads);
    // Another window removes the saved note before the page reads again: the next Save is refused for good with the old id.
    await ev(`(()=>{const t=window.__mem.tabs[${JSON.stringify(fixed.id)}];t.notes=t.notes.filter((n)=>n.title!=='Twentieth');return true})()`);
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Not saved: That note was already added and then removed."), "FOUND the refusal");
    await click(ev, '#s-memory [data-mm="save"]'); // the fresh id; the notes changed since the page read them, so the server asks for a Reload first
    await waitFor("window.__mem.served.filter((m)=>m.type==='addMemoryNote').length===3", "FOUND the add after the refusal sent");
    const afterRefusal = await memSent(ev, "addMemoryNote");
    assert.notEqual(afterRefusal[2].draftId, afterRefusal[0].draftId, "after the server's refusal the page sends a fresh draft id");
    await reload(ev, waitFor);
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(`${starts("Added")}&&!document.querySelector('#s-memory [data-mm-form]')`, "FOUND the new note added");
    const adds = await memSent(ev, "addMemoryNote");
    assert.equal(adds.length, 4); assert.notEqual(adds[2].draftId, adds[0].draftId, "a fresh id after the refusal"); assert.equal(adds[3].draftId, adds[2].draftId, "the fresh id is kept");
    assert.equal((await drafts(ev, fixed.id)).length, 1, "ONE note");
  });
});
test("MM fix10 U3b: the desktop app's export call rejects with a message that holds a path and a code: the page shows plain words only", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }]);
    await openMemory(ev, waitFor);
    await ev("window.cc.canSaveMemoryExport=true;window.cc.saveMemoryExport=()=>Promise.reject(new Error(\"Error invoking remote method 'cc:save-memory-export': Error: EACCES: permission denied, open '" + ["C:", "Users"].join("/") + "/private-owner/x.zip'\"));renderSettings();true");
    await click(ev, '#s-memory [data-mm="export-tab"]');
    await waitFor("document.querySelector('#s-memory [data-mm-xnote]')?.textContent?.startsWith('Not exported')===true", "FOUND the export failure shown");
    const note = await ev("document.querySelector('#s-memory [data-mm-xnote]').textContent") as string;
    assert.equal(note, "Not exported: The export could not be saved.");
    assert.doesNotMatch(note, /EACCES|private-owner|[\\/]|cc:save/);
  });
});
