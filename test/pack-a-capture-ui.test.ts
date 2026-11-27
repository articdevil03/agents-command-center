import test from "node:test";
import assert from "node:assert/strict";
import { editorTestMs, J, withPage, skipped, click, deliver, deliverState, delay } from "./pack18-editor-harness.ts";

test("A5c gate refusals clear across scopes, on a new attempt and on success; equal overrides can reset", { timeout: editorTestMs(90000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered, fixed, waitFor }) => {
    await deliverState(ev, discovered, `state.projects[0].tabs[0].workflowGates.overrides={checkpoint:true};state.projects[0].tabs[0].derived.leaderTurnActive=true`);
    await click(ev, "#setBtn");
    const row = '#s-gates [data-gate-row="checkpoint"]';
    await waitFor(`Boolean(document.querySelector(${J(row)}))`, "checkpoint row");
    assert.equal(await ev(`Boolean(document.querySelector('${row} [data-gate-match]'))`), true);
    const attempt = async (scope: string) => {
      await click(ev, `${row} [data-gate-${scope}]`);
      await click(ev, "#confirmOk");
      return ev(`window.__sent.filter((m)=>m.type===${J(scope === "tab" ? "setTabGateOverride" : "setGlobalGateDefault")}).at(-1)`);
    };
    const first = await attempt("tab");
    assert.ok(first?.requestId, "tab gate request FOUND");
    await deliver(ev, { type: "error", action: first.type, requestId: first.requestId, message: "Wait for the running work before changing gates." });
    const second = await attempt("global");
    assert.ok(second?.requestId, "global gate request FOUND");
    assert.equal(await ev(`document.querySelector(${J(row)}).textContent.includes("Not changed:")`), false, "new attempt clears the earlier refusal");
    await deliver(ev, { type: "error", action: second.type, requestId: second.requestId, message: "Wait for the running work before changing gates." });
    assert.equal(await ev(`document.querySelector(${J(row)}).querySelectorAll('[data-gate-status="failed"]').length`), 1);
    await deliverState(ev, discovered, `state.projects[0].tabs[0].derived.leaderTurnActive=false;state.projects[0].tabs[0].workflowGates.overrides={checkpoint:true}`);
    assert.equal(await ev(`document.querySelector(${J(row)}).textContent.includes("Not changed:")`), false, "refusal clears as soon as work ends");
    const third = await attempt("tab");
    await deliver(ev, { type: "workflowGates", requestId: third.requestId, tabId: fixed.id });
    const shown = await ev(`document.querySelector(${J(row)}).textContent`);
    console.log("A5c saved gate row:", shown);
    assert.doesNotMatch(shown, /Not changed:/);
    assert.match(shown, /its own setting/);
  }, { fixture: "fixed" });
});

test("A5c unknown runs need the owner, Abandon follows server eligibility, Continue waits while Leader replies and changes to told", { timeout: editorTestMs(90000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, discovered, fixed }) => {
    const run = { runId: "unknown-a5c", tabId: fixed.id, taskId: null, planVersion: 0, role: "planner", status: "interrupted", processEnded: false, receiptExists: false, stuck: true, canAbandon: false };
    const item = { runId: "finished-a5c", tabId: fixed.id, taskId: null, planVersion: 0, role: "planner", status: "done", delivery: "waiting", leaderInstanceId: "leader-a5c" };
    const state = (busy: boolean, extra = "") => `const tab=state.projects[0].tabs[0];tab.fixedTask=null;tab.recoveryRuns=${J([run])};tab.leaderContinuations=${J([item])};tab.derived.leaderTurnActive=${busy};${extra}`;
    await deliverState(ev, discovered, state(true));
    const button = '#fixedView [data-fct-continue="finished-a5c"]';
    assert.equal(await ev(`document.querySelector(${J(button)}).disabled`), true);
    const busy = await ev(`document.querySelector('[data-fct-card="continue"]').textContent`);
    console.log("A5c busy Continue:", busy);
    assert.match(busy, /The Leader is replying. Wait before continuing/);
    await click(ev, "#inboxBtn");
    let needs = await ev(`({count:document.querySelector('#inboxN').textContent, rows:[...document.querySelectorAll('[data-recovery-attention]')].map((r)=>r.dataset.recoveryAttention)})`);
    console.log("A5c Needs you:", JSON.stringify(needs));
    assert.deepEqual(needs, { count: "1", rows: [run.runId] });
    await deliverState(ev, discovered, state(true, `state.launchSafety.uncertain=[{runId:${J(run.runId)},seatKey:${J(`${fixed.id}.planner`)}}]`));
    assert.equal(await ev(`document.querySelector('#inboxN').textContent`), "1", "one unknown run is counted once across recovery and launch safety");
    await click(ev, "#inboxBtn");
    assert.equal(await ev(`document.querySelectorAll('[data-fct-recover="abandon"]').length`), 0);
    await deliverState(ev, discovered, state(false, 'tab.recoveryRuns[0].receiptExists=true;tab.recoveryRuns[0].processEnded=true;'));
    assert.equal(await ev(`document.querySelectorAll('[data-fct-recover="abandon"]').length`), 0, "a receipt alone does not grant Abandon");
    await deliverState(ev, discovered, state(false, 'tab.recoveryRuns[0].ownerReleased=true;'));
    assert.equal(await ev(`document.querySelector('#inboxN').textContent`), "1", "released unknown still needs you");
    await click(ev, button);
    const sent = await ev(`window.__sent.filter((m)=>m.type==='continue_leader').at(-1)`);
    assert.ok(sent?.requestId, "real Continue request FOUND");
    await deliver(ev, { type: "leaderContinuation", requestId: sent.requestId, tabId: fixed.id });
    const title = await ev(`document.querySelector('[data-fct-card="continue"] h3').textContent`);
    console.log("A5c told heading:", title);
    assert.equal(title, "Run finished, the Leader was told");
  }, { fixture: "fixed" });
});

test("A5c reconnect restores the selected tab with either key; narrow banners leave the selected tab and status visible; saved Planner history is truthful", { timeout: editorTestMs(120000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, page, discovered, secondFixed, waitFor }) => {
    const id = secondFixed!.id;
    await deliverState(ev, discovered);
    await click(ev, `#tabs [data-tab-id="${id}"]`);
    await waitFor(`document.querySelector('#tabs [aria-selected="true"]').dataset.tabId===${J(id)}`, "second tab selected");
    await page("Emulation.setDeviceMetricsOverride", { width: 700, height: 800, deviceScaleFactor: 1, mobile: false });
    for (const key of ["same", "new"]) {
      await ev(`window.__socket.close();window.__ccSeed.selectedTabId=window.__ccSeed.projects[0].tabs[0].id;true`);
      await delay(80);
      const layout = await ev(`(()=>{const r=(s)=>{const b=document.querySelector(s).getBoundingClientRect();return {top:b.top,bottom:b.bottom,left:b.left,right:b.right,width:b.width}};return {banner:r('#conn'),tabs:r('#tabs'),selected:r('#tabs [aria-selected="true"]'),pill:r('#statusBtn .pill')}})()`);
      console.log("A5c 700px disconnected layout:", JSON.stringify(layout));
      assert.ok(layout.banner.bottom <= layout.tabs.top, "banner is above the tab strip");
      assert.ok(layout.selected.left >= layout.tabs.left - 1 && layout.selected.right <= layout.tabs.right + 1, "selected tab is in the visible strip");
      assert.ok(layout.pill.width >= 84, "status pill keeps a readable minimum width");
      if (key === "new") await ev(`window.cc.appKey=async()=>"1234";history.replaceState(null,"",location.pathname+"#key=1234");true`);
      await click(ev, "#conn [data-reconnect]");
      await waitFor(`document.querySelector('#conn').hidden&&document.querySelector('#tabs [aria-selected="true"]').dataset.tabId===${J(id)}`, `${key} key reconnect restores second tab`);
      console.log("A5c reconnect selected:", key, await ev(`document.querySelector('#tabs [aria-selected="true"]').dataset.tabId`));
    }
    await click(ev, '#crew [data-seat-open="planner"]');
    const key = `${id}.planner`;
    await deliver(ev, { type: "historyList", seatKey: key, runs: [{ timestamp: 1795020000000, outcome: { status: "done", exitCode: 0 }, sizeBytes: 12 }] });
    const shown = await ev(`document.querySelector('#view').innerText`);
    console.log("A5c Planner with saved history:", shown);
    assert.match(shown, /1 saved run/);
    assert.doesNotMatch(shown, /None yet|No finished run yet/);
  }, { fixture: "fixed2" });
});
