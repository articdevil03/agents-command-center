import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { NEW, TAB, hookWrites, isVaultText, rig, type Rig } from "./memory-fix3-helpers.ts";

// Fix round 3, H8: when the scope check fails INSIDE a handover publication, the skipped vault copy says the real cause (Leader, tab or vault),
// not one fixed sentence that is false for two of the three.
const R = { leader: "The Leader was stopped or replaced.", tab: "The tab was changed or removed.", vault: "The notes vault was changed or disconnected." };
const causes: Array<[string, string, (x: Rig) => void]> = [
  ["the notes vault is disconnected", R.vault, (x) => { x.f.settingsService.state.vault.path = null; }],
  ["the Leader is stopped", R.leader, (x) => x.f.stopLeaderSession(TAB, true)],
  ["the tab's folder is changed", R.tab, (x) => { x.f.tabLocation(TAB).tab.folder = `${x.folder}-elsewhere`; }],
];
for (const [label, reason, change] of causes) {
  test(`MM fix4 H8: ${label} during the held vault write: the partial result says that cause, never another`, async (t) => {
    const x = await rig(t, { vault: true });
    const restore = hookWrites((content) => { if (isVaultText(content)) change(x); });
    let done; try { done = await x.editNow(NEW); } finally { restore(); }
    assert.ok(done.value, "the project copy was saved, so the tool answered");
    assert.equal(done.value.handover.vault.status, "failed");
    assert.equal(done.value.handover.vault.reason, reason);
    const last = x.outcomes().at(-1);
    assert.equal(last.result, "partial"); assert.ok(last.reason.includes(reason), `the owner is told: ${last.reason}`);
  });
}
