import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, deliver, J } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, status, typeInto } from "./memory-page-helpers.ts";
import { rows, resultOf, leaderWord, expected } from "./memory-outcome-table.ts";

// Fix round 6. S1: a draft that was already sent (its answer lost) is never counted as one more note, so Save stays available after a Reload and the server answers.
// S2: the page words a handover edit or delete from the server's `outcome` alone, the same word the Leader's memoryEffect gives, for every row of the shared table.
const appliedThenDropped = (ev: any) => ev("(()=>{const m=window.__mem;for(const [msg] of m.held)m.reply(msg);m.held=[];m.hold=false;window.__socket.close();return true})()");
const reconnected = async (waitFor: any, reads: number) => waitFor(`connState==='on'&&window.__mem.served.filter(m=>m.type==='getMemory').length>${reads}`, "FOUND the notes read again after reconnecting", 20_000);
const starts = (text: string) => `document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith(${JSON.stringify(text)})===true`;
const DROPPED = "The connection dropped. Press Save again.";
const saveDisabled = (ev: any) => ev("document.querySelector('#s-memory [data-mm=\"save\"]')?.disabled");
const formError = (ev: any) => ev("document.querySelector('#s-memory [data-mm-ferr]')?.textContent ?? ''");
const serverNotes = (ev: any, tabId: string) => ev(`window.__mem.tabs[${JSON.stringify(tabId)}].notes.map((n)=>[n.title,n.body.length])`);

async function lostThenReloaded(page: any, notes: Array<{ id: string; title: string; body: string }>, body: string) {
  const { ev, waitFor, fixed } = page;
  await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes }]);
  await openMemory(ev, waitFor, "[data-mm-empty],[data-mm-row]");
  await click(ev, '#s-memory [data-mm="add"]');
  await typeInto(ev, "title", "Twentieth"); await typeInto(ev, "body", body);
  assert.equal(await saveDisabled(ev), false, `Save is open before the first send: ${await formError(ev)}`);
  await ev("window.__mem.hold=true;true");
  await click(ev, '#s-memory [data-mm="save"]');
  const reads = (await memSent(ev, "getMemory")).length;
  await appliedThenDropped(ev); // the server applied it; the answer never arrived
  await reconnected(waitFor, reads);
  await waitFor(starts(DROPPED), "FOUND the page asks for a second Save");
  await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", "FOUND the Reload button (the notes changed somewhere else)");
  await click(ev, '#s-memory [data-mm="reload"]');
  await waitFor(`!document.querySelector('#s-memory [data-mm="reload"]')&&document.querySelectorAll('#s-memory [data-mm-row]').length===${notes.length + 1}`, "FOUND the reloaded list holding the saved note");
}

test("MM fix8 S1a: 19 notes, the 20th added with draft D, answer lost, reconnect and Reload (list shows 20): Save stays enabled, pressing it sends D and ends with ONE 20th note and the draft cleared", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await lostThenReloaded(page, Array.from({ length: 19 }, (_, i) => ({ id: `n${i}`, title: `Note ${i}`, body: "small" })), "the twentieth");
    assert.equal(await saveDisabled(ev), false, `Save is still enabled after Reload: ${await formError(ev)}`);
    assert.equal(await formError(ev), "", "no limit message for a note that is already saved");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(`${starts("Already saved")}&&!document.querySelector('#s-memory [data-mm-form]')`, "FOUND answered already saved and the draft cleared");
    const sent = await memSent(ev, "addMemoryNote");
    assert.equal(sent.length, 2); assert.equal(sent[0].draftId, sent[1].draftId, "D was sent again");
    assert.equal((await serverNotes(ev, fixed.id)).length, 20, "ONE 20th note");
  });
});
test("MM fix8 S1b: the combined-byte case: the saved note already counts in the reloaded list, so Save is not blocked as 'over 64 KiB'; the server answers it", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await lostThenReloaded(page, Array.from({ length: 7 }, (_, i) => ({ id: `b${i}`, title: `Big ${i}`, body: "x".repeat(8000) })), "y".repeat(8000));
    assert.equal(await saveDisabled(ev), false, `Save is still enabled after Reload: ${await formError(ev)}`);
    assert.equal(await formError(ev), "");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(`${starts("Already saved")}&&!document.querySelector('#s-memory [data-mm-form]')`, "FOUND answered already saved and the draft cleared");
    assert.equal((await serverNotes(ev, fixed.id)).length, 8, "ONE new note");
  });
});
test("MM fix8 S1c: a fresh draft still counts (Delete one first at 20 notes), and a draft the server REFUSED counts again like a fresh one", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: Array.from({ length: 20 }, (_, i) => ({ id: `f${i}`, title: `F ${i}`, body: "s" })) }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "T"); await typeInto(ev, "body", "b");
    assert.equal(await saveDisabled(ev), true, "a fresh 21st note is held");
    assert.match(await formError(ev), /Delete one first/);
  });
  await withPage(async ({ ev, waitFor, fixed }) => {
    const tab = JSON.stringify(fixed.id);
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: Array.from({ length: 19 }, (_, i) => ({ id: `g${i}`, title: `G ${i}`, body: "s" })) }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "T"); await typeInto(ev, "body", "b");
    await ev("window.__mem.refuse='Plain refusal.';true");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Not saved: Plain refusal."), "FOUND the refusal shown");
    // Another window adds the 20th note; the reload shows 20. The refused draft was NOT saved, so it is a 21st note again.
    await ev(`(()=>{const t=window.__mem.tabs[${tab}];t.notes.push({id:'other',title:'Other',body:'s',createdAt:'2026-11-25T08:00:00.000Z',updatedAt:'2026-11-25T08:00:00.000Z'});t.revision+=1;return true})()`);
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: 2 });
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", "FOUND the Reload button");
    await click(ev, '#s-memory [data-mm="reload"]');
    await waitFor("document.querySelectorAll('#s-memory [data-mm-row]').length===20", "FOUND the reloaded list of 20");
    assert.equal(await saveDisabled(ev), true, "the refused draft counts again");
    assert.match(await formError(ev), /Delete one first/);
  });
});

// ---- S2 ----
const UNCLEAR = "Not confirmed: the answer was not understood.";
const lead = (kind: "edit" | "delete", word: string) => word === "applied" ? (kind === "edit" ? "Handover saved." : "Handover deleted.") : word === "partial" ? "Saved only in part." : kind === "edit" ? "Not saved." : "Not deleted.";
test("MM fix8 S2d: for every row of the shared table the page says what the Leader's memoryEffect says (applied, partial or refused), from the server's outcome field only", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: { state: "present", source: "own", path: "x", content: "old", hash: "a".repeat(64), revision: 1 } }]);
    await openMemory(ev, waitFor, "[data-mm-hcard]");
    const seen = new Set<string>(); let count = 0;
    for (const row of rows()) {
      const word = leaderWord(row); assert.equal(word, expected(row)); seen.add(word);
      await ev(`window.__mem.handoverReply=${J({ changeResult: resultOf(row), outcome: word })};true`);
      if (row.kind === "edit") {
        if (!(await ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))"))) await click(ev, '#s-memory [data-mm="hedit"]');
        await typeInto(ev, "hbody", `edited ${++count}`); await click(ev, '#s-memory [data-mm="save"]');
      } else {
        if (await ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))")) await click(ev, '#s-memory [data-mm="cancel"]');
        await click(ev, '#s-memory [data-mm="hdelete"]'); await click(ev, "#confirmOk");
      }
      await waitFor("!document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith('Saving')&&!document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith('Deleting')", "FOUND the reply shown");
      const said = await status(ev), tone = await ev("document.querySelector('#s-memory [data-mm-status]').dataset.tone");
      assert.ok(said.startsWith(lead(row.kind, word)), `${JSON.stringify(row)} -> ${word}: "${said}"`);
      assert.equal(tone, word === "applied" ? "ok" : "bad", JSON.stringify(row));
      assert.equal(said.startsWith(UNCLEAR), false);
    }
    assert.deepEqual([...seen].sort(), ["applied", "partial", "refused"]);
    // The review's example: the delete whose intent write failed says nothing was deleted, never "Saved only in part".
    const review = { kind: "delete", project: "skipped", vault: "skipped", recorded: false, moved: false } as const;
    await ev(`window.__mem.handoverReply=${J({ changeResult: resultOf(review), outcome: "refused" })};true`);
    if (await ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))")) await click(ev, '#s-memory [data-mm="cancel"]');
    await click(ev, '#s-memory [data-mm="hdelete"]'); await click(ev, "#confirmOk");
    await waitFor("!document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith('Deleting')", "FOUND the reply shown");
    const text = await status(ev);
    assert.match(text, /^Not deleted\. /); assert.match(text, /Nothing was deleted/); assert.equal(/Saved only in part/.test(text), false, text);
    // No word at all (an answer the page does not understand) is never shown as a success.
    await ev(`window.__mem.handoverReply=${J({ changeResult: resultOf(review) })};true`);
    await click(ev, '#s-memory [data-mm="hdelete"]'); await click(ev, "#confirmOk");
    await waitFor("!document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith('Deleting')", "FOUND the reply shown");
    assert.ok((await status(ev)).startsWith(UNCLEAR), await status(ev));
  });
});
