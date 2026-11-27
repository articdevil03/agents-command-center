import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withPage, click, deliver, J, press } from "./pack18-editor-harness.ts";
import { installMemory, memSent, openMemory, typeInto, status, text, focusKey, MALICIOUS, STALE_TEXT } from "./memory-page-helpers.ts";

const SWITCH_LINE = "When off, the AI is given nothing from Memory; chat history, Save and the AI's own access to your files stay as they are, and a reply already running keeps what it started with.";
const noteRows = "document.querySelectorAll('#s-memory [data-mm-row]').length";

test("Memory page: loading, empty state, honest switch, add with request ids, text-only notes, keyboard", async () => {
  await withPage(async ({ ev, waitFor, page, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development" }]);
    await ev("window.__mem.hold=true;true");
    await ev("openSettings(undefined,'memory');true");
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-loading]'))", "FOUND loading state before any answer");
    assert.equal(await ev("document.querySelector('#setNav [data-settings-section=memory]')?.textContent"), "Memory", "FOUND Memory in the Settings nav");
    assert.equal(await ev("document.querySelector('#s-workrules')?.nextElementSibling?.id"), "s-memory", "Memory sits right after Work rules");
    await ev("window.__mem.hold=false;window.__mem.release();true");
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-empty]'))", "FOUND empty state");
    // Empty state: one sentence, no example notes, nothing written.
    assert.equal(await text(ev, "#s-memory [data-mm-empty]"), "Notes here are read by your Leader and crew before they work; add one with the button below, or ask the Leader in chat to remember something.");
    assert.equal(await ev(noteRows), 0, "a new tab shows no example notes");
    const writes = await ev("window.__mem.served.filter(m=>!['listMemory','getMemory'].includes(m.type)).length");
    assert.equal(writes, 0, "opening Memory sends no write");
    assert.equal(await text(ev, "#s-memory [data-mm-swline]"), SWITCH_LINE, "the switch says exactly what OFF does");

    // The switch: the server's answer decides what it shows; a refusal leaves it as the server has it.
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="enabled"]');
    const toggled = (await memSent(ev, "setMemoryEnabled")).at(-1);
    assert.deepEqual(Object.keys(toggled).sort(), ["enabled", "expectedRevision", "requestId", "tabId", "type"], "the switch sends exactly the server's fields");
    assert.equal(toggled.enabled, false); assert.equal(toggled.expectedRevision, 1);
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=enabled]').getAttribute('aria-checked')"), "true", "M44: the switch shows ON until the server answers");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=enabled]').disabled"), true, "no second press while the first is in flight");
    assert.match(await text(ev, "#s-memory .mm-state") ?? "", /Turning off/);
    await deliver(ev, { type: "error", action: "setMemoryEnabled", requestId: toggled.requestId, message: "Select this tab before changing its saved notes" });
    await waitFor("document.querySelector('#s-memory [data-mm-status]').textContent.startsWith('The switch was not changed')", "FOUND refusal");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=enabled]').getAttribute('aria-checked')"), "true", "a refusal leaves the switch ON");
    await ev("window.__mem.held=[];window.__mem.hold=false;true");
    await click(ev, '#s-memory [data-mm="enabled"]');
    await waitFor("document.querySelector('#s-memory [data-mm=enabled]').getAttribute('aria-checked')==='false'", "FOUND switch OFF after the server's answer");
    assert.equal(await text(ev, "#s-memory [data-mm-state]"), "Off");
    assert.equal(await status(ev), "Saved notes are off for this tab.");
    await click(ev, '#s-memory [data-mm="enabled"]');
    await waitFor("document.querySelector('#s-memory [data-mm=enabled]').getAttribute('aria-checked')==='true'", "FOUND switch ON again");

    // Add a note: focus moves into the form, counters follow the typing, nothing shows as saved before the answer.
    await click(ev, '#s-memory [data-mm="add"]', true);
    await waitFor("document.activeElement?.dataset.focusKey==='mm-title'", "FOUND focus in the new note's title");
    await typeInto(ev, "title", "Deploy steps");
    await typeInto(ev, "body", MALICIOUS);
    assert.equal(await text(ev, '#s-memory [data-mm-count="title"]'), "12 of 80 characters");
    assert.match(await text(ev, '#s-memory [data-mm-count="body"]') ?? "", /^\d+ of 8,192 bytes/);
    assert.equal(await text(ev, "#s-memory [data-mm-limits]"), `1 of 20 notes · ${new TextEncoder().encode(MALICIOUS).length} of 65,536 bytes for all notes`);
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const add = (await memSent(ev, "addMemoryNote")).at(-1);
    assert.deepEqual(add.note, { title: "Deploy steps", body: MALICIOUS }, "the body is sent exactly as typed, line breaks included");
    assert.equal(await status(ev), "Saving the note…", "M44: only Saving shows before the answer");
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))"), true, "M44: the form stays open before the answer");
    assert.equal(await ev(noteRows), 0, "M44: no row before the answer");
    await click(ev, '#s-memory [data-mm="save"]');
    assert.equal((await memSent(ev, "addMemoryNote")).length, 1, "a second press sends nothing while the first is in flight");
    // M46: an answer to some other request does not settle this one.
    const other = await ev(`window.__mem.reply(${J({ ...add, requestId: "someone-else" })})`);
    await ev("window.__mem.tabs[" + J(fixed.id) + "].revision-=1;window.__mem.tabs[" + J(fixed.id) + "].notes=[];window.__mem.drafts={};true"); // undoes the stray add, and the stand-in's memory of its draft id
    await deliver(ev, other);
    await ev("new Promise(r=>setTimeout(r,60))");
    assert.equal(await status(ev), "Saving the note…", "M46: an unrelated reply leaves the request pending");
    assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-form]'))"), true, "M46: the form is still open");
    assert.equal(await ev(noteRows), 0, "M46: the unrelated reply drew nothing");
    await ev("window.__mem.hold=false;window.__mem.release();true");
    await waitFor(`${noteRows}===1`, "FOUND the note from the server's answer");
    assert.equal(await status(ev), "Added “Deploy steps”.");
    assert.equal(await text(ev, "#s-memory [data-mm-row] .mm-preview"), MALICIOUS, "the note shows exactly as written, line breaks kept");
    assert.equal(await ev("document.querySelectorAll('#s-memory img,#s-memory script').length"), 0, "no element was made from the note's text");
    assert.equal(await ev("window.__pwned===undefined"), true, "nothing in the note ran");
    await waitFor("document.activeElement?.dataset.focusKey==='mm-add'", "FOUND focus back on Add note");

    // Keyboard: Escape keeps a changed draft and returns focus; Ctrl+Enter saves.
    const id = await ev("document.querySelector('#s-memory [data-mm-row]').dataset.mmRow");
    await click(ev, `#s-memory [data-mm-row="${id}"] [data-mm="edit"]`, true);
    await waitFor("document.activeElement?.dataset.focusKey==='mm-title'", "FOUND focus in the edit form");
    await typeInto(ev, "body", "Changed once");
    await press(page, "Escape");
    await waitFor("!document.querySelector('#s-memory [data-mm-form]')", "FOUND form closed by Escape");
    assert.equal(await ev("document.querySelector('#setModal').hidden"), false, "Escape in the form does not close Settings");
    await waitFor(`document.activeElement?.dataset.focusKey===${J(`mm-edit-${id}`)}`, "FOUND focus back on the Edit button that opened it");
    assert.equal(await focusKey(ev), `mm-edit-${id}`, "focus returns to the Edit button that opened it");
    assert.equal(await text(ev, `#s-memory [data-mm-row="${id}"] [data-mm="edit"]`), "Continue editing", "the changed draft is kept");
    await click(ev, `#s-memory [data-mm-row="${id}"] [data-mm="edit"]`, true);
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-field=body]').value"), "Changed once", "the kept draft comes back");
    await ev("document.querySelector('#s-memory [data-mm-field=body]').focus();document.querySelector('#s-memory [data-mm-field=body]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));true");
    await waitFor(`document.querySelector('#s-memory [data-mm-row="${id}"] .mm-preview')?.textContent==='Changed once'`, "FOUND Ctrl+Enter saved the edit");
    assert.equal((await memSent(ev, "editMemoryNote")).at(-1).noteId, id);

    // Delete asks first.
    await click(ev, `#s-memory [data-mm-row="${id}"] [data-mm="delete"]`);
    assert.match(await text(ev, "#confirmTitle") ?? "", /^Delete “Deploy steps”\?$/);
    await click(ev, "#confirmOk");
    await waitFor(`${noteRows}===0&&Boolean(document.querySelector('#s-memory [data-mm-empty]'))`, "FOUND list empty after the confirmed delete");
  });
});

test("Memory page: stale refusal keeps the draft, reconnect, tab switch, removed, unavailable and failed reads, long notes", async () => {
  await withPage(async ({ ev, waitFor, fixed, secondFixed }) => {
    const long = "x".repeat(7000);
    await installMemory(ev, [
      { tabId: fixed.id, tabName: "Development", notes: [{ id: "n1", title: "Long one", body: long }] },
      { tabId: secondFixed!.id, tabName: "Second", available: false, reason: "Saved notes unavailable: This memory file was written by a newer version of the app" },
      { tabId: "old-tab", removed: true, notes: [{ id: "r1", title: "Kept note", body: "From a removed tab" }] },
    ]);
    await openMemory(ev, waitFor);
    assert.equal(await ev("document.documentElement.scrollWidth<=innerWidth&&document.querySelector('#setBody').scrollWidth<=document.querySelector('#setBody').clientWidth"), true, "a long note makes no sideways scroll");
    assert.equal(await ev("(()=>{const e=document.querySelector('#s-memory .mm-preview');return e.scrollHeight>e.clientHeight&&getComputedStyle(e).overflowY==='auto'})()"), true, "a long note scrolls inside its own box");

    // M45: a stale refusal keeps exactly what the owner typed, says why and offers Reload.
    await click(ev, '#s-memory [data-mm-row="n1"] [data-mm="edit"]');
    await typeInto(ev, "body", "My careful draft\nline two");
    await ev(`window.__mem.tabs[${J(fixed.id)}].revision+=1;true`);
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-stale]'))", "FOUND stale banner");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-field=body]')?.value"), "My careful draft\nline two", "M45: the draft text is kept after a stale refusal");
    assert.match(await text(ev, "#s-memory [data-mm-stale]") ?? "", /changed somewhere else\. Your unsaved text is still here/);
    assert.equal(await status(ev), "Not saved: these notes changed somewhere else.");
    await waitFor("['mm-body','mm-reload','mm-save'].includes(document.activeElement?.dataset.focusKey)", "FOUND focus kept in the form or on Reload, never lost");
    const reads = (await memSent(ev, "getMemory")).length;
    await click(ev, '#s-memory [data-mm="reload"]');
    await waitFor(`!document.querySelector('#s-memory [data-mm-stale]')&&window.__mem.served.filter(m=>m.type==='getMemory').length>${reads}`, "FOUND reload read");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-field=body]')?.value"), "My careful draft\nline two", "the draft survives Reload");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("document.querySelector('#s-memory [data-mm-row=n1] .mm-preview')?.textContent==='My careful draft\\nline two'", "FOUND saved after reload");
    assert.equal((await memSent(ev, "editMemoryNote")).at(-1).expectedRevision, 2, "the retry uses the revision just read");

    // Reconnect: a draft survives, a write in flight is not claimed, and the notes are read again.
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "Survives");
    await typeInto(ev, "body", "a reconnect");
    await ev("window.__mem.hold=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    const before = (await memSent(ev, "getMemory")).length;
    await ev("window.__socket.close();window.__mem.held=[];window.__mem.hold=false;true");
    await waitFor(`connState==='on'&&window.__mem.served.filter(m=>m.type==='getMemory').length>${before}`, "FOUND notes read again after reconnecting", 20_000);
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-form]'))", "FOUND form after reconnect");
    assert.match(await status(ev), /^The connection dropped\. Press Save again\. A note that was already saved will not be added twice\./, "a write in flight is never shown as saved");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-field=body]').value"), "a reconnect", "the draft survives a reconnect");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=save]').disabled"), false, "Save works again");

    // Another tab: the draft is kept per tab, an unreadable tab offers nothing to change.
    await ev(`(()=>{const s=document.querySelector('#s-memory [data-mm=pick]');s.value=${J(secondFixed!.id)};s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-hold=unavailable]'))", "FOUND unavailable tab");
    assert.match(await text(ev, "#s-memory [data-mm-hold]") ?? "", /These notes cannot be used right now: This memory file was written by a newer version of the app\. Nothing here can be changed/);
    assert.equal(await ev("document.querySelectorAll('#s-memory [data-mm=add],#s-memory [data-mm=edit],#s-memory [data-mm=enabled]').length"), 0, "no editing offered on an unreadable tab");
    assert.match(await ev(`[...document.querySelectorAll('#s-memory [data-mm=pick] option')].find(o=>o.value===${J(fixed.id)}).textContent`), /unsaved/, "the picker marks the tab holding a draft");
    // Removed tabs: their own group, readable, delete only.
    assert.equal(await ev("[...document.querySelectorAll('#s-memory optgroup')].map(g=>g.label).at(-1)"), "Removed tabs");
    await ev("(()=>{const s=document.querySelector('#s-memory [data-mm=pick]');s.value='old-tab';s.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-row=r1]'))", "FOUND the removed tab's note");
    assert.equal(await ev("document.querySelectorAll('#s-memory [data-mm=edit],#s-memory [data-mm=add],#s-memory [data-mm=enabled]').length"), 0, "a removed tab cannot be edited or switched");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-row=r1] [data-mm=delete]').disabled"), false, "a removed tab's note can be deleted");
    // Back: the draft is still there.
    await ev(`(()=>{const s=document.querySelector('#s-memory [data-mm=pick]');s.value=${J(fixed.id)};s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-field=body]'))", "FOUND the draft form again");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-field=title]').value"), "Survives", "the draft survived a tab switch");

    // A failed read says so and offers Check again; a live tab that is not the app's tab can be read, not changed.
    await ev(`delete window.__mem.tabs[${J(secondFixed!.id)}];window.__mem.tabs[${J(secondFixed!.id)}]=undefined;true`);
    await ev(`(()=>{const s=document.querySelector('#s-memory [data-mm=pick]');s.value=${J(secondFixed!.id)};s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    await click(ev, '#s-memory [data-mm="check"]');
    await waitFor("/Could not read the notes: Unknown tab/.test(document.querySelector('#s-memory [data-mm-hold=error]')?.textContent??'')", "FOUND failed read");
    await ev(`window.__mem.tabs[${J(secondFixed!.id)}]={tabId:${J(secondFixed!.id)},tabName:'Second',projectName:'Example project',available:true,revision:4,enabled:true,notes:[],handover:{state:'none',suppressed:false,revision:4},pendingCopies:[],copies:null};true`);
    await click(ev, '#s-memory [data-mm="check"]');
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-elsewhere]'))", "FOUND the open-this-tab note");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=add]').disabled"), true, "Add waits until the tab is the app's tab");
    void STALE_TEXT;
  }, { fixture: "fixed2" });
});

test("Memory page: handover edit and delete, pending copies, export answers, the Leader's proposal card", async () => {
  await withPage(async ({ ev, waitFor, fixed }) => {
    const content = "Where we are\n<b>not bold</b>\n\nNext: ship it";
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: { state: "present", source: "own", path: "C:\\work\\RESUME.md", content, hash: "a".repeat(64), revision: 1 },
      copies: { savedAt: "2026-11-26T08:00:00.000Z", vault: true }, pendingCopies: [{ id: "p1", kind: "vault", action: "write", path: "C:\\vault\\x.md", expectHash: null, reason: "The vault folder is read only", at: "2026-11-26T08:00:00.000Z" }] }]);
    await openMemory(ev, waitFor);
    assert.equal(await text(ev, "#s-memory [data-mm-handover]"), content, "the handover shows as plain text, line breaks kept");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-handover]').children.length"), 0, "no element was made from the handover's text");
    assert.match(await text(ev, "#s-memory [data-mm-copies]") ?? "", /^Saved .+ · Project copy: in this tab's folder · Vault copy: needs attention$/);
    assert.match(await text(ev, "#s-memory [data-mm-pending=p1]") ?? "", /^The vault copy was not updated: The vault folder is read only/);
    await click(ev, '#s-memory [data-mm="retry-copies"]');
    await waitFor("!document.querySelector('#s-memory [data-mm-pending-box]')", "FOUND pending copies cleared by Retry");
    assert.equal(await status(ev), "The vault copy: done.");
    await ev(`window.__mem.tabs[${J(fixed.id)}].pendingCopies=[{id:'p2',kind:'project',action:'delete',path:'C:/work/RESUME.md',expectHash:null,reason:'The file is in use',at:'2026-11-26T08:00:00.000Z'}];true`);
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: 99 });
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-pending=p2]'))", "FOUND the new pending copy after a change elsewhere");
    await click(ev, '#s-memory [data-mm="resolve"]');
    assert.equal(await text(ev, "#confirmTitle"), "Stop tracking this copy?");
    await click(ev, "#confirmOk");
    await waitFor("!document.querySelector('#s-memory [data-mm-pending-box]')", "FOUND pending copy resolved");
    assert.equal((await memSent(ev, "resolveMemoryCopy")).at(-1).pendingId, "p2");

    await click(ev, '#s-memory [data-mm="hedit"]', true);
    await waitFor("document.activeElement?.dataset.focusKey==='mm-hbody'", "FOUND focus in the handover editor");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm-field=hbody]').value"), content);
    await typeInto(ev, "hbody", "Rewritten handover\nsecond line");
    assert.equal(await text(ev, '#s-memory [data-mm-count="hbody"]'), "30 of 100,000 bytes");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("document.querySelector('#s-memory [data-mm-handover]')?.textContent==='Rewritten handover\\nsecond line'", "FOUND the edited handover");
    assert.equal((await memSent(ev, "editMemoryHandover")).at(-1).sourceHash, "a".repeat(64), "the edit names the handover it was written against");
    assert.equal(await status(ev), "Handover saved. Project copy: saved. Vault copy: No vault copy of this handover is on record.");
    await waitFor("document.activeElement?.dataset.focusKey==='mm-hedit'", "FOUND focus back on Edit");
    await ev(`Object.assign(window.__mem.tabs[${J(fixed.id)}].handover,{source:'shared'});true`);
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: 98 });
    await waitFor("Boolean(document.querySelector('#s-memory [data-mm-shared]'))", "FOUND the shared label");
    assert.equal(await text(ev, '#s-memory [data-mm="hdelete"]'), "Hide for this tab");
    await click(ev, '#s-memory [data-mm="hdelete"]');
    assert.equal(await text(ev, "#confirmTitle"), "Hide the shared handover for this tab?");
    await click(ev, "#confirmOk");
    await waitFor("/You deleted the latest handover/.test(document.querySelector('#s-memory [data-mm-hnone]')?.textContent??'')", "FOUND handover gone for this tab");

    // Export: a plain browser says where it works; the desktop answer is shown exactly, never success before it.
    assert.equal(await text(ev, "#s-memory [data-mm-xhelp]"), "Export is available in the desktop app.");
    assert.equal(await ev("document.querySelector('#s-memory [data-mm=export-tab]').disabled&&document.querySelector('#s-memory [data-mm=export-all]').disabled"), true, "no export without the desktop app");
    await ev("window.cc.canSaveMemoryExport=true;window.cc.saveMemoryExport=(req)=>new Promise((ok,bad)=>{window.__xreq=req;window.__xok=ok;window.__xbad=bad});renderSettings();true");
    const exportOnce = async (button: string, answer: string, expected: string) => {
      await click(ev, `#s-memory [data-mm="${button}"]`);
      assert.equal(await text(ev, "#s-memory [data-mm-xnote]"), "Choose where to save the file…", "M44: nothing claimed before the answer");
      assert.equal(await ev("document.querySelector('#s-memory [data-mm=export-tab]').disabled&&document.querySelector('#s-memory [data-mm=export-all]').disabled"), true, "one export at a time");
      await ev(answer);
      await waitFor(`document.querySelector('#s-memory [data-mm-xnote]')?.textContent===${J(expected)}`, `FOUND export note ${expected}`);
    };
    await exportOnce("export-tab", "window.__xok({ok:true,name:'Command Center memory.zip'});true", "Saved Command Center memory.zip.");
    assert.deepEqual(await ev("window.__xreq"), { tab: fixed.id });
    await exportOnce("export-all", "window.__xok({ok:false,canceled:true,reason:'Export cancelled. Nothing was saved.'});true", "Export cancelled. Nothing was saved.");
    assert.deepEqual(await ev("window.__xreq"), { all: true });
    await exportOnce("export-tab", "window.__xok({ok:false,alreadyOpen:true,reason:'An export is already open.'});true", "An export window is already open. Finish that one first.");
    await exportOnce("export-tab", "window.__xok({ok:false,reason:'There are no notes to export'});true", "Not exported: There are no notes to export.");
    await exportOnce("export-tab", "window.__xbad(new Error('IPC failed'));true", "Not exported: The export could not be saved.");

    // The Leader's proposal: the complete Before and After as text, in the Allow/Deny panel; a later change marks it stale.
    const before = `Title: Deploy\n\n${"Old step <img src=x onerror=window.__pwned=3>\n".repeat(40)}`, after = `Title: Deploy\n\n${"New step\n".repeat(40)}`;
    const summary = `Memory change: Edit a note\nScope: This tab (Development)\nBefore:\n${before}\n\nAfter:\n${after}`;
    await ev(`(()=>{const s=structuredClone(window.__ccSeed);s.memory={tabId:${J(fixed.id)},available:true,revision:7};s.projects[0].tabs[0].pendingApprovals=[{approvalId:'mm-prop',tool:'memory-change',summary:${J(summary)},createdAt:1}];window.__ccSeed=s;__ccDeliver({...structuredClone(s),type:'state'});return true})()`);
    await waitFor("Boolean(document.querySelector('[data-mm-proposal]:not([hidden])'))", "FOUND the memory proposal card");
    assert.match(await text(ev, "#approvalTitle") ?? "", /wants to change the saved notes$/);
    assert.equal(await ev("document.querySelector('#approvalSummary').hidden"), true, "the plain block gives way to the card");
    assert.equal(await text(ev, '[data-mm-proposal] [data-side="before"] .mm-ptext'), before, "Before is complete");
    assert.equal(await text(ev, '[data-mm-proposal] [data-side="after"] .mm-ptext'), after, "After is complete");
    assert.equal(await text(ev, "[data-mm-proposal] .wr-pmeta"), "Edit a note · This tab (Development)");
    assert.equal(await ev("document.querySelectorAll('#approvalPanel img').length"), 0, "no element from the proposal text");
    assert.equal(await ev("Boolean(document.querySelector('[data-mm-pstale]'))"), false, "a current proposal is not marked stale");
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: 8 });
    await waitFor("Boolean(document.querySelector('[data-mm-pstale]'))", "FOUND the stale warning after the notes changed");
    // It leaves without an outcome, then the notes change: the page claims nothing (the outcome comes only from the server's memoryProposalOutcome).
    await ev(`(()=>{const s=structuredClone(window.__ccSeed);s.projects[0].tabs[0].pendingApprovals=[];window.__ccSeed=s;__ccDeliver({...structuredClone(s),type:'state'});return true})()`);
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: 9 });
    await ev("new Promise(r=>setTimeout(r,150))");
    assert.equal(await text(ev, "#toast"), "", "no claim of any kind without the server's outcome message");
    const propose = (id: string, list: unknown[]) => ev(`(()=>{const s=structuredClone(window.__ccSeed);s.memory={tabId:${J(fixed.id)},available:true,revision:9};s.projects[0].tabs[0].pendingApprovals=${J(list)};window.__ccSeed=s;__ccDeliver({...structuredClone(s),type:'state'});return ${J(id)}})()`);
    await propose("allowed", [{ approvalId: "allowed", tool: "memory-change", summary, createdAt: 2 }]);
    await ev("approvalAnswers.set('allowed',{requestId:'x',status:'done',allow:true});document.querySelector('#toast').textContent='';true");
    await propose("allowed", []);
    await ev("new Promise(r=>setTimeout(r,100))");
    assert.equal(await text(ev, "#toast"), "", "after Allow, nothing is claimed until the server says how it ended");
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: 10 });
    await ev("new Promise(r=>setTimeout(r,100))");
    assert.equal(await text(ev, "#toast"), "", "a new revision alone is not an outcome");
    await deliver(ev, { type: "memoryProposalOutcome", tabId: fixed.id, proposalId: "allowed", result: "applied", reason: null, revision: 10 });
    await waitFor("document.querySelector('#toast').textContent==='Memory change applied. Settings, Memory shows it.'", "FOUND applied from the server's outcome message");
    await propose("denied", [{ approvalId: "denied", tool: "memory-change", summary, createdAt: 3 }]);
    await ev("approvalAnswers.set('denied',{requestId:'y',status:'done',allow:false});true");
    await propose("denied", []);
    await deliver(ev, { type: "memoryProposalOutcome", tabId: fixed.id, proposalId: "denied", result: "denied", reason: null, revision: null });
    await waitFor("document.querySelector('#toast').textContent==='Memory change denied. Nothing changed.'", "FOUND denied note from the server's outcome message");
    assert.equal(await ev("CC_MEMORY.parseProposal('Memory change: Delete a note\\nScope: This tab (D)\\nBefore:\\nTitle: x\\n\\nAfter:\\ny\\n\\nAfter:\\n(this note is deleted)').before"), "Title: x\n\nAfter:\ny", "a note holding an After line still splits at the real divider");
    assert.equal(await ev("CC_MEMORY.parseProposal('Memory change: Edit a note\\nScope: This tab (D)\\nBefore:\\na\\n\\nAfter:\\nb\\n\\nAfter:\\nc').whole"), "a\n\nAfter:\nb\n\nAfter:\nc", "an ambiguous text is shown whole, never cut");
    assert.equal(await ev(`CC_MEMORY.inboxLine({summary:${J(summary.replace("Development", "<b>x</b>"))}})`), '<p class="wr-inbox" data-mm-inbox>Edit a note · This tab (&lt;b&gt;x&lt;/b&gt;)</p>');
  });
});

test("Memory page with the real server: the page's messages are accepted and the notes really change", async () => {
  await withPage(async ({ ev, waitFor, fixed, dataDir }) => {
    const stored = () => JSON.parse(readFileSync(join(dataDir, "config", "memory", `tab-${fixed.id}.json`), "utf8"));
    await openMemory(ev, waitFor);
    assert.equal(await ev(noteRows), 0); assert.equal(await ev("Boolean(document.querySelector('#s-memory [data-mm-empty]'))"), true, "a fresh tab has no notes");
    await click(ev, '#s-memory [data-mm="add"]');
    await typeInto(ev, "title", "Real note");
    await typeInto(ev, "body", MALICIOUS);
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(`${noteRows}===1`, "FOUND the note the real server saved");
    assert.equal(await status(ev), "Added “Real note”.");
    assert.equal(stored().notes[0].body, MALICIOUS, "the server stored the body byte for byte");
    const id = stored().notes[0].id;
    await click(ev, `#s-memory [data-mm-row="${id}"] [data-mm="edit"]`);
    await typeInto(ev, "body", "Edited\nby the page");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor(`document.querySelector('#s-memory [data-mm-row="${id}"] .mm-preview')?.textContent==='Edited\\nby the page'`, "FOUND the edit");
    await click(ev, '#s-memory [data-mm="enabled"]');
    await waitFor("document.querySelector('#s-memory [data-mm=enabled]').getAttribute('aria-checked')==='false'", "FOUND switch OFF from the real server");
    assert.equal(stored().enabled, false, "OFF is stored");
    await click(ev, '#s-memory [data-mm="enabled"]');
    await waitFor("document.querySelector('#s-memory [data-mm=enabled]').getAttribute('aria-checked')==='true'", "FOUND switch ON again");
    await click(ev, `#s-memory [data-mm-row="${id}"] [data-mm="delete"]`); await click(ev, "#confirmOk");
    await waitFor(`${noteRows}===0`, "FOUND the note deleted");
    assert.deepEqual(stored().notes, [], "the delete is stored");
    const writes = await ev("window.__sent.filter(m=>/Memory/.test(m.type)&&!['listMemory','getMemory'].includes(m.type)).map(m=>m.type)");
    assert.deepEqual(writes, ["addMemoryNote", "editMemoryNote", "setMemoryEnabled", "setMemoryEnabled", "deleteMemoryNote"], "every write the page sent was one the server accepted");
  }, { realSocket: true });
});
