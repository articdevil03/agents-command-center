// Fixed crew (Pack A, A5): owner recovery of a run the server still tracks (tab.recoveryRuns, server/main/task-execution-recovery.ts
// recoveryState), including a first Planner run that has no task yet and a run of a task that was archived. Every label comes from the server's
// facts: a run is called ended only when the server says so (processEnded, or a saved end receipt); everything else it cannot confirm stays
// "Unknown". The page sends only the server's own recovery messages (server/main/task-recovery-messages.ts) with the run's identity and the
// tab's current task identity; it never sends a process end, evidence or anything else the server must establish itself.
(() => {
  "use strict";
  const FC = (window.CC_FIXED_CREW = window.CC_FIXED_CREW ?? {});
  const MESSAGE = { recheck: "recheckTaskExecution", stop: "stopTaskExecution", abandon: "abandonTaskExecution", release: "releaseUnknownTaskExecution" };
  const PENDING = { recheck: "Rechecking…", stop: "Stopping…", abandon: "Abandoning…", release: "Releasing…" };
  const STATUS = { reserved: "Reserved", running: "Running", done: "Done", failed: "Failed", interrupted: "Interrupted" };
  const RELEASE_CONFIRM = "release may leave a process running and editing files"; // the server's exact confirmation text
  const REASON = { recheck: "Owner asked to recheck this run.", stop: "Owner asked to stop this run.", abandon: "Owner abandoned this confirmed-ended run.", release: "Owner released this run with its process end unknown." };

  FC.createProcessRecovery = (page) => {
    const pending = new Map(); // requestId -> { key, action, tabId, runId }
    const results = new Map(); // tabId|runId -> { status: "sending" | "done" | "failed" | "unknown", message }
    const keyOf = (tabId, runId) => `${tabId}|${runId}`;
    const inFlight = (key) => [...pending.values()].some((item) => item.key === key);
    const runsOf = (tab) => (Array.isArray(tab?.recoveryRuns) ? tab.recoveryRuns.filter((run) => run && typeof run.runId === "string") : []);
    let version = 0;

    // The process state in the server's words. Only processEnded or a saved end receipt says ended.
    function processState(run) {
      if (run.processEnded === true) return { text: "Process ended, confirmed by the server", tone: "ok", state: "ended" };
      if (run.receiptExists === true) return { text: "Process ended, the server saved an end receipt", tone: "ok", state: "ended" };
      if (run.ownerReleased === true) return { text: "Unknown, released by you. It may still be running and editing files.", tone: "bad", state: "unknown" };
      if (run.stuck === true) return { text: "Unknown: not confirmed ended", tone: "bad", state: "unknown" };
      return { text: "Running, tracked by this server", tone: "", state: "running" };
    }
    // The tab's current task as the server's expected identity: null for none, undefined when the task cannot be named now.
    function expectedOf(tab) {
      const summary = tab.fixedTask;
      if (!summary) return null;
      if (summary.blocked || typeof summary.taskId !== "string") return undefined;
      return { taskId: summary.taskId, planVersion: summary.planVersion, recordRevision: summary.detailRevision };
    }
    const ready = (tab) => page.connected() && page.state?.selectedTabId === tab.id && expectedOf(tab) !== undefined;
    function offered(tab, run) {
      const state = processState(run), released = window.CC_GATES?.processGatesOff(tab) ?? [];
      return { recheck: true, stop: state.state !== "ended", abandon: run.canAbandon === true,
        release: released.length > 0 && state.state !== "ended" && run.ownerReleased !== true };
    }

    function whose(tab, run, labelOf) {
      const role = labelOf(run.role);
      if (run.taskId === null) return `${role} · before the first task`;
      return run.taskId === tab.fixedTask?.taskId ? `${role} · this task` : `${role} · a finished task`;
    }
    // The card for this tab's tracked runs, or null when the server tracks none. node and card are task-view.js's own builders.
    function render(tab, kit) {
      prune(tab);
      if (!page.connected()) settleLost();
      const runs = runsOf(tab);
      if (!runs.length && !tab.recoveryUnavailable) return null;
      const unknown = runs.some((run) => processState(run).state === "unknown");
      const el = kit.card(unknown ? "stop" : "", unknown ? "A run's process end is unknown" : "Runs the server is tracking", "recovery");
      if (tab.recoveryUnavailable) el.append(kit.node("p", "fct-note warn", `Run recovery is unavailable: ${tab.recoveryUnavailable}`));
      if (!ready(tab)) el.append(kit.node("p", "fct-faint", !page.connected() ? "Not connected. Recovery waits for Command Center to reconnect."
        : expectedOf(tab) === undefined ? "This tab's task cannot be read now, so recovery waits." : "Select this tab to recover its runs."));
      for (const run of runs) el.append(runRow(tab, run, kit));
      return el;
    }
    function runRow(tab, run, kit) {
      const key = keyOf(tab.id, run.runId), state = processState(run), row = kit.node("div", "fct-recovery");
      row.dataset.fctRecoveryRun = run.runId; row.dataset.processState = state.state;
      const head = kit.node("div", "fct-aihead");
      head.append(kit.node("b", "", whose(tab, run, kit.labelOf)), kit.node("span", `fct-badge${state.tone === "bad" ? " fix" : ""}`, STATUS[run.status] ?? String(run.status)));
      const line = kit.node("p", `fct-rstate ${state.tone}`, state.text); line.dataset.fctProcess = state.state;
      row.append(head, line, kit.node("small", "fct-why", `Run ${run.runId}`));
      const acts = kit.node("div", "acts"), busy = inFlight(key), allow = offered(tab, run);
      const sending = busy ? [...pending.values()].find((item) => item.key === key)?.action : null;
      for (const [action, label, tone] of [["recheck", "Recheck", "btn sm"], ["stop", "Stop", "btn sm"], ["abandon", "Abandon", "btn sm"], ["release", "Release unknown state", "btn sm danger"]]) {
        if (!allow[action]) continue;
        const button = kit.button(sending === action ? PENDING[action] : label, tone, { fctRecover: action, fctRun: run.runId, fctKey: `recover-${action}-${run.runId}` });
        button.disabled = busy || !ready(tab);
        acts.append(button);
      }
      row.append(acts);
      const result = results.get(key);
      if (result) { const out = kit.node("p", "fct-status", result.message); out.dataset.status = result.status === "failed" || result.status === "unknown" ? "failed" : ""; out.dataset.fctRecoverStatus = result.status; row.append(out); }
      return row;
    }

    function send(tab, action, run, confirm) {
      const key = keyOf(tab.id, run.runId), expected = expectedOf(tab);
      if (action === "release" && confirm !== RELEASE_CONFIRM) return false;
      if (inFlight(key) || !ready(tab) || expected === undefined || !offered(tab, run)[action]) return false;
      const requestId = page.newRequestId();
      const message = { type: MESSAGE[action], requestId, tabId: tab.id, runId: run.runId, taskId: run.taskId, planVersion: run.planVersion, expected, reason: REASON[action], ...(action === "release" ? { confirm } : {}) };
      if (!page.send(message)) { results.set(key, { status: "failed", message: "Not sent: Command Center is not connected." }); version++; return true; }
      pending.set(requestId, { key, action, tabId: tab.id, runId: run.runId });
      results.set(key, { status: "sending", message: PENDING[action] });
      version++;
      return true;
    }
    // A click: the run is read again from the server's current state; Stop, Abandon and Release ask first.
    function act(tab, action, runId, opener, rerender) {
      const find = () => runsOf(page.findTab(tab.id)).find((item) => item.runId === runId);
      const run = find();
      if (!run || !MESSAGE[action] || inFlight(keyOf(tab.id, runId))) return;
      const go = (typed) => { const live = page.findTab(tab.id), now = find(); if (live && now && send(live, action, now, typed)) rerender(); };
      if (action === "recheck") { go(); return; }
      if (action === "stop") page.confirmAction({ title: "Stop this run?", body: "Command Center stops the run's tracked process tree. It says the run ended only if it can confirm the whole tree ended.", ok: "Stop", danger: true }, () => go(), opener);
      else if (action === "abandon") page.confirmAction({ title: "Abandon this run's result?", body: "The server confirmed this run ended. Abandon records failure and discards this unused result, even if the run succeeded. Nothing is approved or accepted.", ok: "Abandon", danger: true }, () => go(), opener);
      else {
        const off = (window.CC_GATES?.processGatesOff(page.findTab(tab.id)) ?? []).map((id) => window.CC_GATES.titleOf(window.CC_GATES.catalogOf(page.findTab(tab.id), page.state), id));
        page.confirmAction({ title: "Release this run with its state unknown?", body: `Nobody confirmed this run ended. Releasing lets work go on while it stays unknown: ${RELEASE_CONFIRM}. Offered because ${off.join(" and ")} is OFF.`, ok: "Release", danger: true, phrase: RELEASE_CONFIRM }, (typed) => go(typed), opener);
      }
    }

    function resultText(action, result) {
      if (action === "abandon") return result?.abandoned === true ? "Abandoned. Its result was not used." : "The server did not say the run was abandoned.";
      if (action === "release") return "Released with its process end unknown. It may still be running and editing files.";
      if (result?.state === "confirmed-ended") return "Confirmed ended. The server saved an end receipt.";
      if (result?.state === "running") return `Still running: ${String(result.reason ?? "")}`;
      return `Unknown: ${String(result?.reason ?? "the server's answer could not be read")}`;
    }
    function settleLost() {
      for (const [requestId, item] of pending) {
        pending.delete(requestId);
        results.set(item.key, { status: "unknown", message: "Not confirmed: the connection dropped. Recheck after Command Center reconnects." });
        version++;
      }
    }
    // A run the server no longer tracks takes its result line with it.
    function prune(tab) {
      const live = new Set(runsOf(tab).map((run) => keyOf(tab.id, run.runId)));
      for (const key of results.keys()) if (key.startsWith(`${tab.id}|`) && !live.has(key) && !inFlight(key)) { results.delete(key); version++; }
    }
    // true: a reply or refusal this card asked for.
    function onMessage(message) {
      const mine = typeof message.requestId === "string" ? pending.get(message.requestId) : null;
      if (!mine || message.tabId !== mine.tabId) return false;
      if (message.type === "taskRecoveryResult" && message.runId === mine.runId) results.set(mine.key, { status: "done", message: resultText(mine.action, message.result) });
      else if (message.type === "error" && message.action === MESSAGE[mine.action]) results.set(mine.key, { status: "failed", message: `Not done: ${String(message.message || "the server refused it")}` });
      else return false;
      pending.delete(message.requestId); version++;
      return true;
    }
    return { render, act, onMessage, disconnected: settleLost, signature: () => version };
  };
})();
