import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, deliver, delay } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, typeInto } from "./memory-page-helpers.ts";
import { setUp } from "./memory-draft-states.ts";
import { checkInvariants, esc, reloadFromStandIn, settle } from "./memory-draft-invariants.ts";
const HANDOVER = { state: "present", source: "own", path: "C:\work\RESUME.md", content: "Saved handover text", hash: "a".repeat(64), revision: 1 };

// Fix round 10. THE RULE: unknown is never a conclusion. An unavailable read, an unanswered read or a lost reply never changes a draft's note id, draft id, removed flag or text.
// W1 unavailable read, W2 unanswered re-read (deadline), W3 a Save in flight is never clean, W4 a recreated note is no longer "removed", W5 the handover sentence names the real control.
const heading = (ev: any) => ev("document.querySelector('#s-memory [data-mm-form] .wr-fhead b')?.textContent ?? null");
const noteLine = (ev: any) => ev("document.querySelector('#s-memory [data-mm-form=\"note\"] .wr-fnote')?.textContent ?? null");
const value = (ev: any, field: string) => ev(`document.querySelector('#s-memory [data-mm-field=${field}]')?.value ?? null`);
const starts = (text: string) => `document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith(${JSON.stringify(text)})===true`;
const tabOf = (id: string) => `window.__mem.tabs[${JSON.stringify(id)}]`;
const makeUnreadable = async (page: any) => {
  const { ev, waitFor, fixed } = page;
  await ev(`(()=>{const t=${tabOf(fixed.id)};t.available=false;t.reason='The notes file cannot be read.';t.revision+=1;return true})()`);
  await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: false });
  await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", "FOUND Reload"); await click(ev, '#s-memory [data-mm="reload"]');
  await waitFor("Boolean(document.querySelector('#s-memory [data-mm-hold]'))", "FOUND the unreadable view");
};
const makeReadable = async (page: any) => {
  const { ev, fixed } = page;
  await ev(`(()=>{const t=${tabOf(fixed.id)};t.available=true;t.revision+=1;return true})()`);
  await click(ev, '#s-memory [data-mm="check"]'); await settle(ev);
};

test("MM fix12 W1: edit a note with unsaved text, Reload while the notes cannot be read, then Check again: the draft is still an edit of THAT note, Save updates it, one note in total", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n0", title: "Note 0", body: "s" }, { id: "n1", title: "Target", body: "original" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="edit"][data-mm-id="n1"]'); await typeInto(ev, "body", "my unsaved words");
    await makeUnreadable(page);
    await checkInvariants(ev, "W1 unreadable");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-lefttext]')?.value ?? null"), "my unsaved words", "the unreadable view shows the draft text");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-lefttitle]')?.textContent ?? null"), "Target");
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-left] [data-mm=\"hcopy\"]'))&&Boolean(document.querySelector('#s-memory [data-mm-left] [data-mm=\"cancel\"]'))"), true, "Copy and Discard are there");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=\"save\"]')===null"), true, "no Save while the notes cannot be read");
    await ev("Object.defineProperty(navigator,'clipboard',{value:{writeText:async(t)=>{window.__copied=t}},configurable:true});true");
    await click(ev, '#s-memory [data-mm-left] [data-mm="hcopy"]'); await waitFor(starts("Copied."), "FOUND Copied");
    assert.equal(await ev("window.__copied"), "my unsaved words", "Copy sends the draft text");
    await makeReadable(page);
    assert.equal(await heading(ev), "Edit note", "still an edit of the saved note");
    assert.equal(await noteLine(ev), null, "no claim that the note was deleted");
    assert.equal(await value(ev, "body"), "my unsaved words");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Saved"), "FOUND the note saved");
    assert.equal((await memSent(ev, "editMemoryNote")).length, 1); assert.equal((await memSent(ev, "addMemoryNote")).length, 0);
    assert.deepEqual(await ev(`${tabOf(fixed.id)}.notes.map((n)=>[n.id,n.body])`), [["n0", "s"], ["n1", "my unsaved words"]], "one note, updated in place");
  });
});
test("MM fix12 W1b: an unsaved handover text is shown (text, Copy, Discard, no Save) while the notes cannot be read, and Discard removes it", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: HANDOVER }]);
    await openMemory(ev, waitFor);
    await click(ev, '#s-memory [data-mm="hedit"]'); await typeInto(ev, "hbody", "handover words");
    await makeUnreadable(page);
    await checkInvariants(ev, "W1b unreadable handover");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-lefttext]')?.value ?? null"), "handover words");
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-hold] [data-mm=\"save\"],#s-memory [data-mm-left] [data-mm=\"save\"]'))"), false);
    await click(ev, '#s-memory [data-mm-left] [data-mm="cancel"]');
    await waitFor("!document.querySelector('#s-memory [data-mm-left]')", "FOUND the text discarded");
    await makeReadable(page);
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-form]')===null"), true, "the discarded draft does not come back");
  });
});

const refusedKnown = async (page: any, deadline: number) => {
  const { ev, waitFor } = page;
  await ev(`window.CC_MEMORY.CHECK_DEADLINE_MS=${deadline};true`);
  await setUp(page, "sent, reply lost");
  await typeInto(ev, "body", "one two");
  await ev("window.__mem.refuse='Plain refusal.';window.__mem.holdReads=true;true");
  await click(ev, '#s-memory [data-mm="save"]');
  await waitFor("window.__mem.held.some(([m])=>m.type==='getMemory')", "FOUND the re-read held");
};
test("MM fix12 W2: a re-read that never answers: after the deadline the checking ends with a neutral line, Save and Reload work, the draft is unchanged; a late answer is applied normally", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await refusedKnown(page, 400);
    assert.match(String(await noteLine(ev)), /Checking the saved note/);
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=\"save\"]').disabled"), true, "held while checking");
    await delay(1800); // well past the 300 to 400 ms test deadline: the answer to the check is still held
    assert.doesNotMatch(String(await noteLine(ev)), /Checking the saved note/, "the checking ended after the deadline");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-status]').textContent"), "Could not check the saved note yet. Press Reload.");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=\"save\"]').disabled"), false, "Save is open again");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=\"reload\"]')?.disabled"), false, "Reload is open");
    assert.equal(await ev("document.querySelectorAll('#s-memory [data-mm=\"reload\"]').length"), 1, "exactly one Reload");
    assert.equal(await heading(ev), "Edit note", "the note id is kept"); assert.equal(await value(ev, "body"), "one two"); assert.equal(await value(ev, "title"), "Draft");
    assert.doesNotMatch(String(await noteLine(ev)), /deleted/);
    await ev("window.__mem.holdReads=false;window.__mem.release();true"); await settle(ev);
    assert.equal(await noteLine(ev), null, "the late answer resolved it: the note is there");
    assert.equal(await heading(ev), "Edit note"); assert.equal(await value(ev, "body"), "one two");
    await click(ev, '#s-memory [data-mm="save"]'); await waitFor(starts("Saved"), "FOUND the edit saved");
    assert.deepEqual(await ev(`${tabOf(fixed.id)}.notes.filter((n)=>n.title==='Draft').map((n)=>n.body)`), ["one two"], "one note");
  });
});
test("MM fix12 W2b: after the deadline Reload asks again; a note that is then missing in the completed read becomes a new-note draft with the text kept", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await refusedKnown(page, 300);
    await delay(1800); // well past the 300 to 400 ms test deadline: the answer to the check is still held
    assert.doesNotMatch(String(await noteLine(ev)), /Checking the saved note/, "the checking ended after the deadline");
    await ev(`(()=>{const t=${tabOf(fixed.id)};t.notes=t.notes.filter((n)=>n.title!=='Draft');window.__mem.holdReads=false;return true})()`);
    await click(ev, '#s-memory [data-mm="reload"]'); await settle(ev);
    assert.equal(await heading(ev), "New note"); assert.match(String(await noteLine(ev)), /deleted somewhere else/); assert.equal(await value(ev, "body"), "one two");
  });
});

test("MM fix12 W3: Save a changed text, undo back to the saved text, press Esc before the reply: the draft is kept, and after the reply the owner's latest text is still there", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n1", title: "Target", body: "A" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="edit"][data-mm-id="n1"]'); await typeInto(ev, "body", "B");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]'); await waitFor("window.__mem.held.some(([m])=>m.type==='editMemoryNote')", "FOUND the Save held");
    await typeInto(ev, "body", "A");
    await esc(ev); await settle(ev);
    await checkInvariants(ev, "W3 after Esc");
    assert.equal(await ev("[...document.querySelectorAll('#s-memory button[data-mm=\"edit\"]')].some((b)=>/^Continue/.test(b.textContent))"), true, "the draft is kept and reachable");
    await ev("window.__mem.hold=false;window.__mem.release();true"); await settle(ev);
    assert.deepEqual(await ev(`${tabOf(fixed.id)}.notes.map((n)=>n.body)`), ["B"], "the reply saved what was sent");
    await click(ev, '#s-memory button[data-mm="edit"][data-mm-id="n1"]'); await settle(ev);
    assert.equal(await value(ev, "body"), "A", "the owner's latest text is still there");
  });
});

test("MM fix12 W4: a deleted note's draft is saved as a new note and the owner types more before the reply: after the reply the 'Save adds it as a new note' line is gone", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n0", title: "Note 0", body: "s" }, { id: "n1", title: "Target", body: "original" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="edit"][data-mm-id="n1"]'); await typeInto(ev, "body", "words");
    await reloadFromStandIn(page, "t.notes=t.notes.filter((n)=>n.id!=='n1')");
    assert.match(String(await noteLine(ev)), /Save adds it as a new note/);
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]'); await waitFor("window.__mem.held.some(([m])=>m.type==='addMemoryNote')", "FOUND the add held");
    await typeInto(ev, "body", "words and more");
    await ev("window.__mem.hold=false;window.__mem.release();true"); await settle(ev);
    await waitFor(starts("Added"), "FOUND the add answered");
    assert.equal(await heading(ev), "Edit note", "linked to the new note");
    assert.equal(await noteLine(ev), null, "no stale explanation");
  });
});

test("MM fix12 W5: the missing-handover sentence names the real control, and that control exists on the page", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: HANDOVER }]);
    await openMemory(ev, waitFor);
    await click(ev, '#s-memory [data-mm="hedit"]'); await typeInto(ev, "hbody", "x");
    await reloadFromStandIn(page, "t.handover={state:'none',suppressed:false,revision:t.revision}");
    const sentence = String(await ev("document.querySelector('#s-memory [data-mm-left] .wr-fnote').textContent"));
    assert.equal(sentence, "There is no saved handover now. Your text is still here: copy it. When Save above the chat is available, press it to make a new handover, then paste your text in.");
    const label = String(await ev("document.querySelector('#saveBtn')?.textContent ?? ''")).trim();
    assert.match(label, /^Save/, `the control the sentence names exists: ${label}`);
  });
});
