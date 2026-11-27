// Shared pieces of the Memory page's draft tables: the three INVARIANTS every cell must hold, and small page drivers.
//   (a) no stored draft is invisible: when the tab's picker says "unsaved", the page also offers a visible control that reaches the draft (an open form,
//       an Unsaved draft entry with Resume, a "Continue editing" button, or the retained handover text with Discard);
//   (b) owner text is never lost or duplicated: the exact string (checked by the table against what is typed and what the server stored);
//   (c) Save is enabled only when the server could accept the text: no problem line, a title and a body that are not blank (a handover editor: a body).
import assert from "node:assert/strict";
import { click, deliver, J } from "./pack18-editor-harness.ts";

export const esc = (ev: any) => ev(`(()=>{document.querySelector('#s-memory [data-mm-form] [data-mm-field]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));return true})()`);
export const settle = async (ev: any) => { let last = -1, steady = 0; while (steady < 4) { const count = await ev("window.__mem.served.length+window.__mem.held.length*1000"); steady = count === last ? steady + 1 : 0; last = count; await new Promise((ok) => setTimeout(ok, 90)); } };

/** Another window changes the tab (`change` runs with `t` = the stand-in tab), the page is told, and the owner presses Reload. */
export async function reloadFromStandIn(page: any, change: string): Promise<void> {
  const { ev, waitFor, fixed } = page, tab = J(fixed.id);
  await ev(`(()=>{const t=window.__mem.tabs[${tab}];${change};t.revision+=1;return true})()`);
  await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: await ev(`window.__mem.tabs[${tab}].revision`) });
  await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", "FOUND the Reload button");
  await click(ev, '#s-memory [data-mm="reload"]');
  await settle(ev);
  await waitFor("!document.querySelector('#s-memory [data-mm-stale]')&&!document.querySelector('#s-memory [data-mm-loading]')", "FOUND the page reloaded");
}

/** The shown draft's protected fields (note id, draft id, removed, kind), as the page itself publishes them (data-mm-draft-state), or null with no draft. Never the text (the table checks that on its own). */
export const protectedFields = async (ev: any): Promise<{ kind: string; noteId: string | null; draftId: string | null; removed: boolean } | null> => {
  const raw = await ev("document.querySelector('#s-memory')?.dataset.mmDraftState ?? ''") as string;
  return raw ? JSON.parse(raw) : null;
};
/** (d) THE RULE: an UNKNOWN input (unavailable read, unanswered read, lost reply, reconnect, deadline) never changes a protected field. A confirmed server answer may. */
export async function assertUnchanged(ev: any, before: Awaited<ReturnType<typeof protectedFields>>, where: string): Promise<void> {
  assert.notEqual(before, null, `${where}: (d) there is a draft to compare`);
  assert.deepEqual(await protectedFields(ev), before, `${where}: (d) note id, draft id and removed flag are exactly as before the unknown input`);
}

type Seen = { stored: boolean; reach: boolean; save: boolean | null; ferr: string; title: string | null; body: string | null };
const seen = (ev: any): Promise<Seen> => ev(`(()=>{
  const q=(s)=>document.querySelector('#s-memory '+s), all=(s)=>[...document.querySelectorAll('#s-memory '+s)];
  const stored=/unsaved/.test(q('.mm-select')?.selectedOptions[0]?.textContent??'');
  const reach=Boolean(q('[data-mm-form]')||q('[data-mm-draft] [data-mm="resume"]')||q('[data-mm-left] [data-mm="cancel"]')||all('button[data-mm="edit"],button[data-mm="hedit"]').some((b)=>/^Continue/.test(b.textContent)));
  const save=q('[data-mm="save"]');
  return { stored, reach, save: save ? !save.disabled : null, ferr: q('[data-mm-ferr]')?.textContent??'', title: q('[data-mm-field=title]')?.value??null, body: q('[data-mm-field=body]')?.value??q('[data-mm-field=hbody]')?.value??null };
})()`);

export async function checkInvariants(ev: any, where: string): Promise<Seen> {
  const s = await seen(ev);
  if (s.stored) assert.equal(s.reach, true, `${where}: (a) a stored draft is reachable through a visible control`);
  if (s.save === true) {
    assert.equal(s.ferr, "", `${where}: (c) Save is open while the form says: ${s.ferr}`);
    assert.ok(s.body !== null && s.body.trim() !== "", `${where}: (c) Save is open with a blank text`);
    if (s.title !== null) assert.ok(s.title.trim() !== "", `${where}: (c) Save is open with a blank title`);
  }
  return s;
}

/** The owner's way back into a closed draft: Resume on the Unsaved draft entry, or Continue editing on the note's row or the handover. Returns what the open form then holds. */
export async function resume(ev: any, waitFor: any): Promise<{ title: string | null; body: string | null }> {
  if ((await ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))")) === false) {
    const key = await ev(`(()=>{const b=document.querySelector('#s-memory [data-mm-draft] [data-mm="resume"]')??[...document.querySelectorAll('#s-memory button[data-mm="edit"],#s-memory button[data-mm="hedit"]')].find((x)=>/^Continue/.test(x.textContent));if(!b)return null;b.click();return true})()`);
    assert.equal(key, true, "a control reaches the closed draft");
  }
  await waitFor("Boolean(document.querySelector('#s-memory [data-mm-form]'))", "FOUND the draft open");
  const s = await seen(ev);
  return { title: s.title, body: s.body };
}
