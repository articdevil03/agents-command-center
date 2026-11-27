import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, deliver, J } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, typeInto, status, text } from "./memory-page-helpers.ts";

// Fix round 1, part 2, page half. F16: a save never erases newer typing. F17: the server's memoryProposalOutcome decides what the page says.
const NOTE = { id: "n1", title: "Deploy", body: "old text" };
const field = (ev: any, name: string) => ev(`document.querySelector('#s-memory [data-mm-field=${name}]')?.value ?? null`);
const wait = (ev: any, ms: number) => ev(`new Promise(r=>setTimeout(r,${ms}))`);
const FIRST_PART = `/first part was saved/.test(document.querySelector('#s-memory [data-mm-status]').textContent)`;
// The same line as an assertion, not a wait: when the page does not say it, the test fails on the value, never on a timeout.
const SAID_FIRST_PART = `/first part was saved/.test(document.querySelector('#s-memory [data-mm-status]')?.textContent ?? '')`;

test("MM fix2 F16: typing after pressing Save stays in the editor, the first part is saved, and the next Save sends the newer text", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [NOTE] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm-row="n1"] [data-mm="edit"]');
    await typeInto(ev, "body", "first part");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    assert.equal((await memSent(ev, "editMemoryNote")).at(-1).note.body, "first part", "the first Save sent only what was typed then");
    await typeInto(ev, "body", "first part and newer typing");
    await ev("window.__mem.hold=false;window.__mem.release();true");
    await wait(ev, 500); assert.equal(await ev(SAID_FIRST_PART), true, "the page says the first part was saved");
    assert.equal(await status(ev), "Saved “Deploy”. The first part was saved. Your newer typing is still here and is not saved yet.");
    assert.equal(await field(ev, "body"), "first part and newer typing", "the newer typing was not erased");
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))"), true, "the editor stays open");
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-dirty]'))"), true, "it is marked as unsaved");
    assert.equal(await ev(`window.__mem.tabs[${J(fixed.id)}].notes[0].body`), "first part", "the server holds only the first part");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("!document.querySelector('#s-memory [data-mm-form]')", "FOUND the editor closed after the second Save");
    assert.equal(await ev(`window.__mem.tabs[${J(fixed.id)}].notes[0].body`), "first part and newer typing", "the second Save stored the newer text");
  });
});

test("MM fix2 F16: a new note saved while the owner keeps typing becomes an edit of that note, never a second copy", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }]);
    await openMemory(ev, waitFor);
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "Fresh"); await typeInto(ev, "body", "one");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    await typeInto(ev, "body", "one two");
    await ev("window.__mem.hold=false;window.__mem.release();true");
    await wait(ev, 500); assert.equal(await ev(SAID_FIRST_PART), true, "the page says the first part was saved");
    assert.equal(await field(ev, "body"), "one two");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("!document.querySelector('#s-memory [data-mm-form]')", "FOUND the editor closed");
    assert.equal((await memSent(ev, "addMemoryNote")).length, 1, "the new note was added once");
    assert.equal((await memSent(ev, "editMemoryNote")).length, 1, "the second Save edited it");
    assert.deepEqual(await ev(`window.__mem.tabs[${J(fixed.id)}].notes.map(n=>[n.title,n.body])`), [["Fresh", "one two"]], "exactly one note holds the newer text");
  });
});

test("MM fix2 F16: the handover editor keeps newer typing too, and an untouched field still closes as before", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: { state: "present", source: "own", path: "C:/work/RESUME.md", content: "old handover", hash: "a".repeat(64), revision: 1 } }]);
    await openMemory(ev, waitFor);
    await click(ev, '#s-memory [data-mm="hedit"]');
    await typeInto(ev, "hbody", "handover one");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    await typeInto(ev, "hbody", "handover one and more");
    await ev("window.__mem.hold=false;window.__mem.release();true");
    await wait(ev, 500); assert.equal(await ev(SAID_FIRST_PART), true, "the page says the first part was saved");
    assert.equal(await field(ev, "hbody"), "handover one and more", "the newer handover text was not erased");
    assert.equal(await ev(`window.__mem.tabs[${J(fixed.id)}].handover.content`), "handover one");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("!document.querySelector('#s-memory [data-mm-form]')", "FOUND the handover editor closed");
    assert.equal(await ev(`window.__mem.tabs[${J(fixed.id)}].handover.content`), "handover one and more");
    // Nothing typed after Save: the editor closes with the plain message, as before.
    await click(ev, '#s-memory [data-mm="hedit"]');
    await typeInto(ev, "hbody", "last");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("!document.querySelector('#s-memory [data-mm-form]')", "FOUND the editor closed with nothing newer");
    assert.doesNotMatch(await status(ev), /first part/);
  });
});

const SUMMARY = "Memory change: Edit a note\nScope: This tab (Development)\nBefore:\nTitle: Deploy\n\nold\n\nAfter:\nTitle: Deploy\n\nnew";
test("MM fix2 F17: the page says what the server's outcome message says, only for its own proposals, and never guesses", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }]);
    await openMemory(ev, waitFor);
    const seed = (ids: string[], revision = 7) => ev(`(()=>{const s=structuredClone(window.__ccSeed);s.memory={tabId:${J(fixed.id)},available:true,revision:${revision}};s.projects[0].tabs[0].pendingApprovals=${J(ids.map((id, i) => ({ approvalId: id, tool: "memory-change", summary: SUMMARY, createdAt: i + 1 })))};window.__ccSeed=s;__ccDeliver({...structuredClone(s),type:'state'});return true})()`);
    const outcome = (proposalId: string | null, result: string, reason: string | null = null) => deliver(ev, { type: "memoryProposalOutcome", tabId: fixed.id, proposalId, result, reason, revision: null });
    const clear = () => ev("document.querySelector('#toast').textContent='';true");
    const toast = () => text(ev, "#toast");
    const said = async (expected: string, label: string) => { await waitFor(`document.querySelector('#toast').textContent===${J(expected)}`, `FOUND ${label}`); await clear(); };

    await seed(["p1", "p2", "p3", "p4", "p5"]);
    await waitFor("Boolean(document.querySelector('[data-mm-proposal]:not([hidden])'))", "FOUND the memory proposal card");
    // Another proposal's outcome changes nothing.
    await outcome("someone-else", "applied"); await outcome(null, "applied"); await wait(ev, 200);
    assert.equal(await toast(), "", "an outcome for another proposal id says nothing");
    await outcome("p1", "mystery"); await wait(ev, 200);
    assert.equal(await toast(), "", "a result the page does not know says nothing, even for its own proposal");
    await outcome("p1", "applied"); await said("Memory change applied. Settings, Memory shows it.", "applied for p1");
    await outcome("p2", "refused", "The handover changed since the proposal was made"); await said("Not applied. The handover changed since the proposal was made. Nothing changed.", "refused with the server's reason");
    await outcome("p3", "stale"); await said("Not applied. The notes changed while you decided. Nothing changed.", "stale");
    await outcome("p4", "denied"); await said("Memory change denied. Nothing changed.", "denied");
    await outcome("p5", "stopped", "The tab was changed or removed."); await said("Memory change stopped. The tab was changed or removed. Nothing changed.", "stopped, with the server's own reason");

    // No guessing: a proposal that leaves, with this window's Allow and a new revision, and no outcome, shows nothing at all.
    await seed(["p6"]);
    await waitFor("Boolean(document.querySelector('[data-mm-proposal]:not([hidden])'))", "FOUND the next card");
    await ev("approvalAnswers.set('p6',{requestId:'x',status:'done',allow:true});true");
    await seed([]);
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: 12 });
    await wait(ev, 4600); // longer than the old four-second guess window
    assert.equal(await toast(), "", "no outcome message: nothing is claimed, whatever the revision did and however long it took");
    // An outcome that arrives after the card left is still announced (the state message and the outcome can come in either order).
    await outcome("p6", "applied"); await said("Memory change applied. Settings, Memory shows it.", "applied after the card left");
  });
});
