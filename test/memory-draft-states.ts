// The draft-to-note link of the Memory page as a table: 6 states x 7 events. Each cell is run on the real page in headless Chrome (the stand-in server of
// memory-page-helpers.ts) and checks what the OWNER can see or what the page sends: the heading, whether the draft counts as one more note, whether Save is
// open, and the next message Save sends (add or edit, its draft id kept / fresh / none). Owner text is never lost or duplicated: the server holds at most one
// note titled "Draft", and exactly the number the table says at the end, and its body is EXACTLY the text the owner had in the editor when the last Save was
// pressed (never a shorter or older text). Every cell also holds the three invariants of memory-draft-invariants.ts (a stored draft is reachable, Save only when
// the server could take it). 6 states x 10 events: the first 7 events are memory-fix10-states-*, the three NEW_EVENTS are memory-fix11-states-*.
import assert from "node:assert/strict";
import { click, deliver } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, typeInto } from "./memory-page-helpers.ts";
import { assertUnchanged, checkInvariants, esc, protectedFields, resume } from "./memory-draft-invariants.ts";

export const STATES = ["new unsent", "sent, reply lost", "linked edit", "note deleted elsewhere", "refused, known draft", "refused, unknown draft"] as const;
export const EVENTS = ["ack ok", "ack refusal", "reconnect", "reload", "deleted elsewhere", "typed more", "cancel"] as const;
// Esc closes the editor and the owner comes back through the visible control; another tab and back; the note is deleted elsewhere, then Esc, then the way back.
export const NEW_EVENTS = ["Esc, then resume", "switch tab and back", "deleted, Esc, resume"] as const;
export type State = (typeof STATES)[number];
// Fix round 10: the notes cannot be read for a while (Reload while unavailable, then readable and Check again); a Save is pending, the text is undone to the saved text and Esc is pressed
// (only a linked edit can be undone back to its saved text). THE RULE they check: unknown is never a conclusion, so the row is the plain "reload" row.
export const FIX12_EVENTS = ["unavailable, then readable", "save, undo, Esc"] as const;
export type Event = (typeof EVENTS)[number] | (typeof NEW_EVENTS)[number] | (typeof FIX12_EVENTS)[number];
// view: heading ("New"/"Edit") or "closed"; extra: counted as one more note; save: Save is open; next: what Save sends then; id: same / fresh / none / any
// (relative to the draft id of the last add the page sent); second: what a Save after the first one sends; end: notes titled "Draft" on the server at the end.
type Row = { view: "New" | "Edit" | "closed"; extra?: boolean; save?: boolean; next?: "add" | "edit"; id?: "same" | "fresh" | "none" | "any"; second?: { next: "add"; id: "fresh" }; end: number };
const closed = (end: number): Row => ({ view: "closed", end });
const at = (view: "New" | "Edit", extra: boolean, next: "add" | "edit", id: Row["id"], end = 1): Row => ({ view, extra, save: true, next, id, end });
const linked = (): Record<Event, Row> => ({ "ack ok": closed(1), "ack refusal": at("Edit", false, "edit", "none"), reconnect: at("Edit", false, "edit", "none"), reload: at("Edit", false, "edit", "none"),
  "deleted elsewhere": at("New", true, "add", "fresh"), "typed more": at("Edit", false, "edit", "none"), cancel: closed(1) });
const fresh = (id: Row["id"]): Record<Event, Row> => ({ "ack ok": closed(1), "ack refusal": at("New", true, "add", "same"), reconnect: at("New", true, "add", id), reload: at("New", true, "add", id),
  "deleted elsewhere": at("New", true, "add", id), "typed more": at("New", true, "add", id), cancel: closed(0) });
export const TABLE = {
  "new unsent": fresh("any"),
  "sent, reply lost": { "ack ok": closed(1), "ack refusal": at("Edit", false, "edit", "none"), reconnect: at("New", false, "add", "same"), reload: at("New", false, "add", "same"),
    "deleted elsewhere": { ...at("New", false, "add", "same"), second: { next: "add", id: "fresh" } }, "typed more": at("New", false, "add", "same"), cancel: closed(1) },
  "linked edit": linked(),
  // A note gone from the list makes the draft a plain NEW-note draft (no note id, text kept; a line says it was deleted elsewhere): Save adds a new note with a fresh draft id.
  "note deleted elsewhere": { "ack ok": closed(1), "ack refusal": at("New", true, "add", "same"), reconnect: at("New", true, "add", "fresh"), reload: at("New", true, "add", "fresh"),
    "deleted elsewhere": at("New", true, "add", "fresh"), "typed more": at("New", true, "add", "fresh"), cancel: closed(0) },
  "refused, known draft": linked(),
  "refused, unknown draft": fresh("same"),
} as Record<State, Record<Event, Row>>;
// Esc then resume and another tab and back change nothing the owner typed: the cell is the state itself (its "reconnect" row); deleting, Esc and resume end where "deleted elsewhere" does.
for (const state of STATES) Object.assign(TABLE[state], { "Esc, then resume": TABLE[state].reconnect, "switch tab and back": TABLE[state].reconnect, "deleted, Esc, resume": TABLE[state]["deleted elsewhere"], "unavailable, then readable": TABLE[state].reload });
Object.assign(TABLE["linked edit"], { "save, undo, Esc": closed(1) });
/** The fix-round-10 events that apply to a state ("save, undo, Esc" needs a draft whose saved text can be restored: only the linked edit). */
export const fix12Events = (state: State): Event[] => FIX12_EVENTS.filter((event) => TABLE[state][event] !== undefined);

const starts = (text: string) => `document.querySelector('#s-memory [data-mm-status]')?.textContent?.startsWith(${JSON.stringify(text)})===true`;
const reconnected = (waitFor: any, reads: number) => waitFor(`connState==='on'&&window.__mem.served.filter(m=>m.type==='getMemory').length>${reads}`, "FOUND the notes read again after reconnecting", 20_000);
const dropAfterApplying = (ev: any) => ev("(()=>{const m=window.__mem;for(const [msg] of m.held)m.reply(msg);m.held=[];m.hold=false;window.__socket.close();return true})()");
const adds = (ev: any) => memSent(ev, "addMemoryNote");
const bodyNow = (ev: any) => ev("document.querySelector('#s-memory [data-mm-field=body]')?.value ?? null");
const GONE_TAB = "window.__mem.tabs['gone-tab']={tabId:'gone-tab',tabName:'Old',projectName:'',removed:true,available:true,revision:1,enabled:true,notes:[],handover:{state:'retired'},pendingCopies:[],copies:null};true";
const pickTab = async (ev: any, waitFor: any, id: string) => { await ev(`(()=>{const s=document.querySelector('#s-memory .mm-select');s.value=${JSON.stringify(id)};s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`); await waitFor(`document.querySelector('#s-memory .mm-select').value===${JSON.stringify(id)}`, "FOUND the other tab chosen"); };
const serverDrafts = (ev: any, tabId: string) => ev(`window.__mem.tabs[${JSON.stringify(tabId)}].notes.filter((n)=>n.title==='Draft').map((n)=>[n.id,n.body])`);
const settle = async (ev: any) => { let last = -1, steady = 0; while (steady < 4) { const count = await ev("window.__mem.served.length+window.__mem.held.length*1000"); steady = count === last ? steady + 1 : 0; last = count; await new Promise((ok) => setTimeout(ok, 90)); } };
// The owner's text as the table's OWN script typed it (never read back from the page), and the text expected on the server after the last Save press of the cell.
let expected = "", atSave: string | null = null;
const typeBody = async (ev: any, text: string) => { await typeInto(ev, "body", text); expected = text; };
const saveOnce = async (ev: any): Promise<any> => {
  assert.equal(await bodyNow(ev), expected, "the editor holds exactly the text the table typed, when Save is pressed");
  atSave = expected;
  const before = (await ev("window.__mem.served.filter((m)=>/MemoryNote$/.test(m.type)).length")) as number;
  await click(ev, '#s-memory [data-mm="save"]'); await settle(ev);
  return (await ev(`window.__mem.served.filter((m)=>/MemoryNote$/.test(m.type)).slice(${before})`))[0];
};
const reloadNow = async (page: any, bump = true) => {
  const { ev, waitFor, fixed } = page;
  if (bump) await ev(`(()=>{const t=window.__mem.tabs[${JSON.stringify(fixed.id)}];t.revision+=1;return true})()`);
  await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: await ev(`window.__mem.tabs[${JSON.stringify(fixed.id)}].revision`) });
  await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", "FOUND the Reload button");
  await click(ev, '#s-memory [data-mm="reload"]'); await settle(ev);
};

/** Builds the state: 19 small notes n0..n18 on the tab and a draft titled "Draft". Returns nothing; the page is left in the state. */
export async function setUp(page: any, state: State): Promise<void> {
  const { ev, waitFor, fixed } = page;
  await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: Array.from({ length: 19 }, (_, i) => ({ id: `n${i}`, title: `Note ${i}`, body: "s" })) }]);
  await openMemory(ev, waitFor, "[data-mm-row]");
  await click(ev, '#s-memory [data-mm="add"]');
  await typeInto(ev, "title", "Draft"); await typeBody(ev, "one");
  if (state === "new unsent") return;
  if (state === "refused, unknown draft") { await ev("window.__mem.refuse='Plain refusal.';true"); await saveOnce(ev); await waitFor(starts("Not saved: Plain refusal."), "FOUND the plain refusal"); return; }
  if (state === "sent, reply lost" || state === "refused, known draft") {
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const reads = (await memSent(ev, "getMemory")).length;
    await dropAfterApplying(ev); await reconnected(waitFor, reads); await settle(ev);
    if (state === "sent, reply lost") return;
    await reloadNow(page); await typeBody(ev, "one two");
    await ev("window.__mem.refuse='Plain refusal.';true");
    await saveOnce(ev); await waitFor(starts("Not saved: Plain refusal."), "FOUND the refusal for the known draft"); await settle(ev);
    return;
  }
  // linked: saved while the owner kept typing, so the draft stays open and the server's answer names its note
  await ev("window.__mem.hold=true;true");
  await click(ev, '#s-memory [data-mm="save"]'); await typeBody(ev, "one two");
  await ev("window.__mem.hold=false;window.__mem.release();true"); await settle(ev);
  await waitFor(starts("Added “Draft”."), "FOUND the first part saved with the draft still open");
  if (state === "note deleted elsewhere") { await ev(`(()=>{const t=window.__mem.tabs[${JSON.stringify(fixed.id)}];t.notes=t.notes.filter((n)=>n.title!=='Draft');return true})()`); await reloadNow(page); }
}

const heading = (ev: any) => ev(`document.querySelector('#s-memory [data-mm-form] .wr-fhead b')?.textContent ?? null`);
const extraCount = (ev: any) => ev(`(()=>{const m=/^(\\d+) of 20 notes/.exec(document.querySelector('#s-memory [data-mm-limits]')?.textContent??'');return m?Number(m[1])-Number(/^(\\d+) of 20 notes/.exec(document.querySelector('#s-memory .mm-count')?.textContent??'')?.[1]):null})()`);

/** Runs one event on a state that was just built, then checks the whole row. Returns a one-line summary for the report. */
export async function runCell(page: any, state: State, event: Event): Promise<string> {
  const { ev, fixed } = page, row = TABLE[state][event], where = `${state} x ${event}`;
  const tab = JSON.stringify(fixed.id);
  atSave = null;
  const before = await serverDrafts(ev, fixed.id);
  const typed = async (what: string) => { const back = await resume(ev, page.waitFor); assert.equal(back.body, expected, `${where}: ${what}: the exact text is still there`); assert.equal(back.title, "Draft", `${where}: ${what}: the title is still there`); };
  assert.equal(await bodyNow(ev), expected, `${where}: the state starts with exactly the text the table typed`);
  // Fix round 11: an UNKNOWN input (unavailable read, reconnect, Esc, another tab) never changes the draft's note id, draft id or removed flag (invariant d).
  const unknown = event === "unavailable, then readable" || event === "reconnect" || event === "Esc, then resume" || event === "switch tab and back";
  const guarded = unknown ? await protectedFields(ev) : null;
  if (unknown) assert.notEqual(guarded, null, `${where}: the draft's protected fields are published`);
  await checkInvariants(ev, `${where} (start)`);
  if (event === "Esc, then resume" || event === "deleted, Esc, resume") {
    if (event === "deleted, Esc, resume") { await ev(`(()=>{const t=window.__mem.tabs[${tab}];t.notes=t.notes.filter((n)=>n.title!=='Draft');return true})()`); await reloadNow(page); }
    const text = expected;
    await esc(ev); await settle(ev);
    await checkInvariants(ev, `${where} (closed)`);
    const back = await resume(ev, page.waitFor);
    assert.equal(back.body, text, `${where}: after Esc the draft comes back with the exact text`); assert.equal(back.title, "Draft");
  } else if (event === "switch tab and back") {
    await ev(GONE_TAB); await deliver(ev, { type: "memoryChanged", tabId: "gone-tab", available: true, revision: 1 });
    await page.waitFor("Boolean(document.querySelector('#s-memory .mm-select option[value=\"gone-tab\"]'))", "FOUND the second tab in the picker");
    await pickTab(ev, page.waitFor, "gone-tab"); await settle(ev); await checkInvariants(ev, `${where} (other tab)`);
    await pickTab(ev, page.waitFor, fixed.id); await settle(ev);
    await typed("back from the other tab");
  }
  else if (event === "ack ok") { await saveOnce(ev); }
  else if (event === "ack refusal") { await ev("window.__mem.refuse='Plain refusal.';true"); await saveOnce(ev); }
  else if (event === "reconnect") { const reads = (await memSent(ev, "getMemory")).length; await ev("window.__socket.close();true"); await reconnected(page.waitFor, reads); }
  else if (event === "reload") await reloadNow(page);
  else if (event === "Esc, then resume" || event === "deleted, Esc, resume" || event === "switch tab and back") { /* done above */ }
  else if (event === "deleted elsewhere") { await ev(`(()=>{const t=window.__mem.tabs[${tab}];t.notes=t.notes.filter((n)=>n.title!=='Draft');return true})()`); await reloadNow(page); }
  else if (event === "typed more") await typeBody(ev, state === "sent, reply lost" || state === "new unsent" ? "one two" : "one two three");
  else if (event === "unavailable, then readable") {
    await ev(`(()=>{const t=window.__mem.tabs[${tab}];t.available=false;t.reason='The notes file cannot be read.';t.revision+=1;return true})()`);
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: false });
    await page.waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", "FOUND the Reload button"); await click(ev, '#s-memory [data-mm="reload"]');
    await page.waitFor("Boolean(document.querySelector('#s-memory [data-mm-hold]'))", "FOUND the unreadable view");
    await checkInvariants(ev, `${where} (unreadable)`); await assertUnchanged(ev, guarded, `${where} (unreadable)`);
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-lefttext]')?.value ?? null"), expected, `${where}: the unreadable view shows exactly the owner's text`);
    await ev(`(()=>{const t=window.__mem.tabs[${tab}];t.available=true;t.revision+=1;return true})()`);
    await click(ev, '#s-memory [data-mm="check"]');
  } else if (event === "save, undo, Esc") {
    await ev("window.__mem.hold=true;true");
    await typeBody(ev, "one three"); atSave = expected;
    await click(ev, '#s-memory [data-mm="save"]'); await page.waitFor("window.__mem.held.some(([m])=>m.type==='editMemoryNote')", "FOUND the Save held");
    await typeBody(ev, "one"); // back to the text the note held before: the draft now equals its original
    await esc(ev); await settle(ev); await checkInvariants(ev, `${where} (closed, Save pending)`);
    await ev("window.__mem.hold=false;window.__mem.release();true"); await settle(ev);
    const back = await resume(ev, page.waitFor); assert.equal(back.body, expected, `${where}: the owner's latest text is still there after the reply`);
    await esc(ev);
  }
  else await click(ev, '#s-memory [data-mm="cancel"]');
  await settle(ev);
  if (unknown) await assertUnchanged(ev, guarded, `${where} (after the unknown input)`);
  await checkInvariants(ev, `${where} (after the event)`);
  const shown = await heading(ev), view = shown === null ? "closed" : shown.startsWith("Edit") ? "Edit" : "New";
  assert.equal(view, row.view, `${where}: the form shows ${row.view}`);
  // Every event that is not a successful Save leaves the owner's text exactly as typed, whatever the page read, lost or could not read meanwhile.
  if (view !== "closed" && event !== "ack ok") assert.equal(await bodyNow(ev), expected, `${where}: after the event the editor still holds exactly the owner's text`);
  const origId = (await adds(ev)).at(-1)?.draftId as string | undefined;
  if (row.view !== "closed") {
    assert.equal(await extraCount(ev), row.extra ? 1 : 0, `${where}: counted as one more note = ${row.extra}`);
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=\"save\"]')?.disabled === false"), row.save, `${where}: Save open = ${row.save}`);
    const sent = await saveOnce(ev);
    assert.equal(sent?.type, row.next === "edit" ? "editMemoryNote" : "addMemoryNote", `${where}: Save sends ${row.next}: ${JSON.stringify(sent)}`);
    const id = sent.draftId as string | undefined;
    if (row.id === "none") assert.equal(id, undefined, `${where}: no draft id on an edit`);
    else assert.match(String(id), /^[A-Za-z0-9_-]{1,64}$/, `${where}: an add carries a draft id`);
    if (row.id === "same") assert.equal(id, origId, `${where}: the draft id is kept`);
    if (row.id === "fresh") assert.notEqual(id, origId, `${where}: the draft id is fresh (not ${origId})`);
    // "any" never means "whatever": after an unknown input the next add carries exactly the draft id the draft had before it.
    if (unknown && guarded?.draftId && row.next === "add") assert.equal(id, guarded.draftId, `${where}: the add carries the draft id the draft had before the unknown input`);
    if (row.second) {
      assert.equal(sent.type, "addMemoryNote"); await settle(ev);
      const again = await saveOnce(ev);
      assert.equal(again?.type, "addMemoryNote", `${where}: the second Save adds`); assert.notEqual(again.draftId, id, `${where}: a fresh draft id after the refusal`);
    }
  }
  await settle(ev);
  const mine = await serverDrafts(ev, fixed.id);
  assert.equal(mine.length, row.end, `${where}: the server holds ${row.end} note(s) titled Draft, never a copy: ${JSON.stringify(mine)}`);
  // The exact string: what the server holds is what was in the editor when the last Save was pressed; with no Save pressed it is what it held before. Never shorter, older or doubled.
  if (atSave !== null && mine.length === 1) assert.equal(mine[0][1], atSave, `${where}: the server holds exactly the text the table typed before the last Save`);
  if (atSave === null) assert.deepEqual(mine, before, `${where}: no Save pressed, so the server's notes are unchanged`);
  await checkInvariants(ev, `${where} (end)`);
  return `${where}: ${row.view}${row.save ? `, then ${row.next} (${row.id})` : ""}, ${row.end} saved`;
}
