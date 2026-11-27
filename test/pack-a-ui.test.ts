import test from "node:test";
import assert from "node:assert/strict";
import { editorTestMs, J, withPage, skipped, click, deliver, deliverState, delay, type Page } from "./pack18-editor-harness.ts";
import { archiveFixture } from "./pack18-editor-task-fixture.ts";
import { count, read, listReply, detailReply } from "./fixed-crew-task-archives-helpers.ts";

// Pack A, A5: the minimum visible controls on the REAL page in a real headless Chrome. States are the real server's own (harness fixtures),
// changed only where a test needs a fact the server would send; replies are delivered over the fake socket, so every message the page sends
// is recorded exactly. Fakes sit only at the socket and at fetch (the key check). Every scan prints what it matched and fails on nothing found.

const GATE_TYPES = ["getWorkflowGates", "setGlobalGateDefault", "setTabGateOverride", "retryGatePolicy"];
const RECOVERY_TYPES = ["recheckTaskExecution", "stopTaskExecution", "reconcileTaskExecution", "abandonTaskExecution", "releaseUnknownTaskExecution"];
const RELEASE = "release may leave a process running and editing files";
async function sentSince(ev: Page["ev"], from: number, types: string[], label: string): Promise<any[]> {
  const sent = (await ev(`window.__sent.slice(${from})`)).filter((message: any) => types.includes(message.type));
  console.log(`PAUI ${label}: ${JSON.stringify(sent)}`);
  return sent;
}
const tabOf = (id: string, change: string) => `{const tab=state.projects[0].tabs.find((t)=>t.id===${J(id)});${change}}`;
const forceClick = (ev: Page["ev"], selector: string): Promise<boolean> => ev(`(()=>{const b=document.querySelector(${J(selector)});if(!b)return false;b.dispatchEvent(new MouseEvent("click",{bubbles:true}));b.disabled=false;b.click();return true})()`);
const confirmOpen = (ev: Page["ev"]): Promise<{ open: boolean; title: string; body: string }> => ev(`({open:!document.querySelector("#confirmModal").hidden,title:document.querySelector("#confirmTitle").textContent,body:document.querySelector("#confirmBody").textContent})`);
// A real mouse press or release at the centre of an element (DevTools input), so pointer and click events are the browser's own.
async function mouse(page: Page["page"], ev: Page["ev"], selector: string, type: "mousePressed" | "mouseReleased"): Promise<void> {
  const at = await ev(`(()=>{const r=document.querySelector(${J(selector)})?.getBoundingClientRect();return r&&r.width?{x:r.left+r.width/2,y:r.top+r.height/2}:null})()`);
  assert.ok(at, `${selector} was FOUND on screen`);
  await page("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1, pointerType: "mouse" });
}

test("PAUI gates: Settings shows every catalog gate, OFF needs the exact consequence, Cancel sends nothing, the selected tab and its own value are sent, ON needs no warning, refusals show, OFF badges in the task panel and Needs you", { timeout: editorTestMs(120_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, waitFor, discovered, fixed, secondFixed }) => {
    const second = secondFixed!.id, catalog = discovered.projects[0].tabs.find((tab: any) => tab.id === second).workflowGates.catalog;
    assert.ok(catalog.length >= 20, `control: the server sent its gate catalog (${catalog.length} gates)`);
    const plan = catalog.find((gate: any) => gate.id === "plan-required"), scope = catalog.find((gate: any) => gate.id === "scope-approval");
    // The page selects the SECOND tab, so a change sent for the first tab (or for whatever tab is first in the list) is caught.
    await ev(`window.__ccSeed.selectedTabId=${J(second)};true`);
    await deliverState(ev, discovered);
    await click(ev, "#setBtn");
    await waitFor(`Boolean(document.querySelector("#setModal:not([hidden]) #s-gates"))`, "Settings, Gates");
    const rows: string[] = await ev(`[...document.querySelectorAll("#s-gates [data-gate-row]")].map((r)=>r.dataset.gateRow)`);
    console.log(`PAUI gate rows: ${rows.join(",")}`);
    assert.deepEqual(rows, catalog.map((gate: any) => gate.id), "every catalog gate has its own row, in catalog order");
    assert.ok(await ev(`Boolean(document.querySelector('#setNav [data-settings-section="gates"]'))`), "Gates is in the Settings navigation");
    assert.match(await ev(`document.querySelector("#s-gates h3").textContent`), /Gates · Example project \/ Second/, "the section names the tab the page selected");
    assert.equal(await ev(`document.querySelector('#s-gates [data-gate-state="plan-required"]').textContent`), "This tab: inherits global ON.");

    // OFF: the dialog shows the gate's exact OFF consequence. Cancel changes nothing and sends nothing.
    let from = await count(ev);
    await click(ev, '#s-gates [data-gate-global="plan-required"]');
    await waitFor(`!document.querySelector("#confirmModal").hidden`, "the OFF confirmation");
    let dialog = await confirmOpen(ev);
    console.log(`PAUI OFF dialog: ${JSON.stringify(dialog)}`);
    assert.ok(dialog.body.includes(plan.offConsequence), "the dialog shows the catalog's exact OFF consequence");
    await click(ev, "#confirmCancel");
    await waitFor(`document.querySelector("#confirmModal").hidden`, "the dialog closed");
    assert.deepEqual(await sentSince(ev, from, GATE_TYPES, "after Cancel"), [], "Cancel sends nothing");
    assert.equal(await ev(`document.querySelector('#s-gates [data-gate-global="plan-required"]').getAttribute("aria-checked")`), "true", "Cancel leaves the switch ON");

    // Confirm sends exactly one change, for the selected tab and the server's revision, with the exact consequence.
    from = await count(ev);
    await click(ev, '#s-gates [data-gate-global="plan-required"]');
    await waitFor(`!document.querySelector("#confirmModal").hidden`, "the OFF confirmation again");
    await click(ev, "#confirmOk");
    let sent = await sentSince(ev, from, GATE_TYPES, "global OFF");
    assert.equal(sent.length, 1, "exactly one gate change");
    const revision = discovered.projects[0].tabs.find((tab: any) => tab.id === second).workflowGates.revision;
    assert.deepEqual({ ...sent[0], requestId: undefined }, { type: "setGlobalGateDefault", requestId: undefined, tabId: second, revision, gateId: "plan-required", enabled: false, confirmation: { confirmed: true, consequence: plan.offConsequence } });
    assert.ok(await ev(`document.querySelector('#s-gates [data-gate-global="plan-required"]').disabled`), "the switch waits for the reply");
    assert.equal(await forceClick(ev, '#s-gates [data-gate-global="plan-required"]'), true);
    assert.equal(await ev(`document.querySelector("#confirmModal").hidden`), true, "a forced click on a waiting switch opens nothing");
    // The server refuses while work runs: its words are shown, nothing is claimed.
    await deliver(ev, { type: "error", action: "setGlobalGateDefault", requestId: sent[0].requestId, tabId: second, message: "Wait for the running work before changing gates." });
    await waitFor(`/Not changed: Wait for the running work before changing gates\\./.test(document.querySelector('#s-gates [data-gate-row="plan-required"]').textContent)`, "the refusal in the row");

    // This tab, inheriting ON: the tab's own effective value is flipped and sent for the selected tab, with the task identity (none: null).
    from = await count(ev);
    await click(ev, '#s-gates [data-gate-tab="scope-approval"]');
    await waitFor(`!document.querySelector("#confirmModal").hidden`, "the tab OFF confirmation");
    dialog = await confirmOpen(ev);
    assert.ok(dialog.body.includes(scope.offConsequence) && dialog.body.includes("Second only"), `the tab dialog names its consequence and tab: ${dialog.body}`);
    await click(ev, "#confirmOk");
    sent = await sentSince(ev, from, GATE_TYPES, "tab OFF");
    assert.equal(sent.length, 1);
    assert.deepEqual({ ...sent[0], requestId: undefined }, { type: "setTabGateOverride", requestId: undefined, tabId: second, revision, gateId: "scope-approval", enabled: false, expected: null, confirmation: { confirmed: true, consequence: scope.offConsequence } });
    await deliver(ev, { type: "workflowGates", requestId: sent[0].requestId, tabId: second });

    // Global OFF and the tab inheriting it: the tab switch shows OFF and turning it ON sends true with no warning.
    from = await count(ev);
    await deliverState(ev, discovered, tabOf(second, `tab.workflowGates.defaults={"rough-first":false};tab.workflowGates.policy.gates["rough-first"]=false;tab.offGates=["rough-first"]`));
    assert.equal(await ev(`document.querySelector('#s-gates [data-gate-state="rough-first"]').textContent`), "This tab: inherits global OFF.");
    assert.ok(await ev(`Boolean(document.querySelector('#s-gates [data-gate-row="rough-first"] .gate-off'))`), "the row is marked OFF");
    await click(ev, '#s-gates [data-gate-tab="rough-first"]');
    assert.equal(await ev(`document.querySelector("#confirmModal").hidden`), true, "ON asks nothing");
    sent = await sentSince(ev, from, GATE_TYPES, "tab ON");
    assert.deepEqual(sent.map(({ requestId, ...rest }) => rest), [{ type: "setTabGateOverride", tabId: second, revision, gateId: "rough-first", enabled: true, expected: null }]);

    // Reset removes the override and asks no OFF confirmation, even when global is OFF.
    from = await count(ev);
    await deliverState(ev, discovered, tabOf(second, `tab.workflowGates.overrides={"visual-check":false};tab.workflowGates.policy.gates["visual-check"]=false;tab.offGates=["visual-check"]`));
    assert.equal(await ev(`document.querySelector('#s-gates [data-gate-state="visual-check"]').textContent`), "This tab: OFF, its own setting. Global is ON.");
    assert.equal(await ev(`document.querySelector('#s-gates [data-gate-match="visual-check"]').textContent`), "Reset to global");
    await click(ev, '#s-gates [data-gate-match="visual-check"]');
    sent = await sentSince(ev, from, GATE_TYPES, "reset to global");
    assert.deepEqual(sent.map(({ requestId, ...rest }) => rest), [{ type: "setTabGateOverride", tabId: second, revision, gateId: "visual-check", enabled: null, expected: null }]);
    await deliver(ev, { type: "workflowGates", requestId: sent[0].requestId, tabId: second });
    // The tab's own switch flips the TAB's value (OFF here), never the global one it would otherwise inherit (ON).
    from = await count(ev);
    await click(ev, '#s-gates [data-gate-tab="visual-check"]');
    assert.equal(await ev(`document.querySelector("#confirmModal").hidden`), true, "turning the tab's own OFF back ON asks nothing");
    sent = await sentSince(ev, from, GATE_TYPES, "tab own ON");
    assert.deepEqual(sent.map(({ requestId, ...rest }) => rest), [{ type: "setTabGateOverride", tabId: second, revision, gateId: "visual-check", enabled: true, expected: null }]);
    await deliver(ev, { type: "workflowGates", requestId: sent[0].requestId, tabId: second });

    from = await count(ev);
    await deliverState(ev, discovered, tabOf(second, `tab.workflowGates.defaults={"visual-check":false};tab.workflowGates.overrides={"visual-check":true};tab.workflowGates.policy.gates["visual-check"]=true`));
    await click(ev, '#s-gates [data-gate-match="visual-check"]');
    assert.equal(await ev(`document.querySelector("#confirmModal").hidden`), true, "reset inheriting OFF asks no confirmation");
    sent = await sentSince(ev, from, GATE_TYPES, "reset inheriting OFF");
    assert.deepEqual(sent.map(({ requestId, ...rest }) => rest), [{ type: "setTabGateOverride", tabId: second, revision, gateId: "visual-check", enabled: null, expected: null }]);
    await deliver(ev, { type: "workflowGates", requestId: sent[0].requestId, tabId: second });

    // A hold: unreadable gates lock every switch and offer Check again; a task policy mismatch offers Retry (retryGatePolicy).
    const reason = "Workflow gates unavailable: Unsupported workflow gates settings version";
    await deliverState(ev, discovered, tabOf(second, `tab.workflowGates.unavailable=true;tab.workflowGates.reason=${J(reason)}`));
    const held = await ev(`(()=>{const h=document.querySelector("#s-gates [data-gate-hold]"),s=[...document.querySelectorAll("#s-gates .switch")];return {hold:h?.dataset.gateHold??null,text:h?.textContent??"",switches:s.length,locked:s.every((b)=>b.disabled)}})()`);
    console.log(`PAUI hold: ${JSON.stringify(held)}`);
    assert.deepEqual([held.hold, held.locked], ["unavailable", true]);
    assert.ok(held.switches === catalog.length * 2 && held.text.includes(reason), "every switch is locked and the server's reason is shown");
    from = await count(ev);
    await click(ev, '#s-gates [data-gate-retry="read"]');
    sent = await sentSince(ev, from, GATE_TYPES, "check again");
    assert.deepEqual(sent.map(({ requestId, ...rest }) => rest), [{ type: "getWorkflowGates", tabId: second }]);
    await deliver(ev, { type: "workflowGates", requestId: sent[0].requestId, tabId: second, unavailable: true, reason });
    await waitFor(`/Still on hold: /.test(document.querySelector("#s-gates [data-gate-hold]").textContent)`, "the Check again answer");
    await deliverState(ev, discovered, tabOf(second, "tab.workflowGates.mismatch=true"));
    from = await count(ev);
    await click(ev, '#s-gates [data-gate-retry="policy"]');
    sent = await sentSince(ev, from, GATE_TYPES, "retry policy");
    assert.deepEqual(sent.map(({ requestId, ...rest }) => rest), [{ type: "retryGatePolicy", tabId: second, revision, expected: null }]);
    await deliver(ev, { type: "error", action: "retryGatePolicy", requestId: sent[0].requestId, tabId: second, message: "No task policy mismatch to retry." });
    await waitFor(`/Not changed: No task policy mismatch to retry\\./.test(document.querySelector("#s-gates [data-gate-hold]").textContent)`, "the Retry refusal");
    await click(ev, "#setModal [data-close]");

    // OFF badges: the task panel and Needs you show each OFF gate of the tab, by the catalog's title.
    await deliverState(ev, discovered, tabOf(second, `tab.offGates=["plan-required","rough-first"]`));
    const badges: string[] = await ev(`[...document.querySelectorAll("#fixedView [data-gate-off]")].map((b)=>b.textContent)`);
    console.log(`PAUI task panel badges: ${JSON.stringify(badges)}`);
    assert.deepEqual(badges, ["OFF · Plan required", "OFF · Rough first"]);
    await click(ev, "#inboxBtn");
    await waitFor(`!document.querySelector("#inboxPop").hidden`, "Needs you");
    const inbox = await ev(`[...document.querySelectorAll('#inboxPop [data-gate-offs] [data-gate-off]')].map((b)=>b.closest("[data-gate-offs]").dataset.gateOffs+":"+b.textContent)`);
    console.log(`PAUI Needs you badges: ${JSON.stringify(inbox)}`);
    assert.deepEqual(inbox, [`${second}:OFF · Plan required`, `${second}:OFF · Rough first`], "Needs you lists the OFF gates of the tab that has them, and no other tab");
    assert.equal(await ev(`document.querySelector("#inboxN").hidden`), true, "an OFF gate is not counted as something that needs you");
    assert.equal(fixed.id !== second, true);
  }, { fixture: "fixed2" });
});

test("PAUI archive: a finished task with saved skips shows Finished with gates off and each skip as recorded, with no approval wording", { timeout: editorTestMs(90_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, waitFor, discovered, fixed, work }) => {
    await deliverState(ev, discovered);
    const from = await count(ev);
    await click(ev, '#fixedView [data-fct-arch="open"]');
    const list = await read(ev, waitFor, from, "listFixedTaskArchives");
    await deliver(ev, listReply(list, [{ id: "finished-001", kind: "task", scope: "Skipped review task", completedAt: "2026-11-18T10:00:00.000Z" }], null));
    await click(ev, '#fixedView [data-fct-arch="row"][data-fct-arch-id="finished-001"]');
    const open = await read(ev, waitFor, from, "getFixedTaskArchive");
    const archive = archiveFixture(work, fixed.id, "finished-001", { scope: "Skipped review task" });
    archive.task.gateSkips = [["ordinary-review", "A fresh accepted ordinary review is required."], ["required-checks", "Required current checks are missing."], ["completed-shipping", "Approved shipping is unfinished."]]
      .map(([gateId, what]) => ({ gateId, what, operation: "complete", taskId: "finished-001", taskRevision: 11, revision: "e".repeat(64), policyRevision: 2, time: "2026-11-18T09:58:00.000Z" }));
    archive.task.finishedWithGatesOff = true;
    await deliver(ev, detailReply(open, archive));
    await waitFor(`Boolean(document.querySelector("#fixedView [data-gate-skips]"))`, "the skips section");
    const shown = await ev(`(()=>{const s=document.querySelector("#fixedView [data-gate-skips]");return {text:s.innerText,skips:[...s.querySelectorAll("[data-gate-skip]")].map((e)=>e.dataset.gateSkip)}})()`);
    console.log(`PAUI archive skips: ${JSON.stringify(shown)}`);
    assert.deepEqual(shown.skips, ["ordinary-review", "required-checks", "completed-shipping"]);
    assert.match(shown.text, /Finished with gates off/);
    assert.match(shown.text, /Ordinary review[\s\S]*Skipped once: complete[\s\S]*Skipped check: A fresh accepted ordinary review is required\./);
    assert.match(shown.text, /Skipped check: Required current checks are missing\./);
    assert.match(shown.text, /Skipped check: Approved shipping is unfinished\./);
    assert.doesNotMatch(shown.text, /Requirement:|Each line is a requirement/);
    assert.doesNotMatch(shown.text.replace("No approval, check, review or process end was recorded for it.", "").replace("Approved shipping is unfinished.", ""), /approved|verified|passed|reviewed/i, "nothing claims the skipped check was met");
  }, { fixture: "fixed" });
});

test("PAUI recovery and Continue: a first Planner run with no task is recoverable, unknown is never called ended, each action sends once with the server's identity, release needs the OFF gate and the typed warning, Continue shows before a first task and sends once", { timeout: editorTestMs(120_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, waitFor, discovered, fixed }) => {
    const run = { runId: "run-planner-1", tabId: fixed.id, taskId: null, planVersion: 0, role: "planner", status: "interrupted", processEnded: false, receiptExists: false, ownerReleased: false, waitingForLeader: false, stuck: true };
    await deliverState(ev, discovered, tabOf(fixed.id, `tab.fixedTask=null;tab.recoveryRuns=${J([run])}`));
    const row = () => ev(`(()=>{const r=document.querySelector('#fixedView [data-fct-recovery-run="run-planner-1"]');return r?{state:r.dataset.processState,line:r.querySelector("[data-fct-process]").textContent,buttons:[...r.querySelectorAll("[data-fct-recover]")].map((b)=>b.dataset.fctRecover+(b.disabled?":off":"")+":"+b.textContent),status:r.querySelector("[data-fct-recover-status]")?.textContent??""}:null})()`);
    let shown = await row();
    console.log(`PAUI unknown run: ${JSON.stringify(shown)}`);
    assert.ok(shown, "the first Planner run (no task) has its recovery row");
    assert.equal(shown.state, "unknown");
    assert.match(shown.line, /^Unknown/);
    assert.deepEqual(shown.buttons, ["recheck:Recheck", "stop:Stop"], "no Abandon without an end receipt, no Release with the process gates ON");

    let from = await count(ev);
    await click(ev, '#fixedView [data-fct-recover="recheck"]');
    let sent = await sentSince(ev, from, RECOVERY_TYPES, "recheck");
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(sent[0]).sort(), ["expected", "planVersion", "reason", "requestId", "runId", "tabId", "taskId", "type"], "only the contract's keys: no process end or evidence from the page");
    assert.deepEqual({ ...sent[0], requestId: undefined, reason: undefined }, { type: "recheckTaskExecution", requestId: undefined, tabId: fixed.id, runId: "run-planner-1", taskId: null, planVersion: 0, expected: null, reason: undefined });
    shown = await row();
    assert.ok(shown.buttons.every((button: string) => button.includes(":off")) && shown.buttons[0].endsWith("Rechecking…"), `in flight: ${JSON.stringify(shown.buttons)}`);
    await forceClick(ev, '#fixedView [data-fct-recover="recheck"]');
    assert.equal((await sentSince(ev, from, RECOVERY_TYPES, "after a forced second click")).length, 1, "a second press while waiting sends nothing");
    await deliver(ev, { type: "taskRecoveryResult", requestId: sent[0].requestId, tabId: fixed.id, runId: "run-planner-1", result: { state: "unknown", reason: "No unique run-bound process record is available." } });
    shown = await row();
    assert.equal(shown.status, "Unknown: No unique run-bound process record is available.");
    assert.equal(shown.state, "unknown", "an unknown answer leaves the run unknown");

    // The server saved an end receipt: ended (in its words) and Abandon is offered, behind a confirmation.
    await deliverState(ev, discovered, tabOf(fixed.id, `tab.fixedTask=null;tab.recoveryRuns=${J([{ ...run, receiptExists: true, canAbandon: true }])}`));
    shown = await row();
    assert.deepEqual([shown.state, shown.buttons.map((b: string) => b.split(":")[0])], ["ended", ["recheck", "abandon"]]);
    from = await count(ev);
    await click(ev, '#fixedView [data-fct-recover="abandon"]');
    await waitFor(`!document.querySelector("#confirmModal").hidden`, "the Abandon confirmation");
    await click(ev, "#confirmOk");
    sent = await sentSince(ev, from, RECOVERY_TYPES, "abandon");
    assert.deepEqual(sent.map((m) => [m.type, m.runId, m.taskId, m.planVersion, m.expected]), [["abandonTaskExecution", "run-planner-1", null, 0, null]]);
    await deliver(ev, { type: "error", action: "abandonTaskExecution", requestId: sent[0].requestId, tabId: fixed.id, message: "A matching durable tree-end receipt is required." });
    assert.equal((await row()).status, "Not done: A matching durable tree-end receipt is required.");

    // Release: only with a process gate OFF, behind the server's exact typed warning.
    await deliverState(ev, discovered, tabOf(fixed.id, `tab.fixedTask=null;tab.offGates=["settled-executions"];tab.recoveryRuns=${J([run])}`));
    shown = await row();
    assert.deepEqual(shown.buttons.map((b: string) => b.split(":")[0]), ["recheck", "stop", "release"]);
    from = await count(ev);
    await click(ev, '#fixedView [data-fct-recover="release"]');
    await waitFor(`!document.querySelector("#confirmModal").hidden`, "the Release warning");
    assert.ok((await confirmOpen(ev)).body.includes(RELEASE), "the warning carries the server's exact text");
    await click(ev, "#confirmOk");
    assert.deepEqual(await sentSince(ev, from, RECOVERY_TYPES, "release without the phrase"), [], "nothing is sent before the phrase is typed");
    await ev(`(()=>{const i=document.querySelector("#confirmPhrase");i.value=${J(RELEASE)};i.dispatchEvent(new Event("input",{bubbles:true}));return true})()`);
    await click(ev, "#confirmOk");
    sent = await sentSince(ev, from, RECOVERY_TYPES, "release");
    assert.deepEqual(sent.map((m) => [m.type, m.confirm]), [["releaseUnknownTaskExecution", RELEASE]]);
    await deliver(ev, { type: "taskRecoveryResult", requestId: sent[0].requestId, tabId: fixed.id, runId: "run-planner-1", result: { processEnded: false } });
    await deliverState(ev, discovered, tabOf(fixed.id, `tab.fixedTask=null;tab.offGates=["settled-executions"];tab.recoveryRuns=${J([{ ...run, ownerReleased: true }])}`));
    shown = await row();
    assert.equal(shown.state, "unknown", "a released run stays visibly unknown");
    assert.match(shown.line, /^Unknown, released by you/);

    // Continue: a finished first Planner run (no task yet) shows its card; one press sends once; a second press sends nothing.
    const item = { runId: "run-planner-2", tabId: fixed.id, taskId: null, planVersion: 0, role: "planner", status: "done", message: "Run finished, waiting for the Leader", leaderInstanceId: "leader-instance-1", delivery: "waiting" };
    await deliverState(ev, discovered, tabOf(fixed.id, `tab.fixedTask=null;tab.recoveryRuns=[];tab.leaderContinuations=${J([item])}`));
    const card = () => ev(`(()=>{const c=document.querySelector('#fixedView [data-fct-card="continue"]');const b=c?.querySelector('[data-fct-continue="run-planner-2"]');return c?{title:c.querySelector("h3").textContent,button:b?b.textContent+(b.disabled?":off":""):null,status:c.querySelector("[data-fct-continue-status]")?.textContent??"",text:c.innerText}:null})()`);
    let shownCard = await card();
    console.log(`PAUI continue card: ${JSON.stringify(shownCard)}`);
    assert.ok(shownCard, "the Continue card shows before a first task exists");
    assert.deepEqual([shownCard.title, shownCard.button], ["Run finished, waiting for the Leader", "Continue"]);
    from = await count(ev);
    await click(ev, '#fixedView [data-fct-continue="run-planner-2"]');
    sent = await sentSince(ev, from, ["continue_leader"], "continue");
    assert.equal(sent.length, 1);
    assert.deepEqual({ ...sent[0], requestId: undefined }, { type: "continue_leader", requestId: undefined, tabId: fixed.id, runId: "run-planner-2", taskId: null, planVersion: 0, leaderInstanceId: "leader-instance-1" });
    assert.equal((await card()).button, "Telling the Leader…:off");
    await forceClick(ev, '#fixedView [data-fct-continue="run-planner-2"]');
    assert.equal((await sentSince(ev, from, ["continue_leader"], "after a forced second press")).length, 1, "a second press sends nothing");
    await deliver(ev, { type: "leaderContinuation", requestId: sent[0].requestId, tabId: fixed.id, ignored: false });
    shownCard = await card();
    assert.equal(shownCard.status, "The Leader was told. Continue did not accept the report or start work.");
    assert.doesNotMatch(shownCard.text, /started|approved|accepted the report/i, "Continue never claims work started or a report was accepted");
    await forceClick(ev, '#fixedView [data-fct-continue="run-planner-2"]');
    assert.equal((await sentSince(ev, from, ["continue_leader"], "after delivery")).length, 1, "nothing is sent again after delivery");
  }, { fixture: "fixed" });
});

test("PAUI browser key, approval gesture and F-25: a failed socket keeps the key, a refused key shows the reopen instruction and no key, a replaced approval ignores a stale press, the sound popover opens from the Planner card with no page error", { timeout: editorTestMs(120_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, waitFor, page, discovered, fixed }) => {
    await deliverState(ev, discovered);
    // F-25: open the Planner's card from the crew rail and its work view, then the speaker, with real mouse input. Errors are captured by the harness.
    for (const opener of ['#crew [data-seat-pic="planner"]', '#crew [data-seat-open="planner"]', '#crew [data-seat-pic="planner"]']) {
      await mouse(page, ev, opener, "mousePressed"); await mouse(page, ev, opener, "mouseReleased");
      await delay(120);
      await mouse(page, ev, "#soundBtn", "mousePressed"); await mouse(page, ev, "#soundBtn", "mouseReleased");
      await waitFor(`!document.querySelector("#soundPop").hidden`, `the sound popover after ${opener}`);
      await mouse(page, ev, "#soundBtn", "mousePressed"); await mouse(page, ev, "#soundBtn", "mouseReleased");
      await delay(120);
    }
    console.log(`PAUI F-25 page errors after 3 tries: ${JSON.stringify(await ev("window.__ccErrors"))}`);
    assert.deepEqual(await ev("window.__ccErrors"), [], "F-25: no page error from the sound popover");
    await ev(`(()=>{document.querySelector('#crew [data-seat-open="leader"]').click();return true})()`);

    // A replaced approval: a press that began on approval A, released after B replaced it and settled, answers nothing.
    const approval = (id: string, at: number) => ({ approvalId: id, tool: "Bash", summary: `npm test ${id}`, createdAt: at, askedBy: null });
    await deliverState(ev, discovered, tabOf(fixed.id, `tab.pendingApprovals=${J([approval("approval-a", 1)])}`));
    await waitFor(`document.querySelector("#approvalPanel").dataset.approvalId==="approval-a"&&!document.querySelector("#approvalAllow").disabled`, "approval A, settled");
    let from = await count(ev);
    await mouse(page, ev, "#approvalAllow", "mousePressed");
    await deliverState(ev, discovered, tabOf(fixed.id, `tab.pendingApprovals=${J([approval("approval-b", 2)])}`));
    await waitFor(`document.querySelector("#approvalPanel").dataset.approvalId==="approval-b"&&!document.querySelector("#approvalAllow").disabled`, "approval B, settled");
    await mouse(page, ev, "#approvalAllow", "mouseReleased");
    await delay(100);
    assert.deepEqual(await sentSince(ev, from, ["answerApproval"], "stale press"), [], "a press that began on a replaced approval answers nothing");
    await mouse(page, ev, "#approvalAllow", "mousePressed"); await mouse(page, ev, "#approvalAllow", "mouseReleased");
    const answered = await sentSince(ev, from, ["answerApproval"], "fresh press");
    assert.deepEqual(answered.map((m) => [m.approvalId, m.allow]), [["approval-b", true]], "control: a fresh press on the shown approval answers it once");
    await deliverState(ev, discovered, tabOf(fixed.id, "tab.pendingApprovals=[]"));

    // F-17: the browser-tab path. A socket that fails (server down) never clears the stored key and keeps retrying with it.
    const key: string = await ev(`(async()=>{const k=await window.cc.appKey();sessionStorage.setItem("cc-app-key",k);return k})()`);
    await ev(`(()=>{window.__realSocket=window.WebSocket;window.__keyUrls=[];window.__fetches=[];window.__removed=[];
      const remove=Storage.prototype.removeItem;Storage.prototype.removeItem=function(k){window.__removed.push(k);return remove.call(this,k)};
      window.__ccAppKey=window.cc.appKey;delete window.cc.appKey;window.__fetchMode="down";
      window.fetch=async(url)=>{window.__fetches.push(String(url));if(window.__fetchMode==="down")throw new TypeError("Failed to fetch");return {status:window.__fetchMode==="refused"?403:405}};
      class Refused{static OPEN=1;static CONNECTING=0;constructor(url){this.readyState=0;this.listeners=new Map();window.__keyUrls.push(url);setTimeout(()=>{this.readyState=3;this.emit("close",{})},0)}
        addEventListener(n,f){const l=this.listeners.get(n)||[];l.push(f);this.listeners.set(n,l)}emit(n,e){for(const f of this.listeners.get(n)||[])f(e)}send(){}close(){}}
      window.WebSocket=Refused;window.__socket.close();return true})()`);
    for (let attempt = 0; attempt < 3; attempt++) {
      await waitFor(`document.querySelector("#conn [data-reconnect]")&&window.__keyUrls.length>=${attempt}`, `disconnected, attempt ${attempt}`);
      await delay(60);
      await ev(`(()=>{document.querySelector("#conn [data-reconnect]").click();return true})()`);
    }
    await waitFor(`window.__keyUrls.length>=3&&window.__fetches.length>=3`, "three failed attempts, each checked");
    const down = await ev(`({urls:window.__keyUrls,fetches:window.__fetches,removed:window.__removed,stored:sessionStorage.getItem("cc-app-key")===${J(key)},banner:document.querySelector("#conn").dataset.conn,text:document.querySelector("#conn").innerText})`);
    console.log(`PAUI server down: ${JSON.stringify({ ...down, urls: down.urls.map((url: string) => url.replace(key, "<key>")) })}`);
    assert.ok(down.urls.length >= 3 && down.urls.every((url: string) => url.endsWith(`?key=${key}`)), "every retry carries the same key");
    assert.deepEqual([down.removed, down.stored], [[], true], "the stored key was never removed");
    assert.ok(down.fetches.every((url: string) => url === "/api/key-check"), "the only request is the key check");
    assert.notEqual(down.banner, "key-refused", "a server that is down is not called a refused key");
    assert.match(await ev(`document.querySelector("#statusBtn").textContent`), /Not connected.*Reconnecting/s);

    // A reachable server returns 405 for a valid key while the socket fails.
    await ev(`window.__fetchMode="ok";document.querySelector("#conn [data-reconnect]").click();true`);
    await delay(100);
    assert.notEqual(await ev(`document.querySelector("#conn").dataset.conn`), "key-refused", "405 never refuses a valid key");
    assert.equal(await ev(`sessionStorage.getItem("cc-app-key")===${J(key)}`), true);

    // The server is up and refuses the key: the reopen instruction shows, and no key appears anywhere on the page.
    await ev(`(()=>{window.__retryBefore403=document.querySelector("#conn [data-reconnect]");window.__fetchMode="refused";document.querySelector("#conn [data-reconnect]").click();return true})()`);
    await waitFor(`document.querySelector("#conn").dataset.conn==="key-refused"`, "the refused-key instruction");
    const refused = await ev(`({text:document.querySelector("#conn").innerText,body:document.body.innerText,html:document.querySelector("#conn").innerHTML})`);
    console.log(`PAUI key refused: ${refused.text}`);
    assert.match(refused.text, /did not accept this tab's key[\s\S]*Reopen the current local launch link/);
    const pill = await ev(`document.querySelector("#statusBtn").textContent`);
    console.log("A6 refused-key pill:", pill);
    assert.ok(pill.includes(refused.text), "status pill repeats the exact wrong-key banner wording");
    assert.match(pill, /Not connected/); assert.doesNotMatch(pill, /Reconnecting/);
    assert.equal(refused.body.includes(key) || refused.html.includes(key), false, "no key is displayed");
    assert.doesNotMatch(refused.text, /[0-9a-f]{32,}/i);

    assert.equal(await ev(`Boolean(document.querySelector("#conn [data-reconnect]"))`), false, "a refused key offers no Retry now");
    const attempts = await ev(`window.__keyUrls.length`);
    await ev(`window.__retryBefore403.click();true`);
    await delay(1300);
    assert.equal(await ev(`window.__keyUrls.length`), attempts, "403 stops socket retries");
    assert.equal(await ev(`window.__keyUrls.some((url)=>url.endsWith("?key="))`), false, "no empty-key socket");
    // Reopening a keyed launch link reconnects and removes the instruction.
    await ev(`(()=>{window.WebSocket=window.__realSocket;window.cc.appKey=window.__ccAppKey;window.__fetchMode="ok";location.hash="key="+${J(key)};return true})()`);
    await waitFor(`document.querySelector("#conn").hidden`, "reconnected");
    from = await count(ev);
    assert.equal(await ev(`document.querySelector("#conn").dataset.conn`), "on");
    assert.ok(from > 0);
  }, { fixture: "fixed" });
});
