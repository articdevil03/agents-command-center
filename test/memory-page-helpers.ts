// Settings > Memory page tests: a stand-in for the server's ten memory messages (server/main/memory-messages.ts), installed inside a
// fake-socket page from pack18-editor-harness.ts. It answers with the same reply shapes (memoryList, memory, error with the request id)
// and refuses a stale revision with the server's own words. Replies can be HELD, so a test can look at the page before any answer, send an
// unrelated reply first, or answer out of order. The real server's acceptance of what the page sends is proven by the real-socket test.
import assert from "node:assert/strict";
import { J, type Page } from "./pack18-editor-harness.ts";

export const MALICIOUS = 'Line one\n<img src=x onerror="window.__pwned=1">\n<script>window.__pwned=2</script>\n\n- item **bold**';
export const STALE_TEXT = "These notes changed since you opened them. Reload and try again.";
export type FakeTab = { tabId: string; tabName?: string; projectName?: string; removed?: boolean; available?: boolean; reason?: string; revision?: number; enabled?: boolean;
  notes?: Array<{ id: string; title: string; body: string; createdAt?: string; updatedAt?: string }>; handover?: Record<string, unknown>; pendingCopies?: unknown[]; copies?: unknown };

const SERVER = String.raw`(() => {
  const mem = window.__mem = { tabs: {}, hold: false, held: [], served: [], seq: 0, drafts: {} };
  const now = () => new Date(Date.UTC(2026, 10, 26, 9, 30)).toISOString();
  const detail = (tab) => tab.available === false ? { tabId: tab.tabId, tabName: tab.tabName, removed: !!tab.removed, available: false, reason: tab.reason }
    : { tabId: tab.tabId, tabName: tab.tabName, removed: !!tab.removed, available: true, revision: tab.revision, enabled: tab.enabled, notes: structuredClone(tab.notes),
      handover: structuredClone(tab.removed ? { state: "retired" } : tab.handover), pendingCopies: structuredClone(tab.pendingCopies), copies: structuredClone(tab.copies) };
  function answer(m) {
    const tab = mem.tabs[m.tabId];
    if (m.type === "listMemory") return { type: "memoryList", requestId: m.requestId, tabs: Object.values(mem.tabs).map((t) => t.available === false ? { tabId: t.tabId, tabName: t.tabName, projectName: t.projectName, removed: !!t.removed, available: false, reason: t.reason }
      : { tabId: t.tabId, tabName: t.removed ? "(removed tab)" : t.tabName, projectName: t.removed ? "" : t.projectName, removed: !!t.removed, available: true, revision: t.revision, enabled: t.enabled, noteCount: t.notes.length, pendingCount: t.pendingCopies.length, hasReceipt: false, handoverSuppressed: false }) };
    if (!tab) return { type: "error", action: m.type, requestId: m.requestId, message: "Unknown tab" };
    if (m.type === "getMemory") return { type: "memory", requestId: m.requestId, ...detail(tab) };
    if (tab.available === false) return { type: "error", action: m.type, requestId: m.requestId, tabId: m.tabId, message: tab.reason };
    // The real server's two idempotent answers (server/main/memory-messages.ts): a repeated add of a known draft id, and an edit that already equals the stored note.
    if (m.type === "addMemoryNote" && m.draftId !== undefined && mem.drafts[m.tabId + "|" + m.draftId]) {
      const known = mem.drafts[m.tabId + "|" + m.draftId];
      // A test may force a plain refusal for a draft the server did save: it still names the note (the real server's rule).
      if (mem.refuse) { const message = mem.refuse; mem.refuse = null; return { type: "error", action: m.type, requestId: m.requestId, tabId: m.tabId, message, noteId: known }; }
      if (!tab.notes.some((n) => n.id === known)) return { type: "error", action: m.type, requestId: m.requestId, tabId: m.tabId, message: "That note was already added and then removed." };
      const stored = tab.notes.find((n) => n.id === known);
      if (stored.title === m.note.title && stored.body === m.note.body) return { type: "memory", requestId: m.requestId, ok: true, ...detail(tab), already: true, noteId: known };
      // Same draft, other text: the SAME note is edited (the server's rule), never a second note and never dropped. A refusal here (the combined size) still names the note.
      const total = tab.notes.reduce((sum, n) => sum + new TextEncoder().encode(n === stored ? m.note.body : n.body).length, 0);
      if (total > 65536) return { type: "error", action: m.type, requestId: m.requestId, tabId: m.tabId, message: "All notes together can hold at most 65,536 bytes.", noteId: known };
      Object.assign(stored, m.note, { updatedAt: now() }); tab.revision += 1;
      return { type: "memory", requestId: m.requestId, ok: true, ...detail(tab), updated: true, noteId: known };
    }
    if (m.type === "editMemoryNote" && m.expectedRevision !== tab.revision) {
      const same = tab.notes.find((n) => n.id === m.noteId);
      if (same && same.title === m.note.title && same.body === m.note.body) return { type: "memory", requestId: m.requestId, ok: true, ...detail(tab) };
    }
    if (m.expectedRevision !== tab.revision) return { type: "error", action: m.type, requestId: m.requestId, tabId: m.tabId, message: ${J(STALE_TEXT)} };
    if (mem.refuse) { const message = mem.refuse; mem.refuse = null; return { type: "error", action: m.type, requestId: m.requestId, tabId: m.tabId, message }; }
    const extra = {};
    // A test may set the exact answer a handover edit or delete gets (the server's changeResult and its outcome word); nothing on the stand-in tab changes then.
    if (mem.handoverReply && /MemoryHandover$/.test(m.type)) { const forced = mem.handoverReply; return { type: "memory", requestId: m.requestId, ok: forced.changeResult.ok, ...detail(tab), revision: tab.revision, changeResult: forced.changeResult, outcome: forced.outcome }; }
    if (m.type === "addMemoryNote") { const id = "note-" + (++mem.seq); tab.notes.push({ id, ...m.note, createdAt: now(), updatedAt: now() }); if (m.draftId !== undefined) mem.drafts[m.tabId + "|" + m.draftId] = id; }
    if (m.type === "editMemoryNote") Object.assign(tab.notes.find((n) => n.id === m.noteId), m.note, { updatedAt: now() });
    if (m.type === "deleteMemoryNote") tab.notes = tab.notes.filter((n) => n.id !== m.noteId);
    if (m.type === "setMemoryEnabled") tab.enabled = m.enabled;
    if (m.type === "resolveMemoryCopy") tab.pendingCopies = tab.pendingCopies.filter((p) => p.id !== m.pendingId);
    if (m.type === "resolveMemoryCopy") extra.outcome = "applied";
    if (m.type === "retryMemoryCopies") { extra.retry = { results: tab.pendingCopies.map((p) => ({ id: p.id, kind: p.kind, action: p.action, status: "done", reason: null })) }; extra.ok = true; extra.outcome = "applied"; tab.pendingCopies = []; }
    if (m.type === "editMemoryHandover") { tab.handover = { ...tab.handover, source: "own", content: m.content, hash: "b".repeat(64) }; extra.ok = true; extra.outcome = "applied"; extra.changeResult = { ok: true, project: { status: "saved", path: "x", reason: null }, vault: { status: "skipped", path: null, reason: "No vault copy of this handover is on record" }, recorded: { ok: true, reason: null } }; }
    if (m.type === "deleteMemoryHandover") { tab.handover = { state: "none", suppressed: true, revision: tab.revision + 1 }; extra.ok = true; extra.outcome = "applied"; extra.changeResult = { ok: true, project: { status: "deleted", path: "x", reason: null }, vault: { status: "skipped", path: null, reason: "No vault copy of this handover is on record" }, recorded: { ok: true, reason: null } }; }
    if (m.type === "addMemoryNote") extra.noteId = tab.notes[tab.notes.length - 1].id;
    tab.revision += 1;
    if (tab.handover && tab.handover.revision !== undefined) tab.handover.revision = tab.revision;
    return { type: "memory", requestId: m.requestId, ok: true, ...detail(tab), revision: tab.revision, ...extra };
  }
  mem.reply = (m) => answer(m);
  mem.release = (count = Infinity) => { const out = mem.held.splice(0, count); for (const [m, socket] of out) socket.deliver(answer(m)); return out.length; };
  const proto = window.__socket.constructor.prototype, base = proto.send;
  proto.send = function (raw) {
    base.call(this, raw);
    const m = JSON.parse(raw);
    if (!/Memory/.test(String(m.type))) return;
    mem.served.push(m);
    if (mem.hold || (mem.holdReads && m.type === "getMemory")) { mem.held.push([m, this]); return; }
    setTimeout(() => this.deliver(answer(m)), 0);
  };
  return true;
})()`;

const fill = (tab: FakeTab) => ({ tabName: tab.tabId, projectName: "Example project", removed: false, available: true, revision: 1, enabled: true, notes: [],
  handover: { state: "none", suppressed: false, revision: tab.revision ?? 1 }, pendingCopies: [], copies: null, ...tab,
  ...(tab.notes ? { notes: tab.notes.map((note) => ({ createdAt: "2026-11-25T08:00:00.000Z", updatedAt: "2026-11-25T08:00:00.000Z", ...note })) } : {}) });
/** Install the stand-in server and its tabs. Call before Settings opens. */
export async function installMemory(ev: Page["ev"], tabs: FakeTab[]): Promise<void> {
  assert.equal(await ev(SERVER), true, "the memory stand-in was installed on the page's socket");
  await ev(`(()=>{for(const t of ${J(tabs.map(fill))})window.__mem.tabs[t.tabId]=t;return true})()`);
}
export const memSent = (ev: Page["ev"], type: string): Promise<any[]> => ev(`window.__mem.served.filter((m)=>m.type===${J(type)})`);
export const text = (ev: Page["ev"], selector: string): Promise<string | null> => ev(`document.querySelector(${J(selector)})?.textContent ?? null`);
export const status = (ev: Page["ev"]): Promise<string> => ev(`document.querySelector('#s-memory [data-mm-status]')?.textContent ?? ''`);
/** Opens Settings at Memory and waits until the selected tab's notes are drawn (or the given state shows). */
export async function openMemory(ev: Page["ev"], waitFor: Page["waitFor"], ready = "[data-mm-notes],[data-mm-hold]"): Promise<void> {
  await ev("openSettings(undefined,'memory');true");
  await waitFor(`Boolean(document.querySelector('#s-memory'))&&Boolean(document.querySelector(${J(`#s-memory :is(${ready})`)}))`, `FOUND Memory section showing ${ready}`);
}
/** Types into a Memory field the way a person does: focus, value, input event. */
export async function typeInto(ev: Page["ev"], field: string, value: string): Promise<void> {
  const found = await ev(`(()=>{const el=document.querySelector('#s-memory [data-mm-field=${field}]');if(!el)return false;el.focus();el.value=${J(value)};el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  assert.equal(found, true, `FOUND Memory field ${field}`);
}
export const focusKey = (ev: Page["ev"]): Promise<string | null> => ev("document.activeElement?.dataset?.focusKey ?? null");
