import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, deliver } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, typeInto } from "./memory-page-helpers.ts";
import { setUp } from "./memory-draft-states.ts";
import { checkInvariants, esc, reloadFromStandIn, settle } from "./memory-draft-invariants.ts";

// Fix round 9. V1: a draft whose note was deleted elsewhere is a plain new-note draft, so Esc never strands it. V2: an unsaved handover text is always shown.
// V3: no "deleted" claim while the page is still checking a note the server named. Each test reads only what the owner sees or what the page sends.
const heading = (ev: any) => ev("document.querySelector('#s-memory [data-mm-form] .wr-fhead b')?.textContent ?? null");
const noteLine = (ev: any) => ev("document.querySelector('#s-memory [data-mm-form=\"note\"] .wr-fnote')?.textContent ?? null");
const value = (ev: any, field: string) => ev(`document.querySelector('#s-memory [data-mm-field=${field}]')?.value ?? null`);
const starts = (text: string) => `document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith(${JSON.stringify(text)})===true`;
const serverNotes = (ev: any, tabId: string, title: string) => ev(`window.__mem.tabs[${JSON.stringify(tabId)}].notes.filter((n)=>n.title===${JSON.stringify(title)}).map((n)=>n.body)`);
const pickerText = (ev: any) => ev("document.querySelector('#s-memory .mm-select').selectedOptions[0].textContent");

test("MM fix11 V1: edit a note, type, the note is deleted elsewhere, Reload, Esc: the draft is an Unsaved draft entry (Resume, Discard), Add note resumes it too, and Save adds ONE new note with the exact text", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n0", title: "Note 0", body: "s" }, { id: "n1", title: "Target", body: "original" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="edit"][data-mm-id="n1"]');
    await typeInto(ev, "body", "my unsaved words");
    await reloadFromStandIn(page, "t.notes=t.notes.filter((n)=>n.id!=='n1')");
    assert.equal(await heading(ev), "New note", "the draft is a plain new-note draft once its note is gone");
    assert.match(String(await noteLine(ev)), /deleted somewhere else/);
    await esc(ev);
    await settle(ev);
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-form]')===null&&document.querySelector('#s-memory [data-mm-draft] [data-mm=\"resume\"]')!==null"), true, "after Esc the draft is an Unsaved draft entry with Resume");
    await checkInvariants(ev, "V1 after Esc");
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-draft] [data-mm=\"cancel\"]'))"), true, "the entry has Discard");
    assert.match(String(await ev("document.querySelector('#s-memory [data-mm-draft]').textContent")), /Unsaved draft.*Target.*my unsaved words/s);
    await click(ev, '#s-memory [data-mm="add"]'); // Add note resumes the same draft: no confirmation, same text
    await settle(ev);
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))"), true, "Add note resumed the draft");
    assert.equal(await ev("document.querySelector('#confirmModal')?.hidden === false"), false, "no discard question for the same draft");
    assert.equal(await value(ev, "title"), "Target"); assert.equal(await value(ev, "body"), "my unsaved words");
    await esc(ev); await settle(ev);
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-draft]'))"), true, "the entry is back after a second Esc");
    await click(ev, '#s-memory [data-mm-draft] [data-mm="resume"]'); await settle(ev);
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))"), true, "Resume opened the draft");
    assert.equal(await value(ev, "body"), "my unsaved words");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(`${starts("Added")}&&!document.querySelector('#s-memory [data-mm-form]')`, "FOUND the note added");
    assert.deepEqual(await serverNotes(ev, fixed.id, "Target"), ["my unsaved words"], "ONE new note with the exact text");
    assert.equal((await memSent(ev, "addMemoryNote")).length, 1); assert.equal((await memSent(ev, "editMemoryNote")).length, 0);
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-draft]'))"), false, "the entry is gone after Save");
  });
});
test("MM fix11 V1b: Discard on the Unsaved draft entry removes the draft and its mark; nothing is saved", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n0", title: "Note 0", body: "s" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]'); await typeInto(ev, "title", "Idea"); await typeInto(ev, "body", "half a thought");
    await esc(ev); await settle(ev);
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-draft]'))"), true, "the entry is shown");
    assert.match(String(await pickerText(ev)), /unsaved/);
    await click(ev, '#s-memory [data-mm-draft] [data-mm="cancel"]');
    await waitFor("!document.querySelector('#s-memory [data-mm-draft]')", "FOUND the entry removed");
    assert.doesNotMatch(String(await pickerText(ev)), /unsaved/);
    assert.equal((await memSent(ev, "addMemoryNote")).length, 0);
  });
});

export const HANDOVER = { state: "present", source: "own", path: "C:\\work\\RESUME.md", content: "Saved handover text", hash: "a".repeat(64), revision: 1 };
const GONE = "t.handover={state:'none',suppressed:false,revision:t.revision}";
test("MM fix11 V2: edit the handover, type, the saved handover is deleted elsewhere, Reload: the typed text is shown exactly, with one plain sentence, Copy and Discard, and no Save that the server would refuse", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: HANDOVER }]);
    await openMemory(ev, waitFor);
    await click(ev, '#s-memory [data-mm="hedit"]');
    await typeInto(ev, "hbody", "my unsaved handover\nsecond line");
    await reloadFromStandIn(page, GONE);
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-left]'))"), true, "the retained handover text is shown");
    await checkInvariants(ev, "handover draft, saved handover deleted elsewhere");
    assert.equal(await value(ev, "hbody"), null, "no editor field is offered");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-lefttext]').value"), "my unsaved handover\nsecond line", "exactly the typed text");
    assert.match(String(await ev("document.querySelector('#s-memory [data-mm-left] .wr-fnote').textContent")), /^There is no saved handover now\. Your text is still here: copy it\. When Save above the chat is available, press it to make a new handover, then paste your text in\.$/);
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-hcard] [data-mm=\"save\"]'))"), false, "no Save the server would refuse");
    await ev("Object.defineProperty(navigator,'clipboard',{value:{writeText:async(t)=>{window.__copied=t}},configurable:true});true");
    await click(ev, '#s-memory [data-mm="hcopy"]');
    await waitFor(starts("Copied."), "FOUND the copy confirmed");
    assert.equal(await ev("window.__copied"), "my unsaved handover\nsecond line");
    await click(ev, '#s-memory [data-mm-left] [data-mm="cancel"]');
    await waitFor("!document.querySelector('#s-memory [data-mm-left]')", "FOUND the text discarded");
    assert.doesNotMatch(String(await pickerText(ev)), /unsaved/);
    assert.equal((await memSent(ev, "editMemoryHandover")).length, 0);
  });
});
test("MM fix11 V2b: the same after Esc (the draft is closed): the retained text is still shown once the saved handover is gone", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: HANDOVER }]);
    await openMemory(ev, waitFor);
    await click(ev, '#s-memory [data-mm="hedit"]'); await typeInto(ev, "hbody", "closed but kept");
    await ev(`(()=>{document.querySelector('#s-memory [data-mm-field=hbody]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));return true})()`);
    await waitFor("!document.querySelector('#s-memory [data-mm-form]')", "FOUND the editor closed");
    await checkInvariants(ev, "handover draft closed, handover present (Continue editing)");
    await reloadFromStandIn(page, GONE);
    await checkInvariants(ev, "handover draft closed, saved handover deleted elsewhere");
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-left]'))"), true, "the retained handover text is shown");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-lefttext]').value"), "closed but kept");
  });
});

const refusedKnown = async (page: any) => {
  const { ev, waitFor } = page;
  await setUp(page, "sent, reply lost");
  await typeInto(ev, "body", "one two");
  await ev("window.__mem.refuse='Plain refusal.';window.__mem.holdReads=true;true");
  await click(ev, '#s-memory [data-mm="save"]');
  await waitFor("window.__mem.held.some(([m])=>m.type==='getMemory')", "FOUND the re-read held");
};
test("MM fix11 V3a: a refusal names the saved note and the re-read is pending: no deletion text, Save held; the list arrives with the note: a linked edit, Save sends an edit with the exact text", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await refusedKnown(page);
    assert.match(String(await noteLine(ev)), /Checking the saved note/);
    assert.doesNotMatch(String(await ev("document.querySelector('#s-memory [data-mm-form]').textContent")), /deleted somewhere else/);
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=\"save\"]').disabled"), true, "Save waits for the check");
    await ev("window.__mem.holdReads=false;window.__mem.release();true"); await settle(ev);
    assert.equal(await heading(ev), "Edit note", "a linked edit");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=\"save\"]').disabled"), false, "Save is open");
    assert.equal(await noteLine(ev), null, "no claim at all about the note");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Saved"), "FOUND the edit saved");
    const edits = await memSent(ev, "editMemoryNote");
    assert.equal(edits.length, 1); assert.equal(edits[0].note.body, "one two");
    assert.deepEqual(await serverNotes(ev, fixed.id, "Draft"), ["one two"]);
  });
});
test("MM fix11 V3b: the same refusal, but the list that arrives after the read does not hold the note: only then the deletion line, a plain new-note draft, and Save adds ONE note with a fresh draft id", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await refusedKnown(page);
    const firstId = (await memSent(ev, "addMemoryNote"))[0].draftId;
    await ev(`(()=>{const t=window.__mem.tabs[${JSON.stringify(fixed.id)}];t.notes=t.notes.filter((n)=>n.title!=='Draft');return true})()`);
    await ev("window.__mem.holdReads=false;window.__mem.release();true"); await settle(ev);
    assert.match(String(await noteLine(ev)), /deleted somewhere else/, "the deletion line shows once the read says so");
    assert.equal(await heading(ev), "New note");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Added"), "FOUND the note added");
    const adds = await memSent(ev, "addMemoryNote");
    assert.equal(adds.length, 3); assert.notEqual(adds[2].draftId, firstId, "a fresh draft id"); assert.equal(adds[2].note.body, "one two");
    assert.deepEqual(await serverNotes(ev, fixed.id, "Draft"), ["one two"], "ONE note");
  });
});
test("MM fix11 V3c: while the notes cannot be read a draft is kept and the page says so; it shows again when they can be read", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n0", title: "Note 0", body: "s" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]'); await typeInto(ev, "title", "Kept"); await typeInto(ev, "body", "still here");
    await ev(`(()=>{const t=window.__mem.tabs[${JSON.stringify(fixed.id)}];t.available=false;t.reason='The notes file cannot be read.';t.revision+=1;return true})()`);
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: false });
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", "FOUND Reload"); await click(ev, '#s-memory [data-mm="reload"]');
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-hold]'))", "FOUND the hold box");
    assert.match(String(await ev("document.querySelector('#s-memory [data-mm-hold]').textContent")), /Your unsaved text is kept and shows again when they can be read\./);
    await ev(`(()=>{const t=window.__mem.tabs[${JSON.stringify(fixed.id)}];t.available=true;t.revision+=1;return true})()`);
    await click(ev, '#s-memory [data-mm="check"]');
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-form]'))", "FOUND the draft again");
    assert.equal(await value(ev, "body"), "still here");
  });
});
