// Workflow gates (Pack A, A5): Settings, Gates. Every switch shows the server's state for the tab the page really has selected (tab.workflowGates:
// catalog, defaults, the tab's own overrides, the effective policy and its revision) and sends only the server's own messages
// (server/main/task-gate-messages.ts). Switching a gate OFF first shows the gate's exact OFF consequence in the page's confirmation dialog; Cancel
// sends nothing. A switch never moves before the server says so: what it shows after a reply is the next state's. Created once by
// public/app/11-settings-render.js with the page's own helpers.
(() => {
  "use strict";
  const G = (window.CC_GATES = window.CC_GATES ?? {});
  const TYPES = ["getWorkflowGates", "setGlobalGateDefault", "setTabGateOverride", "retryGatePolicy"];

  G.createSettings = (page) => {
    const pending = new Map(); // requestId -> { key, type, tabId }
    const results = new Map(); // key -> { status: "sending" | "failed" | "unknown" | "info", message }
    const keyOf = (scope, tabId, gateId) => `${scope}|${tabId}|${gateId}`;
    const busy = (key) => [...pending.values()].some((item) => item.key === key);
    const esc = (value) => page.esc(value);

    // The tab Settings shows, and whether the server also has it selected (it refuses a change for any other tab).
    function selected() {
      const tab = page.currentTab();
      return tab?.fixedCrew ? { tab, chosen: page.state?.selectedTabId === tab.id } : null;
    }
    // The task the tab holds, as the server's expected identity: null for an empty tab, undefined when it cannot be named (held or unread).
    function expectedOf(tab) {
      const summary = tab.fixedTask;
      if (!summary) return null;
      if (summary.blocked || typeof summary.taskId !== "string") return undefined;
      return { taskId: summary.taskId, planVersion: summary.planVersion, recordRevision: summary.detailRevision };
    }
    function facts(tab, gate) {
      const gates = tab.workflowGates ?? {}, defaults = gates.defaults ?? {}, overrides = gates.overrides ?? {};
      const globalOn = defaults[gate.id] !== false, tabOn = gates.policy?.gates?.[gate.id] !== false;
      return { globalOn, tabOn, own: Object.hasOwn(overrides, gate.id) };
    }
    function stateLine(tab, gate) {
      const { globalOn, tabOn, own } = facts(tab, gate), on = (value) => (value ? "ON" : "OFF");
      if (own) return `This tab: ${on(tabOn)}, its own setting. Global is ${on(globalOn)}.`;
      if (tabOn !== globalOn) return `This tab: ${on(tabOn)}, saved with its current task. Global is now ${on(globalOn)}.`;
      return `This tab: inherits global ${on(globalOn)}.`;
    }
    function statusLine(tabId, gateId) {
      const lines = ["global", "tab"].map((scope) => results.get(keyOf(scope, tabId, gateId))).filter(Boolean);
      return lines.map((item) => `<small class="wrap gate-status" data-gate-status="${esc(item.status)}">${esc(item.message)}</small>`).join("");
    }
    function row(tab, gate, locked) {
      if (gate.id === "pass-audit" && tab.workflowGates?.historicalPassAudit) return `<div class="crow gate-row" data-gate-row="pass-audit"><div class="d"><b>${esc(gate.title)}</b><small class="wrap">Not used by this task (started before this gate existed)</small></div></div>`;
      const { globalOn, tabOn, own } = facts(tab, gate), tabLocked = locked || expectedOf(tab) === undefined;
      const sw = (scope, value, label, off) => `<button type="button" class="switch" role="switch" aria-checked="${String(value)}" aria-label="${esc(`${gate.title}: ${label}`)}" data-gate-${scope}="${esc(gate.id)}" data-focus-key="gate-${scope}-${esc(gate.id)}"${off || busy(keyOf(scope, tab.id, gate.id)) ? " disabled" : ""}></button>`;
      const match = own ? `<button type="button" class="btn sm" data-gate-match="${esc(gate.id)}" data-focus-key="gate-match-${esc(gate.id)}"${tabLocked || busy(keyOf("tab", tab.id, gate.id)) ? " disabled" : ""}>Reset to global</button>` : "";
      return `<div class="crow gate-row${tabOn ? "" : " off"}" data-gate-row="${esc(gate.id)}"><div class="d"><b>${esc(gate.title)}${tabOn ? ' <span class="gate-on">ON</span>' : ' <span class="gate-off">OFF</span>'}</b><small class="wrap gate-why" data-gate-why="${esc(gate.id)}">When OFF: ${esc(gate.offConsequence)}</small><small class="wrap" data-gate-state="${esc(gate.id)}">${esc(stateLine(tab, gate))}</small>${statusLine(tab.id, gate.id)}</div>`
        + `<div class="gate-ctl"><span class="gate-lbl">Global</span>${sw("global", globalOn, "global default", locked)}<span class="gate-lbl">This tab</span>${sw("tab", tabOn, "this tab", tabLocked)}${match}</div></div>`;
    }
    function hold(tab, gates) {
      const retry = results.get(keyOf("retry", tab.id, "*"));
      const note = retry ? `<small class="wrap gate-status" data-gate-status="${esc(retry.status)}">${esc(retry.message)}</small>` : "";
      const waiting = busy(keyOf("retry", tab.id, "*")) ? " disabled" : "";
      if (gates.unavailable) return `<div class="blk soft2 gate-hold" data-gate-hold="unavailable"><span>Gates are on hold: ${esc(gates.reason ?? "they could not be read")}. Nothing here changes until they can be read again.${note}</span><button type="button" class="btn sm" data-gate-retry="read" data-focus-key="gate-retry"${waiting}>Check again</button></div>`;
      if (gates.mismatch) return `<div class="blk soft2 gate-hold" data-gate-hold="mismatch"><span>This task's gates do not match the saved settings. Work that depends on them is held until they match.${note}</span><button type="button" class="btn sm" data-gate-retry="policy" data-focus-key="gate-retry"${waiting}>Retry</button></div>`;
      return "";
    }

    // Settings' Gates section for the shown fixed tab, or "" for a tab without a fixed crew.
    function section(tab) {
      const live = selected();
      if (!live || live.tab !== tab) return "";
      if (!page.connected()) settleLost();
      const gates = tab.workflowGates ?? null, catalog = G.catalogOf(tab, page.state);
      const locked = !page.connected() || !live.chosen || !gates || Boolean(gates.unavailable);
      const groups = [...new Set(catalog.map((gate) => gate.group))];
      const warnings = (gates?.warnings ?? []).map((text) => `<p class="settings-help gate-warn">${esc(text)}</p>`).join("");
      const notes = [!page.connected() ? "Not connected. Gates can change after Command Center reconnects." : "", !live.chosen ? "Select this tab to change its gates." : "",
        expectedOf(tab) === undefined ? "This tab's task cannot be read now, so its own gates cannot change." : ""].filter(Boolean);
      return `<section class="settings-section" id="s-gates" data-section="gates"><h3>Gates · ${esc(page.tabLabel(tab.id))}</h3>`
        + `<p class="settings-help">Each gate is a check the crew must pass before work moves on. All start ON. Switching one OFF lets work go on without that check; every skip is recorded on the task. Global sets every tab without its own setting. This tab sets ${esc(tab.name)} only.</p>`
        + `${gates ? hold(tab, gates) : '<div class="blk soft2 gate-hold" data-gate-hold="missing"><span>The server sent no gates for this tab.</span></div>'}${warnings}${notes.map((text) => `<p class="settings-help gate-note">${esc(text)}</p>`).join("")}`
        + groups.map((group) => `<div class="card gate-card" data-gate-group="${esc(group)}"><div class="gate-ghead">${esc(group)}</div>${catalog.filter((gate) => gate.group === group).map((gate) => row(tab, gate, locked)).join("")}</div>`).join("")
        + "</section>";
    }

    function clearGateResults(key) {
      const [, tabId, gateId] = key.split("|");
      for (const scope of ["tab", "global"]) results.delete(keyOf(scope, tabId, gateId));
    }
    function begin(key, type, tabId, message) {
      clearGateResults(key);
      const requestId = page.newRequestId();
      const sent = page.send({ type, requestId, tabId, ...message });
      if (!sent) { results.set(key, { status: "failed", message: "Not sent: Command Center is not connected." }); return; }
      pending.set(requestId, { key, type, tabId });
      results.set(key, { status: "sending", message: type === "getWorkflowGates" ? "Checking…" : "Saving…" });
    }
    // One change, sent for the tab and revision the server shows NOW (a dialog may have been open while it changed).
    function submit(scope, tabId, gateId, enabled) {
      const live = selected(), key = keyOf(scope, tabId, gateId);
      if (!live?.chosen || live.tab.id !== tabId || !page.connected() || busy(key)) return;
      const gates = live.tab.workflowGates, gate = G.catalogOf(live.tab, page.state).find((item) => item.id === gateId);
      if (!gates || gates.unavailable || !gate) return;
      const expected = expectedOf(live.tab);
      if (scope === "tab" && expected === undefined) return;
      begin(key, scope === "global" ? "setGlobalGateDefault" : "setTabGateOverride", tabId, { revision: gates.revision, gateId, enabled,
        ...(enabled !== false ? {} : { confirmation: { confirmed: true, consequence: gate.offConsequence } }), ...(scope === "tab" ? { expected } : {}) });
      page.renderSettings();
    }
    // ON needs no warning. OFF shows the gate's own consequence; only Confirm sends.
    function change(scope, gateId, enabled, opener) {
      const live = selected();
      if (!live?.chosen) return;
      const tabId = live.tab.id, gate = G.catalogOf(live.tab, page.state).find((item) => item.id === gateId);
      if (!gate || busy(keyOf(scope, tabId, gateId))) return; // a change on its way: no second question, no second send
      if (enabled) { submit(scope, tabId, gateId, true); return; }
      const where = scope === "global" ? "Applies to every tab without its own setting." : `Applies to ${live.tab.name} only.`;
      page.confirmAction({ title: `Turn ${gate.title} OFF?`, body: `${gate.offConsequence} ${where} Skips are recorded on the task. You can switch it back ON at any time.`, ok: "Turn OFF", danger: true },
        () => submit(scope, tabId, gateId, false), opener);
    }
    function retry(kind) {
      const live = selected();
      if (!live?.chosen || !page.connected()) return;
      const key = keyOf("retry", live.tab.id, "*");
      if (busy(key)) return;
      const gates = live.tab.workflowGates ?? {};
      if (kind === "read") begin(key, "getWorkflowGates", live.tab.id, {});
      else {
        const expected = expectedOf(live.tab);
        if (expected === undefined) return;
        begin(key, "retryGatePolicy", live.tab.id, { revision: gates.revision, expected });
      }
      page.renderSettings();
    }
    page.$("setBody")?.addEventListener("click", (event) => {
      const button = event.target.closest?.("[data-gate-global],[data-gate-tab],[data-gate-match],[data-gate-retry]");
      if (!button || button.disabled || !page.$("setBody").contains(button)) return;
      const live = selected(), data = button.dataset;
      if (!live?.chosen) return;
      if (data.gateRetry) { retry(data.gateRetry); return; }
      const id = data.gateGlobal ?? data.gateTab ?? data.gateMatch;
      const gate = G.catalogOf(live.tab, page.state).find((item) => item.id === id);
      if (!gate) return;
      const { globalOn, tabOn } = facts(live.tab, gate);
      if (data.gateGlobal) change("global", id, !globalOn, button);
      else if (data.gateTab) change("tab", id, !tabOn, button);
      else submit("tab", live.tab.id, id, null);
    });

    // A dropped connection: an answer on its way is neither saved nor refused.
    function settleLost() {
      for (const [requestId, item] of pending) {
        pending.delete(requestId);
        results.set(item.key, { status: "unknown", message: "Not confirmed: the connection dropped. The switches show the server's state again after reconnecting." });
      }
    }
    // Refusals track selection, revision and visible work in their tab or global scope.
    // The page stores a state message after this runs, so a new snapshot is read from the message itself.
    function factsBehind(tabId, state = page.state) {
      const tabs = (state?.projects ?? []).flatMap((project) => project.tabs ?? []), tab = tabs.find((item) => item.id === tabId);
      const running = (item) => Boolean(item?.derived?.busy || item?.derived?.leaderTurnActive || item?.derived?.workingSeats?.length || item?.pendingApprovals?.length);
      return { selected: state?.selectedTabId ?? null, revision: tab?.workflowGates?.revision ?? null, running: running(tab), globalRunning: tabs.filter((item) => item.fixedCrew).some(running) };
    }
    function factsChanged(then, now) {
      const field = then.scope === "global" ? "globalRunning" : "running";
      return then.selected !== now.selected || then.revision !== now.revision || (then[field] && !now[field]) || (then.runningRefusal && !now[field]);
    }
    // true: a gates reply or refusal this section asked for. Its result line is drawn with the next Settings draw.
    function onMessage(message) {
      // A refusal stays while the facts behind it are the same; only a changed fact (see factsBehind) clears it. Sending and uncertain replies remain visible.
      if (message.type === "state") for (const [key, result] of results) if (result.status === "failed" && (!result.facts || factsChanged(result.facts, factsBehind(key.split("|")[1], message)))) results.delete(key);
      const mine = typeof message.requestId === "string" ? pending.get(message.requestId) : null;
      if (!mine) return false;
      if (message.type === "error" && TYPES.includes(message.action)) {
        pending.delete(message.requestId);
        results.set(mine.key, { status: "failed", message: `Not changed: ${String(message.message || "the server refused it")}`,
          facts: { ...factsBehind(mine.tabId), scope: mine.key.split("|")[0], runningRefusal: message.message === "Wait for the running work before changing gates." } });
        return true;
      }
      if (message.type !== "workflowGates" || message.tabId !== mine.tabId) return false;
      pending.delete(message.requestId);
      if (mine.type === "getWorkflowGates") results.set(mine.key, { status: "info", message: message.unavailable ? `Still on hold: ${String(message.reason ?? "unreadable")}` : "Gates can be read again. They show here with the next update." });
      else clearGateResults(mine.key);
      return true;
    }
    return { section, onMessage };
  };
})();
