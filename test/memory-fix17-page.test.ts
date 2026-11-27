import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click } from "./pack18-editor-harness.ts";
import { installMemory, openMemory, typeInto, text } from "./memory-page-helpers.ts";

// Fix round 15. A1: the empty-state sentence never names a control that is not there. A2: the pending-copies sentence names only the controls that are there.
const EMPTY = "Notes here are read by your Leader and crew before they work; add one with the button below, or ask the Leader in chat to remember something.";
const EMPTY_REMOVED = "No notes are kept for this removed tab. Notes kept for a removed tab can be read, deleted or exported here.";
const INTRO_REMOVED = "This tab was removed. Its kept notes can be read, deleted or exported here.";
const CHAT_LINE = "The Leader can also propose a change in chat. You see the whole change and press Allow or Deny. Nothing changes without your answer.";
const BOTH = "Retry tries again. Resolve stops tracking a copy and leaves its file as it is.";
const RESOLVE_ONLY = "Resolve stops tracking a copy and leaves its file as it is.";
const PENDING = [{ id: "p1", kind: "vault", action: "write", path: "C:\\vault\\x.md", expectHash: null, reason: "The vault folder is read only", at: "2026-11-26T08:00:00.000Z" }];
const EMPTY_SEL = "#s-memory [data-mm-empty]";
const ADD = '#s-memory [data-mm="add"]';
const pickRemoved = (ev: any) => ev("(()=>{const s=document.querySelector('#s-memory [data-mm=pick]');s.value='old-tab';s.dispatchEvent(new Event('change',{bubbles:true}));return true})()");

test("MM fix17 A1: no notes, type a new draft, press Esc: the empty-state text is true beside the Continue button", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }]);
    await openMemory(ev, waitFor, "[data-mm-empty]");
    assert.equal(await text(ev, EMPTY_SEL), EMPTY, "the empty sentence with the Add note button");
    assert.equal(await text(ev, ADD), "Add note", "the button reads Add note");
    await click(ev, ADD); await typeInto(ev, "title", "A new draft");
    await ev(`(()=>{document.querySelector('#s-memory [data-mm-field=title]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));return true})()`);
    await waitFor("!document.querySelector('#s-memory [data-mm-form]')&&document.querySelector('#s-memory [data-mm-draft]')!==null", "FOUND the form closed and the draft entry shown");
    assert.equal(await text(ev, ADD), "Continue the new note", "the button now reads Continue the new note");
    const line = await text(ev, EMPTY_SEL);
    assert.equal(line, EMPTY, "the sentence is the same and names no label the page does not show");
    assert.ok(!String(line).includes("Add note"), "it does not name the Add note label");
    assert.equal(await ev("document.querySelectorAll('#s-memory [data-mm=\"add\"]').length"), 1, "the control the sentence points to exists exactly once");
  });
});

test("MM fix17 A1b: a removed tab has no add button, so its empty sentence does not point to one", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }, { tabId: "old-tab", removed: true, notes: [] }]);
    await openMemory(ev, waitFor, "[data-mm-empty]");
    await pickRemoved(ev);
    await waitFor("document.querySelector('#s-memory [data-mm=pick]').value==='old-tab'&&document.querySelector('#s-memory [data-mm=add]')===null&&document.querySelector('#s-memory [data-mm-empty]')!==null", "FOUND the removed tab shown (no add button)");
    assert.equal(await text(ev, EMPTY_SEL), EMPTY_REMOVED);
    assert.equal(await ev("document.querySelectorAll('#s-memory [data-mm=\"add\"]').length"), 0, "no add button on a removed tab");
  });
});

test("MM af F18: a removed tab's whole section matches its read, delete and export access; a live tab keeps its chat guidance", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }, { tabId: "old-tab", removed: true, notes: [] }]);
    await openMemory(ev, waitFor, "[data-mm-empty]");
    const intro = () => text(ev, "#s-memory .mm-intro"), chat = () => ev("document.querySelector('#s-memory .mm-chat')?.textContent ?? null");
    assert.ok(String(await intro()).includes("ask the Leader in chat"), "a live tab keeps the add and chat guidance");
    assert.equal(await chat(), CHAT_LINE, "a live tab keeps the chat footer");
    await pickRemoved(ev);
    await waitFor("document.querySelector('#s-memory [data-mm=pick]').value==='old-tab'&&document.querySelector('#s-memory [data-mm-removed]')!==null", "FOUND the removed tab shown");
    assert.equal(await intro(), INTRO_REMOVED, "the intro names only read, delete and export");
    assert.equal(await chat(), null, "no chat footer on a removed tab");
    assert.equal(await text(ev, "#s-memory [data-mm-empty]"), EMPTY_REMOVED);
    assert.equal(await text(ev, "#s-memory [data-mm-removed]"), "This tab was removed. Its notes can only be read, deleted or exported.");
    const section = String(await ev("document.querySelector('#s-memory').textContent"));
    assert.ok(section.includes("Export this tab"), "the section is the removed tab's (the export control is there)");
    for (const word of [/\bchat\b/i, /\badd\b/i, /\bedit\b/i, /\bLeader\b/]) assert.doesNotMatch(section, word, `the removed tab's section never says ${word}`);
    assert.equal(await ev("document.querySelectorAll('#s-memory [data-mm=\"add\"],#s-memory [data-mm=\"edit\"]').length"), 0);
  });
});

test("MM fix17 A2: the pending-copies sentence names Retry only where a Retry button exists", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", pendingCopies: PENDING }, { tabId: "old-tab", removed: true, notes: [], pendingCopies: PENDING }]);
    await openMemory(ev, waitFor, "[data-mm-pending-box]");
    const sentence = () => text(ev, "#s-memory [data-mm-pending-box] small");
    const controls = () => ev("({retry:document.querySelectorAll('#s-memory [data-mm=\"retry-copies\"]').length,resolve:document.querySelectorAll('#s-memory [data-mm=\"resolve\"]').length})");
    assert.equal(await sentence(), BOTH, "a live tab shows both sentences");
    assert.deepEqual(await controls(), { retry: 1, resolve: 1 }, "a live tab has Retry and Resolve");
    await pickRemoved(ev);
    await waitFor("document.querySelector('#s-memory [data-mm=pick]').value==='old-tab'&&document.querySelector('#s-memory [data-mm=\"retry-copies\"]')===null&&document.querySelector('#s-memory [data-mm-pending-box]')!==null", "FOUND the removed tab shown (no Retry button)");
    assert.equal(await sentence(), RESOLVE_ONLY, "a removed tab's sentence describes only Resolve");
    assert.ok(!String(await sentence()).includes("Retry"), "it does not mention Retry");
    assert.deepEqual(await controls(), { retry: 0, resolve: 1 }, "a removed tab has Resolve and no Retry");
  });
});

test("MM fix17 A3: the unanswered first read says Check again and the unreadable view has exactly one enabled Check again", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }]);
    await ev("window.__mem.holdReads=true;true");
    await openMemory(ev, waitFor, "[data-mm-hold]");
    assert.ok(String(await text(ev, "#s-memory [data-mm-hold]")).includes("Could not read the notes yet. Press Check again."), "the late-read line is shown");
    assert.equal(await ev("[...document.querySelectorAll('#s-memory [data-mm=\"check\"]')].filter((b)=>!b.disabled).length"), 1, "exactly one enabled Check again");
    assert.equal(await text(ev, '#s-memory [data-mm="check"]'), "Check again");
  });
});

test("MM fix18 A4: the no-handover sentence does not name the Save button (after a failed save it reads Retry save)", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }]);
    await openMemory(ev, waitFor, "[data-mm-hnone]");
    assert.equal(await text(ev, "#s-memory [data-mm-hnone]"), "No handover yet. You can save one from the chat.");
  });
});
