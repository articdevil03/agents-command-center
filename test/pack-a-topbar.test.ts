import test from "node:test";
import assert from "node:assert/strict";
import { editorTestMs, withPage, skipped, click, deliver, deliverState } from "./pack18-editor-harness.ts";

test("A6 real page top bar preserves unread provenance, accessible badges and live sound preferences", { timeout: editorTestMs(90000) }, async t => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered, fixed }) => {
    const augment = `const other=structuredClone(state.projects[0]);other.id='a6-other';other.name='Other';other.tabs=other.tabs.slice(0,1);other.tabs[0].id='a6-other-tab';state.projects.push(other);`;
    await deliverState(ev, discovered, augment);
    const home = discovered.projects[0].id;
    const dot = (id: string) => ev(`(()=>{const tab=document.querySelector('#ptabs [data-project-id="${id}"]'),dot=tab?.querySelector('.pdot.unread');return {found:!!tab,title:tab?.title,dot:!!dot,role:dot?.getAttribute('role'),label:dot?.getAttribute('aria-label')}})()`);
    await deliver(ev, { type: "chatMessage", tabId: fixed.id, role: "assistant", revision: 100, text: "Shown reply" });
    assert.equal((await dot(home)).dot, false);
    await deliver(ev, { type: "chatMessage", tabId: "a6-other-tab", role: "assistant", revision: 101, text: "Background reply" });
    const unread = await dot("a6-other"); console.log("A6 topbar unread matched:", JSON.stringify(unread));
    assert.equal(unread.found, true); assert.equal(unread.dot, true);
    assert.equal(unread.role, "img"); assert.equal(unread.label, "unread"); assert.match(unread.title, /unread$/);
    await click(ev, '#ptabs [data-project-id="a6-other"]');
    assert.equal((await dot("a6-other")).dot, false, "opening a project clears its badge");
    await deliver(ev, { type: "chatMessage", tabId: fixed.id, role: "assistant", revision: 102, text: "Home background reply" });
    assert.equal((await dot(home)).dot, true);
    await deliverState(ev, discovered, augment + `state.projects=state.projects.filter(p=>p.id!=='${home}');`);
    await deliverState(ev, discovered, augment);
    assert.equal((await dot(home)).dot, false, "removed project returns read");
    for (const [enabled, volume] of [[true, 37], [true, 0], [false, 68]] as const) {
      await deliverState(ev, discovered, augment + `state.clientPrefs={...state.clientPrefs,bellEnabled:${enabled},bellVolume:${volume}};`);
      const sound = await ev(`(()=>{const b=document.querySelector('#soundBtn');return {muted:b.dataset.muted,title:b.title,checked:document.querySelector('#soundSwitch').getAttribute('aria-checked'),volume:document.querySelector('#soundVol').value}})()`);
      console.log("A6 topbar sound matched:", JSON.stringify(sound));
      assert.equal(sound.muted, String(!enabled || volume === 0));
      assert.equal(sound.title, enabled ? `Completion sound: on, ${volume}%` : "Completion sound: off");
      assert.equal(sound.checked, String(enabled)); assert.equal(sound.volume, String(volume));
    }
    await ev(`(()=>{const v=document.querySelector('#soundVol');v.value='73';v.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
    await deliverState(ev, discovered, augment + `state.clientPrefs={...state.clientPrefs,bellEnabled:true,bellVolume:18};`);
    assert.equal(await ev(`document.querySelector('#soundVol').value`), "73", "a redraw preserves the slider draft");
  }, { fixture: "fixed" });
});
