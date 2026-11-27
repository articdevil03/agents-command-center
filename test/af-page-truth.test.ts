import test from "node:test";
import assert from "node:assert/strict";
import { withPage, editorTestMs, skipped, click, deliverState, J } from "./pack18-editor-harness.ts";

// Final audit finding 17: the sentence that sends the user to Needs you must describe the cards Needs you really draws. A stopped run that is
// also a recovery run (stuck or released, process not ended, no receipt) is drawn as the recovery card, which has Open recovery and no Try again
// or Release; every other unconfirmed stop is the Try again / Release card. Real Chrome, the real page.
const TRY = "Needs you has Try again and Release";
const RECOVERY = "Open Needs you to check recovery";

test("the status line's instruction matches the cards Needs you draws: same run, other run, stuck, released, ended and receipt states", { timeout: editorTestMs(170_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered, fixed }) => {
    const base = { tabId: fixed.id, taskId: null, planVersion: 0, role: "planner", status: "interrupted", processEnded: false, receiptExists: false, stuck: true, ownerReleased: false, canAbandon: false };
    const key = `${fixed.id}.planner`;
    const show = (recovery: Record<string, unknown>[], uncertain: string[]) => deliverState(ev, discovered,
      `const tab=state.projects[0].tabs[0];tab.fixedTask=null;tab.recoveryRuns=${J(recovery.map((run) => ({ ...base, ...run })))};state.launchSafety={...state.launchSafety,uncertain:${J(uncertain.map((runId) => ({ runId, seatKey: key, pid: 9 })))}}`);
    const seen = (runId: string) => ev(`({recovery:Boolean(document.querySelector('#inboxList [data-recovery-attention="${runId}"]')),tryAgain:Boolean(document.querySelector('#inboxList [data-retry-kill="${runId}"]')),release:Boolean(document.querySelector('#inboxList [data-release="${runId}"]')),sub:document.querySelector("#statusBtn .sub")?.textContent??"",title:document.querySelector("#statusBtn").title})`);
    await show([], ["r1"]);
    await click(ev, "#inboxBtn");
    // Each row: what the recovery list holds, which stop is unconfirmed, whether the recovery card is drawn, and what the status line says.
    const rows: Array<[string, Record<string, unknown>[], string[], boolean, string]> = [
      ["same run, stuck", [{ runId: "r1" }], ["r1"], true, RECOVERY],
      ["same run, released by the owner (not stuck)", [{ runId: "r1", stuck: false, ownerReleased: true }], ["r1"], true, RECOVERY],
      ["a different run is the recovery run", [{ runId: "r2" }], ["r1"], false, TRY],
      ["same run but its process has ended", [{ runId: "r1", processEnded: true }], ["r1"], false, TRY],
      ["same run but a receipt exists", [{ runId: "r1", receiptExists: true }], ["r1"], false, TRY],
      ["same run, neither stuck nor released", [{ runId: "r1", stuck: false }], ["r1"], false, TRY],
      ["no recovery run at all", [], ["r1"], false, TRY],
    ];
    for (const [name, recovery, uncertain, recoveryCard, sub] of rows) {
      await show(recovery, uncertain);
      const got = await seen("r1");
      assert.equal(got.recovery, recoveryCard, `${name}: the recovery card is ${recoveryCard ? "drawn" : "not drawn"}`);
      assert.equal(got.tryAgain, !recoveryCard, `${name}: Try again exists exactly when the recovery card is not drawn`);
      assert.equal(got.release, !recoveryCard, `${name}: Release exists exactly when the recovery card is not drawn`);
      assert.equal(got.sub, sub, `${name}: the status line says what Needs you has (${got.title})`);
    }
    // One stop each way: the instruction names both.
    await show([{ runId: "r2" }, { runId: "r3", stuck: false }], ["r2", "r3"]);
    const mixed = await seen("r3"), covered = await seen("r2");
    assert.equal(covered.recovery, true); assert.equal(mixed.tryAgain, true);
    assert.match(mixed.sub, /Try again and Release/, "mixed: Try again is named because a card has it");
    assert.match(mixed.sub, /recovery/, "mixed: recovery is named because a card is drawn");
  });
});

// Audit round 1, finding 7: an old unconfirmed-stop record with a tab-scoped seat but no run id has Release only, so the line must not name Try again.
test("a legacy stop record without a run id: the card has Release only, and the status line and the card text say so", { timeout: editorTestMs(170_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered, fixed }) => {
    const key = `${fixed.id}.planner`;
    const base = { tabId: fixed.id, taskId: null, planVersion: 0, role: "planner", status: "interrupted", processEnded: false, receiptExists: false, stuck: true, ownerReleased: false, canAbandon: false };
    const show = (uncertain: Record<string, unknown>[], recovery: Record<string, unknown>[] = []) => deliverState(ev, discovered,
      `const tab=state.projects[0].tabs[0];tab.fixedTask=null;tab.recoveryRuns=${J(recovery)};state.launchSafety={...state.launchSafety,uncertain:${J(uncertain)}}`);
    const look = () => ev(`({retry:document.querySelectorAll("#inboxList [data-retry-kill]").length,release:document.querySelectorAll('#inboxList [data-release-seat="${key}"]').length,card:document.querySelector("#inboxList .ncard.bad")?.textContent??"",sub:document.querySelector("#statusBtn .sub")?.textContent??""})`);
    await show([{ seatId: key, pid: 9 }]);
    await click(ev, "#inboxBtn");
    const legacy = await look();
    assert.deepEqual([legacy.retry, legacy.release], [0, 1], "control: the card has Release and no Try again");
    assert.equal(legacy.sub, "Needs you has Release", "the status line names only what the card has");
    assert.doesNotMatch(legacy.card, /Try to stop it again/, "the card text does not offer a retry it lacks");
    await show([{ runId: "r1", seatKey: key, pid: 9 }]);
    const withRun = await look();
    assert.deepEqual([withRun.retry, withRun.release], [1, 1]);
    assert.equal(withRun.sub, "Needs you has Try again and Release");
    assert.match(withRun.card, /Try to stop it again/);
    await show([{ seatId: key, pid: 9 }, { runId: "r1", seatKey: key, pid: 9 }]);
    const both = await look();
    assert.equal(both.retry, 1);
    assert.match(both.sub, /Release/); assert.match(both.sub, /Try again/); assert.notEqual(both.sub, "Needs you has Try again and Release", "mixed: not claimed for every card");
  });
});
