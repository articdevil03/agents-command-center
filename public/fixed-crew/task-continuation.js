// Fixed crew (Pack A, A5): "Run finished, waiting for the Leader". The server lists every finished worker run nobody has handed to the Leader
// yet (tab.leaderContinuations, server/main/task-continuation.ts), including the first Planner run before any task exists. One Continue sends
// continue_leader with exactly the run, tab, task, plan version and Leader instance the server listed. Continue only tells the Leader the run
// finished: it never accepts a report, never approves anything and never starts work, and a second press is never sent.
(() => {
  "use strict";
  const FC = (window.CC_FIXED_CREW = window.CC_FIXED_CREW ?? {});
  const DELIVERY = {
    waiting: "Finished. The Leader has not been told yet.",
    "in-flight": "Telling the Leader…",
    delivered: "The Leader was told. It reads the report and decides the next step.",
    "no-leader": "Send the Leader a message to start its session; then Continue can tell it.",
  };
  const RUN = { done: "Finished", failed: "Failed" };

  FC.createTaskContinuation = (page) => {
    const pending = new Map(); // requestId -> { key, tabId, runId }
    const results = new Map(); // key -> { status: "sending" | "done" | "failed" | "unknown", message }
    const sent = new Set(); // keys already sent once for this Leader instance: never sent again from here
    const keyOf = (item) => `${item.tabId}|${item.runId}|${item.leaderInstanceId}`;
    const inFlight = (key) => [...pending.values()].some((item) => item.key === key);
    const itemsOf = (tab) => (Array.isArray(tab?.leaderContinuations) ? tab.leaderContinuations.filter((item) => item && typeof item.runId === "string" && item.tabId === tab.id) : []);
    let version = 0;
    const ready = (tab) => page.connected() && page.state?.selectedTabId === tab.id;
    const canSend = (tab, item) => ready(tab) && !tab.derived?.leaderTurnActive && item.delivery === "waiting" && typeof item.leaderInstanceId === "string" && !sent.has(keyOf(item)) && !inFlight(keyOf(item));

    // The card, or null when nothing waits for the Leader. kit holds task-view.js's own builders.
    function render(tab, kit) {
      if (!page.connected()) settleLost();
      const items = itemsOf(tab);
      if (!items.length) return null;
      const told = (item) => item.delivery === "delivered" || results.get(keyOf(item))?.status === "done";
      const title = items.every(told) ? "Run finished, the Leader was told" : items.some((item) => inFlight(keyOf(item)) || item.delivery === "in-flight") ? "Run finished, telling the Leader" : "Run finished, waiting for the Leader";
      const el = kit.card("", title, "continue");
      for (const item of items) {
        const key = keyOf(item), row = kit.node("div", "fct-recovery");
        row.dataset.fctContinueRun = item.runId; row.dataset.delivery = String(item.delivery);
        const head = kit.node("div", "fct-aihead");
        head.append(kit.node("b", "", `${kit.labelOf(item.role)}${item.taskId === null ? " · before the first task" : ""}`), kit.node("span", `fct-badge${item.status === "failed" ? " fix" : ""}`, RUN[item.status] ?? String(item.status)));
        row.append(head, kit.node("p", "fct-faint", told(item) ? DELIVERY.delivered : DELIVERY[item.delivery] ?? "The server did not say whether the Leader was told."), kit.node("small", "fct-why", `Run ${item.runId}`));
        const busy = inFlight(key), button = kit.button(busy ? "Telling the Leader…" : "Continue", "btn sm primary", { fctContinue: item.runId, fctKey: `continue-${item.runId}` });
        button.disabled = !canSend(tab, item);
        const acts = kit.node("div", "acts"); acts.append(button); row.append(acts);
        if (tab.derived?.leaderTurnActive && !told(item)) row.append(kit.node("p", "fct-faint", "The Leader is replying. Wait before continuing."));
        const result = results.get(key);
        if (result) { const out = kit.node("p", "fct-status", result.message); out.dataset.status = result.status === "failed" || result.status === "unknown" ? "failed" : ""; out.dataset.fctContinueStatus = result.status; row.append(out); }
        el.append(row);
      }
      el.append(kit.node("p", "fct-faint", "Continue only tells the Leader the run finished. It does not accept the report or start any work."));
      return el;
    }
    // One press, read again from the server's current list. A second press, or a press on a run the server no longer lists, sends nothing.
    function press(tab, runId) {
      const live = page.findTab(tab.id), item = itemsOf(live).find((entry) => entry.runId === runId);
      if (!live || !item || !canSend(live, item)) return false;
      const key = keyOf(item), requestId = page.newRequestId();
      sent.add(key);
      if (!page.send({ type: "continue_leader", requestId, tabId: item.tabId, runId: item.runId, taskId: item.taskId, planVersion: item.planVersion, leaderInstanceId: item.leaderInstanceId })) {
        sent.delete(key); results.set(key, { status: "failed", message: "Not sent: Command Center is not connected." }); version++; return true;
      }
      pending.set(requestId, { key, tabId: item.tabId, runId: item.runId });
      results.set(key, { status: "sending", message: "Telling the Leader…" });
      version++;
      return true;
    }
    function settleLost() {
      for (const [requestId, item] of pending) {
        pending.delete(requestId); sent.delete(item.key); // the server's own list decides after the reconnect; it ignores a repeat delivery
        results.set(item.key, { status: "unknown", message: "Not confirmed: the connection dropped. The list shows what the server knows after reconnecting." });
        version++;
      }
    }
    // true: a reply or refusal for a Continue this card sent. A refusal lets the owner try again; the server ignores a repeat delivery anyway.
    function onMessage(message) {
      const mine = typeof message.requestId === "string" ? pending.get(message.requestId) : null;
      if (!mine || message.tabId !== mine.tabId) return false;
      if (message.type === "leaderContinuation") {
        results.set(mine.key, { status: "done", message: message.ignored === true ? "Already told. Nothing was sent again." : "The Leader was told. Continue did not accept the report or start work." });
      } else if (message.type === "error" && message.action === "continue_leader") {
        sent.delete(mine.key);
        results.set(mine.key, { status: "failed", message: `Not told: ${String(message.message || "the server refused it")}` });
      } else return false;
      pending.delete(message.requestId); version++;
      return true;
    }
    return { render, press, onMessage, disconnected: settleLost, signature: () => version };
  };
})();
