import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withPage, click, delay } from "./pack18-editor-harness.ts";
import { installMemory, openMemory } from "./memory-page-helpers.ts";
import { setUp } from "./memory-draft-states.ts";
import { reloadFromStandIn, settle } from "./memory-draft-invariants.ts";

// Fix round 11. X1: EVERY read the page starts has the same deadline, so Reload and Check again can never stay disabled forever.
// X2: the missing-handover sentence matches the real conditions of the chat Save control.
const HANDOVER = { state: "present", source: "own", path: "C:\\work\\RESUME.md", content: "Saved handover text", hash: "a".repeat(64), revision: 1 };
const heading = (ev: any) => ev("document.querySelector('#s-memory [data-mm-form] .wr-fhead b')?.textContent ?? null");
const noteLine = (ev: any) => ev("document.querySelector('#s-memory [data-mm-form=\"note\"] .wr-fnote')?.textContent ?? null");
const reads = (ev: any) => ev("window.__mem.served.filter((m)=>m.type==='getMemory').length");
const disabled = (ev: any, selector: string) => ev(`document.querySelector(${JSON.stringify(selector)})?.disabled ?? null`);
const RELOAD = '#s-memory [data-mm="reload"]'; // the one Reload on the page (the stale box's here; the note form shows none while that box is up)

test("MM fix13 X1: Reload's own re-read that never answers also ends: Reload is enabled again after the deadline, again and again; a late answer is still applied", async () => {
  await withPage(async (page) => {
    const { ev, waitFor } = page;
    await ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
    await setUp(page, "sent, reply lost");
    await ev("window.__mem.refuse='Plain refusal.';window.__mem.holdReads=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("window.__mem.held.some(([m])=>m.type==='getMemory')", "FOUND read A held");
    await delay(1500); // past the deadline: read A is dropped from the page's view, still unanswered
    assert.equal(await disabled(ev, RELOAD), false, "Reload is open after read A's deadline");
    for (let round = 1; round <= 2; round += 1) {
      const before = (await reads(ev)) as number;
      await click(ev, RELOAD);
      await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${before}`, `FOUND read ${round + 1} held`);
      assert.equal(await disabled(ev, RELOAD), true, `Reload is held while read ${round + 1} is pending`);
      await delay(1500);
      assert.equal(await disabled(ev, RELOAD), false, `Reload is enabled again after read ${round + 1}'s deadline (never disabled forever)`);
      assert.equal(await ev("document.querySelector('#s-memory [data-mm-status]').textContent"), "Could not check the saved note yet. Press Reload.");
      assert.equal(await heading(ev), "Edit note", "nothing about the draft changed"); assert.doesNotMatch(String(await noteLine(ev)), /deleted/);
    }
    await ev("window.__mem.holdReads=false;window.__mem.release();true"); await settle(ev);
    assert.equal(await noteLine(ev), null, "the late answers are applied normally: the note is there");
    assert.equal(await heading(ev), "Edit note");
  });
});

test("MM fix13 X1b: the first read of a tab that never answers also ends: the page says so, Check again works, and a late answer is applied", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n0", title: "Note 0", body: "s" }] }]);
    await ev("window.__mem.holdReads=true;true");
    await openMemory(ev, waitFor, "[data-mm-loading]");
    await delay(1500);
    const hold = String(await ev("document.querySelector('#s-memory [data-mm-hold]')?.textContent ?? null"));
    assert.match(hold, /Could not read the notes yet\. Press Check again\./, "the page stops saying Reading and says what to do");
    assert.equal(await disabled(ev, '#s-memory [data-mm="check"]'), false, "Check again is enabled");
    const before = (await reads(ev)) as number;
    await click(ev, '#s-memory [data-mm="check"]');
    await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${before}`, "FOUND the second read held");
    await delay(1500);
    assert.equal(await disabled(ev, '#s-memory [data-mm="check"]'), false, "Check again is enabled again after the second read's deadline");
    await ev("window.__mem.holdReads=false;window.__mem.release();true"); await settle(ev);
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-notes]'))", "FOUND the notes after the late answer");
    assert.equal(await ev("document.querySelectorAll('#s-memory [data-mm-row]').length"), 1);
  });
});

test("MM fix13 X2: the missing-handover sentence says the Save above the chat works after the next message, and that is what the Save control really needs", async () => {
  const chat = readFileSync("public/app/07-chat.js", "utf8"), server = readFileSync("server/main/save-handover.ts", "utf8");
  assert.match(server, /revision === savedRevision[^\n]*refuse\("nothing-new"/, "Save is refused as nothing-new while the chat has no new message since the last Save");
  assert.match(chat, /button\.disabled = saving \|\| Boolean\(blocked\)/, "the Save button is disabled while Save is refused");
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: HANDOVER }]);
    await openMemory(ev, waitFor);
    await click(ev, '#s-memory [data-mm="hedit"]');
    await ev("(()=>{const el=document.querySelector('#s-memory [data-mm-field=hbody]');el.value='x';el.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
    await reloadFromStandIn(page, "t.handover={state:'none',suppressed:false,revision:t.revision}");
    const sentence = String(await ev("document.querySelector('#s-memory [data-mm-left] .wr-fnote').textContent"));
    assert.equal(sentence, "There is no saved handover now. Your text is still here: copy it. When Save above the chat is available, press it to make a new handover, then paste your text in.");
    assert.match(sentence, /When Save above the chat is available/);
  });
});
