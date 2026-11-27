import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, status, typeInto } from "./memory-page-helpers.ts";

// Fix round 4, H10: the page never claims a save went through after a dropped link. A new note keeps one draft id, so pressing Save again cannot add it twice;
// an edit that already equals the stored note is a no-op; a handover edit is not idempotent and shows the honest stale refusal.
// H5 (page side): a stopped proposal shows the server's own reason, not a guess.
const formOpen = (ev: any) => ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))");
const serverNotes = (ev: any, tabId: string) => ev(`window.__mem.tabs[${JSON.stringify(tabId)}].notes.map((n)=>[n.title,n.body])`);
// The stand-in server applies what was held (it saved it) and the link drops before the answer goes out.
const appliedThenDropped = (ev: any) => ev("(()=>{const m=window.__mem;for(const [msg] of m.held)m.reply(msg);m.held=[];m.hold=false;window.__socket.close();return true})()");
const discardedThenDropped = (ev: any) => ev("(()=>{const m=window.__mem;m.held=[];m.hold=false;window.__socket.close();return true})()");
const reconnected = async (ev: any, waitFor: any, reads: number) => waitFor(`connState==='on'&&window.__mem.served.filter(m=>m.type==='getMemory').length>${reads}`, "FOUND the notes read again after reconnecting", 20_000);

const DROPPED = "The connection dropped. Press Save again. A note that was already saved will not be added twice.";
const HANDOVER_DROPPED = "The connection dropped. Reload to see what was saved, then Save again if needed.";
const starts = (text: string) => `document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith(${JSON.stringify(text)})===true`;
const startNote = async (ev: any, waitFor: any, fixed: any, title: string, body: string, tab: Record<string, unknown> = {}) => {
  await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", ...tab }]);
  await openMemory(ev, waitFor, "[data-mm-empty],[data-mm-row]");
  await click(ev, '#s-memory [data-mm="add"]');
  await typeInto(ev, "title", title); await typeInto(ev, "body", body);
};
const adds = (ev: any) => memSent(ev, "addMemoryNote");

test("MM fix6 H10c: a new note the server saved before the link dropped is NOT claimed as saved: the page says to press Save again, and pressing it adds nothing twice (ONE note, Already saved)", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await startNote(ev, waitFor, fixed, "Once only", "saved before the link dropped");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const reads = (await memSent(ev, "getMemory")).length;
    await appliedThenDropped(ev);
    await reconnected(ev, waitFor, reads);
    await waitFor(starts(DROPPED), "FOUND the page asks for a second Save");
    assert.equal(await formOpen(ev), true, "the draft is kept: the page never claims it was saved");
    assert.equal(/was saved|^Added/.test(await status(ev)), false, "no success is shown");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Already saved"), "FOUND answered as already saved");
    assert.equal(await formOpen(ev), false, "the draft closes only after the server's answer");
    assert.deepEqual(await serverNotes(ev, fixed.id), [["Once only", "saved before the link dropped"]], "exactly one note");
    const sent = await adds(ev);
    assert.equal(sent.length, 2); assert.equal(sent[0].draftId, sent[1].draftId, "the same draft id went with both sends");
    assert.match(sent[0].draftId, /^[A-Za-z0-9_-]{1,64}$/);
  });
});
test("MM fix6 H10c: Save pressed straight after reconnecting, before the notes are read again, is allowed and still adds ONE note (same draft id)", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await startNote(ev, waitFor, fixed, "Twice?", "no");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const reads = (await memSent(ev, "getMemory")).length;
    await appliedThenDropped(ev);
    await ev("window.__mem.hold=true;true"); // the re-read after reconnecting waits too
    await waitFor(`connState==='on'&&window.__mem.served.filter(m=>m.type==='getMemory').length>${reads}`, "FOUND the re-read is on its way", 20_000);
    await click(ev, '#s-memory [data-mm="save"]');
    assert.equal((await adds(ev)).length, 2, "Save while the outcome is unknown re-sends the draft");
    await ev("window.__mem.hold=false;window.__mem.release();true");
    await waitFor(starts("Already saved"), "FOUND already saved");
    assert.deepEqual(await serverNotes(ev, fixed.id), [["Twice?", "no"]]);
  });
});
test("MM fix6 H10c: the review's sequence: the first add is still queued on the server while the link drops and Save is pressed again: when the first lands, the second adds nothing: ONE note", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await startNote(ev, waitFor, fixed, "Queued", "behind a locked handover");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    await ev("(()=>{const m=window.__mem;window.__first=m.held[0][0];m.held=[];m.hold=false;window.__socket.close();return true})()"); // not applied yet: it is waiting in the server's queue
    const reads = (await memSent(ev, "getMemory")).length;
    await reconnected(ev, waitFor, reads);
    assert.deepEqual(await serverNotes(ev, fixed.id), [], "the re-read after reconnecting does not hold the note yet");
    await waitFor(starts(DROPPED), "FOUND the page asks for a second Save, not a claim");
    await ev("window.__mem.reply(window.__first);true"); // the first request now succeeds on the server
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Already saved"), "FOUND the second Save adds nothing");
    assert.deepEqual(await serverNotes(ev, fixed.id), [["Queued", "behind a locked handover"]], "exactly one note");
  });
});
test("MM fix6 H10c: control: when the server never got the note, the page still asks for Save, keeps the draft, and one Save adds it once", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await startNote(ev, waitFor, fixed, "Lost", "never arrived");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const reads = (await memSent(ev, "getMemory")).length;
    await discardedThenDropped(ev);
    await reconnected(ev, waitFor, reads);
    await waitFor(starts(DROPPED), "FOUND the page asks for Save");
    assert.equal(await formOpen(ev), true, "the draft is kept");
    assert.deepEqual(await serverNotes(ev, fixed.id), [], "nothing was saved");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Added"), "FOUND added");
    assert.deepEqual(await serverNotes(ev, fixed.id), [["Lost", "never arrived"]], "one note");
  });
});
test("MM fix6 H10c: an edit the server applied before the link dropped is not claimed as saved; pressing Save again (stale revision, same text) succeeds as a no-op; a handover edit gets the honest stale refusal, never a green saved", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n1", title: "T", body: "old" }],
      handover: { state: "present", source: "own", path: "C:/work/RESUME.md", content: "old handover", hash: "a".repeat(64), revision: 1 } }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm-row="n1"] [data-mm="edit"]');
    await typeInto(ev, "body", "new");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    let reads = (await memSent(ev, "getMemory")).length;
    await appliedThenDropped(ev);
    await reconnected(ev, waitFor, reads);
    await waitFor(starts(DROPPED), "FOUND the page asks for Save again");
    assert.equal(await formOpen(ev), true, "the edit draft is kept");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Saved"), "FOUND the stale-revision edit with the same text succeeded");
    assert.deepEqual(await serverNotes(ev, fixed.id), [["T", "new"]]);
    assert.equal(await formOpen(ev), false);
    // The handover editor: applied, link dropped, then Save again.
    await click(ev, '#s-memory [data-mm="hedit"]');
    await typeInto(ev, "hbody", "new handover");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    reads = (await memSent(ev, "getMemory")).length;
    await appliedThenDropped(ev);
    await reconnected(ev, waitFor, reads);
    await waitFor(starts(HANDOVER_DROPPED), "FOUND the handover message");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Not saved: these notes changed somewhere else"), "FOUND the honest stale refusal");
    assert.equal(await formOpen(ev), true, "the handover draft is kept");
    assert.equal(await ev(`window.__mem.tabs[${JSON.stringify(fixed.id)}].handover.content`), "new handover", "the STORED handover is what was typed on the first Save, not the old text");
    assert.equal((await memSent(ev, "editMemoryHandover")).length, 2);
  });
});
test("MM fix6 H10c: a shared handover saved with an unchanged body and a dropped link shows no success", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: { state: "present", source: "shared", path: "C:/shared/RESUME.md", content: "shared text", hash: "c".repeat(64), revision: 1 } }]);
    await openMemory(ev, waitFor, "[data-mm=hedit]");
    await click(ev, '#s-memory [data-mm="hedit"]');
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    assert.equal((await memSent(ev, "editMemoryHandover")).length, 1, "the unchanged body was sent");
    const reads = (await memSent(ev, "getMemory")).length;
    await discardedThenDropped(ev); // the request never arrived
    await reconnected(ev, waitFor, reads);
    await waitFor(starts(HANDOVER_DROPPED), "FOUND the handover message, not a success");
    assert.equal(await formOpen(ev), true, "the draft is kept");
  });
});
test("MM fix6 H10a: each new-note draft has its own draft id, and an add carries exactly the agreed keys", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await startNote(ev, waitFor, fixed, "First", "one");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Added"), "FOUND added");
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "Second"); await typeInto(ev, "body", "two");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(`window.__mem.served.filter(m=>m.type==='addMemoryNote').length===2`, "FOUND the second add");
    const sent = await adds(ev);
    assert.notEqual(sent[0].draftId, sent[1].draftId, "two drafts, two ids");
    assert.equal(sent.every((m: any) => Object.keys(m).sort().join() === "draftId,expectedRevision,note,requestId,tabId,type"), true, "the add carries exactly the agreed keys");
  });
});
test("MM fix4 H5: a stopped proposal shows the server's own reason for each cause (Leader, tab, vault), and a plain fallback only when none is sent", async () => {
  await withPage(async ({ ev }) => {
    const say = (reason: string | null) => ev(`window.CC_MEMORY.outcomeText({ result: "stopped", reason: ${JSON.stringify(reason)} })`);
    assert.equal(await say("The Leader was stopped or replaced."), "Memory change stopped. The Leader was stopped or replaced. Nothing changed.");
    assert.equal(await say("The tab was changed or removed."), "Memory change stopped. The tab was changed or removed. Nothing changed.");
    assert.equal(await say("The notes vault was changed or disconnected."), "Memory change stopped. The notes vault was changed or disconnected. Nothing changed.");
    const none = await say(null);
    assert.equal(/went away/.test(none), false, "never the old guess");
    assert.equal(none, "Memory change stopped. It was not written. Nothing changed.");
  });
});
test("MM fix6 H10c: a note identical to one already there is not merged with it: after a dropped link Save adds a second, separate note", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    await startNote(ev, waitFor, fixed, "Same", "same text", { notes: [{ id: "n1", title: "Same", body: "same text" }] });
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const reads = (await memSent(ev, "getMemory")).length;
    await discardedThenDropped(ev); // the server never got this one
    await reconnected(ev, waitFor, reads);
    await waitFor(starts(DROPPED), "FOUND the page asks for Save");
    assert.equal(await formOpen(ev), true, "the draft is kept");
    assert.equal((await serverNotes(ev, fixed.id)).length, 1, "still only the original note");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(starts("Added"), "FOUND added");
    assert.equal((await serverNotes(ev, fixed.id)).length, 2, "the new note is its own note");
  });
});
