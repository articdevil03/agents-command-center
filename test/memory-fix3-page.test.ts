import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, J } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, typeInto } from "./memory-page-helpers.ts";

// Fix round 2, G7: a save reply acts only on the draft the request came from (its token), never on a different draft that holds the same text.
const field = (ev: any, name: string) => ev(`document.querySelector('#s-memory [data-mm-field=${name}]')?.value ?? null`);
const wait = (ev: any, ms: number) => ev(`new Promise(r=>setTimeout(r,${ms}))`);
const formOpen = (ev: any) => ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))");

test("MM fix3 G7: saving note A, cancelling, then opening note B with the same title and the same typed text keeps B's draft when A's reply arrives", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n1", title: "T", body: "a-old" }, { id: "n2", title: "T", body: "b-old" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm-row="n1"] [data-mm="edit"]');
    await typeInto(ev, "body", "new");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    assert.deepEqual((await memSent(ev, "editMemoryNote")).at(-1), { type: "editMemoryNote", requestId: (await memSent(ev, "editMemoryNote")).at(-1).requestId, tabId: fixed.id, expectedRevision: 1, noteId: "n1", note: { title: "T", body: "new" } }, "note A was sent");
    await click(ev, '#s-memory [data-mm="cancel"]');
    assert.equal(await formOpen(ev), false, "A's editor was cancelled while its reply is still on the way");
    await click(ev, '#s-memory [data-mm-row="n2"] [data-mm="edit"]');
    await typeInto(ev, "body", "new");
    assert.deepEqual([await field(ev, "title"), await field(ev, "body")], ["T", "new"], "note B's draft holds exactly the text that was sent for A");
    await ev("window.__mem.hold=false;window.__mem.release();true");
    await wait(ev, 500);
    assert.equal(await formOpen(ev), true, "A's reply did not close B's editor");
    assert.equal(await field(ev, "body"), "new", "B's draft is still there");
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-dirty]'))"), true, "and it is still marked as unsaved");
    assert.equal(await ev(`window.__mem.tabs[${J(fixed.id)}].notes.find((n)=>n.id==='n2').body`), "b-old", "nothing was written for B");
  });
});

test("MM fix3 G7: a reply for a cancelled handover draft never erases a new draft that holds the same text", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n1", title: "N", body: "nb" }], handover: { state: "present", source: "own", path: "C:/work/RESUME.md", content: "old handover", hash: "a".repeat(64), revision: 1 } }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="hedit"]');
    await typeInto(ev, "hbody", "handover one");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    await click(ev, '#s-memory [data-mm="cancel"]');
    assert.equal(await formOpen(ev), false);
    // (The handover editor and Add cannot be opened while a save is waiting; Edit of a note can, and a draft with an empty title and the same text is the same state.)
    await click(ev, '#s-memory [data-mm-row="n1"] [data-mm="edit"]');
    await typeInto(ev, "title", ""); await typeInto(ev, "body", "handover one");
    await ev("window.__mem.hold=false;window.__mem.release();true");
    await wait(ev, 500);
    assert.equal(await formOpen(ev), true, "the old handover reply did not close the new editor");
    assert.equal(await field(ev, "body"), "handover one", "the new draft is still there");
  });
});

test("MM fix3 G7: control: the draft a Save came from still closes when nothing else changed", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n1", title: "T", body: "a-old" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm-row="n1"] [data-mm="edit"]');
    await typeInto(ev, "body", "new");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("!document.querySelector('#s-memory [data-mm-form]')", "FOUND the editor closed after its own reply");
    assert.equal(await ev(`window.__mem.tabs[${J(fixed.id)}].notes[0].body`), "new");
  });
});
