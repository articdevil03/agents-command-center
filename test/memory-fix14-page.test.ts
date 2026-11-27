import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { withPage, click, delay } from "./pack18-editor-harness.ts";
import { installMemory, openMemory, typeInto } from "./memory-page-helpers.ts";
import { setUp } from "./memory-draft-states.ts";
import { settle } from "./memory-draft-invariants.ts";

// Fix round 12. Y1: wherever the page says "Press Reload." after a read that never answered, a Reload button is on the page, enabled, and pressing it starts a new read.
const LATE = "Could not check the saved note yet. Press Reload.";
const HANDOVER = { state: "present", source: "own", path: "C:\work\RESUME.md", content: "Saved handover text", hash: "a".repeat(64), revision: 1 };
const RELOAD = '#s-memory [data-mm="reload"]';
const reads = (ev: any) => ev("window.__mem.served.filter((m)=>m.type==='getMemory').length");
const statusText = (ev: any) => ev("document.querySelector('#s-memory [data-mm-status]').textContent");

/** The read that follows a reconnect never answers; after the deadline the late sentence AND exactly one enabled Reload must be on the page, and Reload sends a new read. */
async function lateThenReload(page: any, where: string, reconnect = true, lateOwn = true) {
  const { ev, waitFor } = page;
  const before = (await reads(ev)) as number;
  if (reconnect) { await ev("window.__mem.holdReads=true;window.__socket.close();true"); await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${before}`, `FOUND ${where}: the automatic read is held`); }
  await delay(1500);
  assert.equal(await statusText(ev), LATE, `${where}: the page says Press Reload`);
  const keys = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(RELOAD)})].filter((b)=>!b.disabled).map((b)=>b.dataset.focusKey))`)) as string[];
  assert.equal(keys.length, 1, `${where}: exactly one enabled Reload is on the page (${keys.join(",")})`);
  assert.equal(keys.includes("mm-reload-late"), lateOwn, `${where}: the extra Reload exists only where no other Reload does (${keys.join(",")})`);
  assert.equal(await ev(`document.querySelector(${JSON.stringify(RELOAD)}).disabled`), false, `${where}: Reload is enabled`);
  const mid = (await reads(ev)) as number;
  await click(ev, RELOAD);
  await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${mid}`, `FOUND ${where}: Reload sent a new read`);
  await delay(1500);
  assert.equal(await statusText(ev), LATE, `${where}: the new read has the deadline too`);
  const again = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(RELOAD)})].filter((b)=>!b.disabled).map((b)=>b.dataset.focusKey))`)) as string[];
  assert.equal(again.length, 1, `${where}: exactly one enabled Reload is on the page again (${again.join(",")})`);
  // After Reload the "changed somewhere else" box is gone, so this is the pure form case: the form's own Reload, never a second one.
  assert.equal(again.includes("mm-reload-late"), lateOwn, `${where}: still exactly one kind of Reload (${again.join(",")})`);
  assert.equal(await ev(`document.querySelector('#s-memory [data-mm-stale]') === null`), true, `${where}: the stale box is gone after Reload`);
  await ev("window.__mem.holdReads=false;window.__mem.release();true"); await settle(ev);
}

test("MM fix14 Y1a: a linked edit whose note IS in the list and whose automatic re-read never answers has a Reload button", async () => {
  await withPage(async (page) => {
    await page.ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
    await setUp(page, "linked edit");
    await lateThenReload(page, "linked edit, note present");
  });
});

test("MM fix14 Y1b: a checking edit whose note is NOT in the list yet and whose read never answers has a Reload button", async () => {
  await withPage(async (page) => {
    const { ev, waitFor } = page;
    await ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
    await setUp(page, "sent, reply lost");
    await ev("window.__mem.refuse='Plain refusal.';window.__mem.holdReads=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("window.__mem.held.some(([m])=>m.type==='getMemory')", "FOUND the check is held");
    await lateThenReload(page, "checking edit, note missing", false, false);
  });
});

test("MM fix14 Y1c: a plain new-note draft whose automatic re-read never answers has a Reload button", async () => {
  await withPage(async (page) => {
    await page.ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
    await setUp(page, "new unsent");
    await lateThenReload(page, "new note draft");
  });
});

test("MM fix14 Y1d: a handover draft whose automatic re-read never answers has a Reload button", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: HANDOVER }]);
    await openMemory(ev, waitFor);
    await click(ev, '#s-memory [data-mm="hedit"]'); await typeInto(ev, "hbody", "x");
    await lateThenReload(page, "handover draft");
  });
});
