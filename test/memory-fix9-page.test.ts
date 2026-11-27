import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, status, typeInto } from "./memory-page-helpers.ts";

// Fix round 7. T1: the server names the note it saved for a known draft (also in a refusal); the page keeps the draft as an edit of that note.
const appliedThenDropped = (ev: any) => ev("(()=>{const m=window.__mem;for(const [msg] of m.held)m.reply(msg);m.held=[];m.hold=false;window.__socket.close();return true})()");
const reconnected = async (waitFor: any, reads: number) => waitFor(`connState==='on'&&window.__mem.served.filter(m=>m.type==='getMemory').length>${reads}`, "FOUND the notes read again after reconnecting", 20_000);
const starts = (text: string) => `document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith(${JSON.stringify(text)})===true`;
const saveDisabled = (ev: any) => ev("document.querySelector('#s-memory [data-mm=\"save\"]')?.disabled");
const formError = (ev: any) => ev("document.querySelector('#s-memory [data-mm-ferr]')?.textContent ?? ''");
const serverNotes = (ev: any, tabId: string) => ev(`window.__mem.tabs[${JSON.stringify(tabId)}].notes.map((n)=>[n.id,n.body.length])`);
const limits = (ev: any) => ev("document.querySelector('#s-memory [data-mm-limits]')?.textContent ?? ''");

test("MM fix9 T1a: 19 notes (57,500 bytes), the 20th (8,000 bytes) added with draft D, answer lost, Reload shows 20; D grown to 8,192 and Saved is refused by the server naming the note; Save stays blocked by the limit (not as note 21), and after shortening D, Save succeeds as an update of the SAME note: still 20 notes", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    const notes = Array.from({ length: 19 }, (_, i) => ({ id: `n${i}`, title: `Note ${i}`, body: "a".repeat(i === 18 ? 3500 : 3000) }));
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes }]);
    await openMemory(ev, waitFor, "[data-mm-empty],[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "Twentieth"); await typeInto(ev, "body", "y".repeat(8000));
    assert.equal(await saveDisabled(ev), false, `Save is open before the first send: ${await formError(ev)}`);
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const reads = (await memSent(ev, "getMemory")).length;
    await appliedThenDropped(ev);
    await reconnected(waitFor, reads);
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", "FOUND the Reload button");
    await click(ev, '#s-memory [data-mm="reload"]');
    await waitFor("!document.querySelector('#s-memory [data-mm=\"reload\"]')&&document.querySelectorAll('#s-memory [data-mm-row]').length===20", "FOUND the reloaded list holding 20 notes");
    const savedId = (await serverNotes(ev, fixed.id))[19][0];
    await typeInto(ev, "body", "y".repeat(8192));
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Not saved: All notes together"), "FOUND the server refusal shown");
    // The refusal named the saved note: the draft is an edit of it, counted once, so the combined-byte limit blocks Save and the count stays 20.
    assert.equal(await saveDisabled(ev), true, "Save is held by the byte limit, not left open by a lost link");
    assert.match(await formError(ev), /over 65,536 bytes/);
    assert.match(await limits(ev), /^20 of 20 notes/, `the draft is not counted as note 21: ${await limits(ev)}`);
    await typeInto(ev, "body", "y".repeat(7000));
    assert.equal(await saveDisabled(ev), false, `Save is enabled after shortening: ${await formError(ev)}`);
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(`${starts("Saved")}&&!document.querySelector('#s-memory [data-mm-form]')`, "FOUND the update saved and the form closed");
    const sent = await memSent(ev, "editMemoryNote");
    assert.equal(sent.length, 1, "the last Save was an edit of the saved note"); assert.equal(sent[0].noteId, savedId);
    const after = await serverNotes(ev, fixed.id);
    assert.equal(after.length, 20, "still 20 notes"); assert.deepEqual(after[19], [savedId, 7000], "the SAME note, now 7,000 bytes");
    assert.ok((await status(ev)).startsWith("Saved"));
  });
});
test("MM fix9 T1b: a refusal for a draft the server never saved keeps today's behaviour: it counts as a fresh draft again (no noteId in the reply)", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: Array.from({ length: 19 }, (_, i) => ({ id: `g${i}`, title: `G ${i}`, body: "s" })) }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "T"); await typeInto(ev, "body", "b");
    await ev("window.__mem.refuse='Plain refusal.';true");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Not saved: Plain refusal."), "FOUND the refusal shown");
    assert.match(await limits(ev), /^20 of 20 notes/, "the refused draft counts as the 20th note again");
    assert.equal((await serverNotes(ev, fixed.id)).length, 19, "nothing was saved");
  });
});
