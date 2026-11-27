import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { withPage, click, deliver, J, press } from "./pack18-editor-harness.ts";
import { installMemory, openMemory, typeInto } from "./memory-page-helpers.ts";

// Settings > Memory at the four desktop sizes, light and dark, in headless Chrome only (the harness's own Chrome, never a visible window).
// MM_SHOTS_DIR, when set, is an existing folder that receives one screenshot per state, size and theme; nothing else is written.
const SIZES = [[1440, 900], [1280, 800], [900, 700], [700, 800]] as const;
const SHOTS = process.env.MM_SHOTS_DIR ?? "";
const NOTES = [
  { id: "n1", title: "Deploy steps", body: "1. Build\n2. Run the checks\n3. Ship\n\n<img src=x onerror=window.__pwned=1> stays text" },
  { id: "n2", title: "A long note that keeps going so the row has to wrap its title nicely on small windows", body: `${"Long line without breaks ".repeat(60)}\n${"more\n".repeat(30)}` },
  { id: "n3", title: "Tone", body: "Short, plain words." },
];
const HANDOVER = { state: "present", source: "own", path: "C:\\work\\RESUME.md", content: `# Where we are\n\n${"- done: a thing that was finished today\n".repeat(25)}\nNext: the export button`, hash: "c".repeat(64), revision: 1 };

// Every visible control in the section: inside the section sideways, a real size, text not cut, not covering another one, and (scrolled into
// view) the topmost element at its own centre. The page, Settings and the section never scroll sideways.
const LAYOUT = String.raw`(()=>{
  const sec=document.querySelector('#s-memory'),body=document.querySelector('#setBody'),box=sec.getBoundingClientRect();
  const controls=[...sec.querySelectorAll('button,select,input,textarea')].filter(e=>e.getClientRects().length&&e.checkVisibility());
  const name=e=>e.dataset.focusKey||e.dataset.mm||e.tagName;
  const rects=controls.map(e=>{const r=e.getBoundingClientRect();return {k:name(e),l:r.left,r:r.right,t:r.top,b:r.bottom,w:r.width,h:r.height}});
  const clipped=rects.filter(r=>r.l<box.left-1||r.r>box.right+1||r.w<8||r.h<8).map(r=>r.k);
  const cut=controls.filter(e=>e.tagName==='BUTTON'&&e.scrollWidth>e.clientWidth+1).map(name);
  const overlaps=[];for(let i=0;i<rects.length;i++)for(let j=i+1;j<rects.length;j++){const a=rects[i],b=rects[j];if(a.l<b.r-1&&b.l<a.r-1&&a.t<b.b-1&&b.t<a.b-1)overlaps.push(a.k+' x '+b.k)}
  const covered=[];for(const e of controls){if(e.tagName==='TEXTAREA')continue;e.scrollIntoView({block:'nearest',inline:'nearest'});const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);if(!(hit===e||e.contains(hit)))covered.push(name(e)+' under '+(hit?.className||hit?.tagName))}
  return {page:document.documentElement.scrollWidth>innerWidth,body:body.scrollWidth>body.clientWidth+1,section:sec.scrollWidth>sec.clientWidth+1,count:controls.length,clipped,cut,overlaps,covered};
})()`;

test("Memory desktop: four sizes, light and dark, notes, empty, editor, stale refusal and proposal fit; focus and drafts survive redraw and reconnect", { timeout: 160_000 }, async () => {
  await withPage(async ({ ev, waitFor, page, fixed }) => {
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: NOTES, handover: HANDOVER, copies: { savedAt: "2026-11-26T08:00:00.000Z", vault: true } }]);
    const tab = `window.__mem.tabs[${J(fixed.id)}]`;
    let revisionBump = 100;
    const changed = async () => { revisionBump += 1; await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: revisionBump }); };
    const settle = () => ev("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
    const shoot = async (state: string, width: number, theme: string) => {
      if (!SHOTS) return;
      await waitFor("!document.getAnimations().some(a=>a instanceof CSSTransition&&a.playState==='running')", "transitions finished before the screenshot");
      await settle();
      const shot = await page("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(SHOTS, `memory-${state}-${width}-${theme}.png`), Buffer.from(shot.result.data, "base64"));
    };
    const fits = async (label: string, minControls: number) => {
      const m = await ev(LAYOUT);
      console.log(`MM layout ${label} ${JSON.stringify(m)}`);
      assert.equal(m.page || m.body || m.section, false, `no sideways scroll ${label}`);
      assert.ok(m.count >= minControls, `FOUND at least ${minControls} controls ${label} (got ${m.count})`);
      assert.deepEqual(m.clipped, [], `no clipped control ${label}`); assert.deepEqual(m.cut, [], `no cut button text ${label}`);
      assert.deepEqual(m.overlaps, [], `no overlapping controls ${label}`); assert.deepEqual(m.covered, [], `no covered control ${label}`);
    };
    const toTop = (selector: string) => ev(`(()=>{const b=document.querySelector('#setBody'),e=document.querySelector(${J(selector)});b.scrollTop+=e.getBoundingClientRect().top-b.getBoundingClientRect().top-8;return true})()`);
    await openMemory(ev, waitFor, "[data-mm-row]");
    for (const theme of ["light", "dark"]) for (const [width, height] of SIZES) {
      const label = `${theme} ${width}x${height}`;
      await page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await ev(`setTheme(${J(theme)});true`); await settle();
      assert.equal(await ev("document.body.classList.contains('light')"), theme === "light", `the page really is ${theme}`);
      // Notes and handover.
      await fits(`notes ${label}`, 12);
      await toTop("#s-memory"); await shoot("top", width, theme);
      await toTop("#s-memory [data-mm-notes]"); await shoot("notes", width, theme);
      // Editor open: the draft and its focus survive a redraw from an unrelated broadcast.
      await click(ev, '#s-memory [data-mm="add"]', true);
      await waitFor("document.activeElement?.dataset.focusKey==='mm-title'", `FOUND focus in the new note ${label}`);
      await typeInto(ev, "title", "Draft at " + width);
      await typeInto(ev, "body", "A draft that must survive\n" + "word ".repeat(120));
      await ev("document.querySelector('#s-memory [data-mm-field=body]').setSelectionRange(5,5);true");
      await ev("__ccDeliver({...structuredClone(window.__ccSeed),type:'state'});true"); await settle();
      assert.equal(await ev("document.activeElement?.dataset.focusKey"), "mm-body", `focus stays in the note after a redraw ${label}`);
      assert.equal(await ev("document.querySelector('#s-memory [data-mm-field=body]').value.startsWith('A draft that must survive')"), true, `the draft survives a redraw ${label}`);
      await fits(`editor ${label}`, 14);
      await toTop("#s-memory [data-mm-form]"); await shoot("editor", width, theme);
      // A stale refusal: the draft stays, the reason and Reload show.
      await ev(`${tab}.revision+=1;true`);
      await click(ev, '#s-memory [data-mm="save"]');
      await waitFor("Boolean(document.querySelector('#s-memory [data-mm-stale]'))", `FOUND stale banner ${label}`);
      assert.equal(await ev("document.querySelector('#s-memory [data-mm-field=title]').value"), "Draft at " + width, `the draft survives the stale reply ${label}`);
      await fits(`stale ${label}`, 14);
      await toTop("#s-memory [data-mm-stale]"); await shoot("stale", width, theme);
      await click(ev, '#s-memory [data-mm="reload"]');
      await waitFor("!document.querySelector('#s-memory [data-mm-stale]')", `FOUND reload ${label}`);
      await click(ev, '#s-memory [data-mm="cancel"]');
      await waitFor("!document.querySelector('#s-memory [data-mm-form]')", `FOUND editor closed ${label}`);
      // A closed draft is an Unsaved draft entry (Resume, Discard); an unsaved handover text whose saved handover is gone is shown with Copy and Discard.
      await click(ev, '#s-memory [data-mm="add"]');
      await typeInto(ev, "title", "Idea at " + width); await typeInto(ev, "body", "Half a thought\n" + "word ".repeat(80));
      await ev("document.querySelector('#s-memory [data-mm-field=title]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));true");
      await waitFor("Boolean(document.querySelector('#s-memory [data-mm-draft]'))", `FOUND the Unsaved draft entry ${label}`);
      await fits(`draft entry ${label}`, 10);
      await toTop("#s-memory [data-mm-draft]"); await shoot("draft", width, theme);
      await click(ev, '#s-memory [data-mm-draft] [data-mm="cancel"]');
      await waitFor("!document.querySelector('#s-memory [data-mm-draft]')", `FOUND the draft discarded ${label}`);
      await click(ev, '#s-memory [data-mm="hedit"]');
      await typeInto(ev, "hbody", "Handover text I was writing\n" + "another line\n".repeat(20));
      await ev(`${tab}.handover={state:'none',suppressed:false,revision:1};${tab}.revision+=1;true`); await changed();
      await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", `FOUND Reload for the handover ${label}`);
      await click(ev, '#s-memory [data-mm="reload"]');
      await waitFor("Boolean(document.querySelector('#s-memory [data-mm-left]'))", `FOUND the retained handover text ${label}`);
      await fits(`handover left ${label}`, 8);
      await toTop("#s-memory [data-mm-left]"); await shoot("handover-left", width, theme);
      await click(ev, '#s-memory [data-mm-left] [data-mm="cancel"]');
      await waitFor("!document.querySelector('#s-memory [data-mm-left]')", `FOUND the handover text discarded ${label}`);
      await ev(`${tab}.handover=${J(HANDOVER)};${tab}.revision+=1;true`); await changed();
      await waitFor("Boolean(document.querySelector('#s-memory [data-mm-handover]'))", `FOUND the handover back ${label}`);
      // The notes cannot be read while a draft is kept: the draft text, Copy and Discard show in place of the notes, then the draft is back when they can be read.
      await click(ev, '#s-memory [data-mm="add"]');
      await typeInto(ev, "title", "Kept at " + width); await typeInto(ev, "body", "Kept while unreadable" + "\n" + "word ".repeat(80));
      await ev(`${tab}.available=false;${tab}.reason='The notes file cannot be read.';${tab}.revision+=1;true`); await changed();
      await waitFor("Boolean(document.querySelector('#s-memory [data-mm=\"reload\"]'))", `FOUND Reload for the unreadable notes ${label}`);
      await click(ev, '#s-memory [data-mm="reload"]');
      await waitFor("Boolean(document.querySelector('#s-memory [data-mm-hold]'))&&Boolean(document.querySelector('#s-memory [data-mm-left]'))", `FOUND the unreadable view with the kept draft ${label}`);
      await fits(`unreadable with draft ${label}`, 3);
      await toTop("#s-memory [data-mm-hold]"); await shoot("unreadable-draft", width, theme);
      await ev(`${tab}.available=true;${tab}.revision+=1;true`);
      await click(ev, '#s-memory [data-mm="check"]');
      await waitFor("Boolean(document.querySelector('#s-memory [data-mm-form]'))", `FOUND the draft back after the notes can be read ${label}`);
      await click(ev, '#s-memory [data-mm="cancel"]');
      await waitFor("!document.querySelector('#s-memory [data-mm-form]')", `FOUND the draft closed ${label}`);
      // Empty state for a new tab.
      await ev(`${tab}.notes=[];${tab}.handover={state:'none',suppressed:false,revision:1};true`); await changed();
      await waitFor("Boolean(document.querySelector('#s-memory [data-mm-empty]'))", `FOUND empty state ${label}`);
      await fits(`empty ${label}`, 5);
      await toTop("#s-memory"); await shoot("empty", width, theme);
      await ev(`${tab}.notes=${J(NOTES)}.map(n=>({...n,createdAt:'2026-11-25T08:00:00.000Z',updatedAt:'2026-11-25T08:00:00.000Z'}));${tab}.handover=${J(HANDOVER)};true`); await changed();
      await waitFor("document.querySelectorAll('#s-memory [data-mm-row]').length===3", `FOUND notes back ${label}`);
      // The Leader's proposal card in the Allow/Deny panel, Settings closed.
      await press(page, "Escape");
      await waitFor("document.querySelector('#setModal').hidden", `FOUND Settings closed ${label}`);
      const summary = `Memory change: Edit a note\nScope: This tab (Development)\nBefore:\nTitle: Deploy steps\n\n${NOTES[0].body}\n\nAfter:\nTitle: Deploy steps\n\n1. Build\n2. Run every check\n3. Ship on Friday\n${"An extra line\n".repeat(30)}`;
      await ev(`(()=>{const s=structuredClone(window.__ccSeed);s.projects[0].tabs[0].pendingApprovals=[{approvalId:'mm-desk',tool:'memory-change',summary:${J(summary)},createdAt:1}];__ccDeliver({...s,type:'state'});return true})()`);
      await waitFor("Boolean(document.querySelector('[data-mm-proposal]:not([hidden])'))", `FOUND proposal ${label}`);
      const panel = await ev(`(()=>{const out={};for(const s of ['#approvalPanel','[data-mm-proposal]','#approvalAllow','#approvalDeny']){const e=document.querySelector(s),r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+Math.min(r.height/2,20));out[s]={inside:r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1,top:hit===e||e.contains(hit)}}out.page=document.documentElement.scrollWidth>innerWidth;return out})()`);
      console.log(`MM proposal ${label} ${JSON.stringify(panel)}`);
      assert.equal(panel.page, false, `no sideways scroll with the proposal ${label}`);
      for (const s of ["#approvalPanel", "[data-mm-proposal]", "#approvalAllow", "#approvalDeny"]) { assert.equal(panel[s].inside, true, `${s} inside the window ${label}`); assert.equal(panel[s].top, true, `${s} not covered ${label}`); }
      await shoot("proposal", width, theme);
      await ev(`(()=>{const s=structuredClone(window.__ccSeed);s.projects[0].tabs[0].pendingApprovals=[];__ccDeliver({...s,type:'state'});return true})()`);
      // Gone: the page says how it ended only when the server's outcome message says so, never from a guess.
      await deliver(ev, { type: "memoryProposalOutcome", tabId: fixed.id, proposalId: "mm-desk", result: "stopped", reason: null, revision: null });
      await waitFor("/Memory change stopped/.test(document.querySelector('#toast').textContent)", `FOUND the plain outcome note ${label}`);
      await ev("(()=>{const t=document.querySelector('#toast');t.classList.remove('on');t.hidden=true;return true})()");
      await ev("openSettings(undefined,'memory');true");
      await waitFor("document.querySelectorAll('#s-memory [data-mm-row]').length===3", `FOUND Memory again ${label}`);
    }
    // Visible keyboard focus on the section's controls.
    await ev("document.querySelector('#s-memory [data-mm=pick]').focus();true"); await press(page, "Tab");
    const focus = await ev("(()=>{const e=document.activeElement,s=getComputedStyle(e);return {key:e.dataset.focusKey,visible:e.matches(':focus-visible'),width:parseFloat(s.outlineWidth),style:s.outlineStyle}})()");
    assert.ok(focus.key?.startsWith("mm-"), `Tab moves to the next Memory control (${focus.key})`); assert.equal(focus.visible, true); assert.ok(focus.width >= 2 && focus.style !== "none", "a visible focus outline");
    // Reconnect: a draft and the Settings section survive, and the notes are read again.
    await click(ev, '#s-memory [data-mm="add"]');
    await waitFor("document.activeElement?.dataset.focusKey==='mm-title'", "FOUND focus in the new note");
    await typeInto(ev, "body", "Kept across a reconnect");
    const reads = await ev("window.__mem.served.filter(m=>m.type==='getMemory').length");
    await ev("window.__socket.close();true");
    await waitFor(`connState==='on'&&window.__mem.served.filter(m=>m.type==='getMemory').length>${reads}`, "FOUND notes read again after the reconnect", 20_000);
    await waitFor("document.querySelector('#s-memory [data-mm-field=body]')?.value==='Kept across a reconnect'", "FOUND the draft after the reconnect");
    assert.equal(await ev("window.__pwned===undefined"), true, "nothing from a note ran in any layout");
  });
});
