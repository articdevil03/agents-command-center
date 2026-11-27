// Work rules (Pack B, B6): the owner's PASS audit in a fixed tab's task panel. Before shipping or Finish the server asks the owner to look at
// every finding the Planner passed as harmless (server/fixed-crew/task-pass-audit.ts). This card shows the server's list (getPassAudit), lets
// the owner keep them all or pick the ones to fix, and sends one submitPassAudit with the list's digest. Nothing shows as decided before the
// reply; a changed list is read again. Created by task-events.js; drawn by task-view.js with its own builders. Text is set with textContent.
(() => {
  "use strict";
  const FC = (window.CC_FIXED_CREW = window.CC_FIXED_CREW ?? {});
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

  FC.createPassAudit = (page, rerender) => {
    const reads = new Map(); // tabId -> { key, requestId }
    const states = new Map(); // tabId -> the server's passAudit reply
    const picked = new Map(); // `${tabId}|${digest}` -> Set of finding IDs to fix
    const submits = new Map(); // requestId -> { tabId, total, fix }
    const outcomes = new Map(); // tabId -> { status, message }
    let version = 0;
    const changed = () => { version++; };
    const sending = (tabId) => [...submits.values()].some((item) => item.tabId === tabId);
    const wanted = (task) => Boolean(task?.passAudit) || Object.values(task?.triage ?? {}).some((item) => item?.outcome === "PASS");
    const choice = (tabId, digest) => { const key = `${tabId}|${digest}`; if (!picked.has(key)) picked.set(key, new Set()); return picked.get(key); };

    function read(tab, key) {
      const requestId = page.newRequestId();
      reads.set(tab.id, { key, requestId });
      if (!page.send({ type: "getPassAudit", requestId, tabId: tab.id })) reads.delete(tab.id);
    }
    // The card (or a quiet line), or null. A new task record means the list may have changed: it is read again.
    function render(tab, kit, task) {
      if (!task || !wanted(task)) return null;
      const key = `${task.id}|${task.recordRevision}`;
      if (page.connected() && reads.get(tab.id)?.key !== key) read(tab, key);
      const audit = states.get(tab.id);
      if (!audit || audit.taskId !== task.id || !Array.isArray(audit.list)) return null;
      if (audit.state === "pending") return pendingCard(tab, kit, audit);
      if (audit.state === "answered" && audit.receipt) return answeredCard(kit, audit.receipt);
      if (audit.state === "skipped" && audit.list.length) {
        const line = kit.node("p", "fct-note warn", `PASS audit skipped: the gate is OFF. ${plural(audit.list.length, "passed finding goes", "passed findings go")} on without your review. The skip is recorded on the task.`);
        line.dataset.fctPassAudit = "skipped"; return line;
      }
      return null;
    }
    function pendingCard(tab, kit, audit) {
      const el = kit.card("", "Review the passed findings", "pass-audit"), chosen = choice(tab.id, audit.digest), busy = sending(tab.id), live = page.connected() && page.state?.selectedTabId === tab.id;
      el.dataset.fctPassAudit = "pending";
      el.append(kit.node("p", "", `The Planner passed ${plural(audit.list.length, "finding", "findings")} as harmless. Before anything ships or the task finishes, keep each one passed or choose the ones to fix.`));
      const list = kit.node("ul", "wr-plist"); list.setAttribute("aria-label", "Passed findings");
      for (const item of audit.list) {
        const li = kit.node("li", "wr-pitem"), id = `pass-${tab.id}-${item.findingId}`, box = kit.node("input"), label = kit.node("label", "wr-pfix", "Fix this one");
        box.type = "checkbox"; box.id = id; box.checked = chosen.has(item.findingId); box.disabled = busy || !live;
        box.dataset.fctPassFix = item.findingId; box.dataset.fctKey = `pass-fix-${item.findingId}`; label.htmlFor = id;
        const text = kit.node("div", "wr-ptext");
        text.append(kit.node("p", "fct-ftext", item.finding));
        text.append(kit.node("small", "fct-why", `Why it was passed: ${item.reason}`));
        const pick = kit.node("div", "wr-ppick"); pick.append(box, label);
        li.append(text, pick); list.append(li);
      }
      el.append(list, kit.node("p", "fct-faint", "Findings you choose are fixed together in one batch, then reviewed again before anything ships."));
      const acts = kit.node("div", "acts");
      const keep = kit.button(busy ? "Sending…" : "Keep all as passed", "btn", { fctPass: "keep", fctKey: "pass-keep" });
      const fix = kit.button(`Fix selected (${chosen.size})`, "btn primary", { fctPass: "fix", fctKey: "pass-fix" });
      keep.disabled = busy || !live; fix.disabled = busy || !live || chosen.size === 0;
      acts.append(keep, fix); el.append(acts);
      if (!live) el.append(kit.node("p", "fct-faint", page.connected() ? "Select this tab to answer." : "Not connected. Answering is paused."));
      const outcome = outcomes.get(tab.id);
      if (outcome) { const line = kit.node("p", "fct-status", outcome.message); line.dataset.status = outcome.status === "failed" ? "failed" : ""; el.append(line); }
      return el;
    }
    function answeredCard(kit, receipt) {
      const total = receipt.decisions?.length ?? 0, fix = (receipt.decisions ?? []).filter((item) => item.decision === "fix").length;
      const el = kit.card("ok", "Passed findings reviewed", "pass-audit"); el.dataset.fctPassAudit = "answered";
      el.append(kit.node("p", "", fix ? `${fix} of ${total} chosen to fix. They are fixed in one batch and reviewed again before shipping.` : `Kept all ${total} as passed.`));
      return el;
    }
    // One answer per list: a second press, or a press while one is on its way, sends nothing.
    function submit(tab, kind) {
      const audit = states.get(tab.id);
      if (!audit || audit.state !== "pending" || sending(tab.id) || !page.connected() || page.state?.selectedTabId !== tab.id) return;
      const fixIds = kind === "fix" ? [...choice(tab.id, audit.digest)].filter((id) => audit.list.some((item) => item.findingId === id)) : [];
      if (kind === "fix" && !fixIds.length) return;
      const requestId = page.newRequestId();
      if (!page.send({ type: "submitPassAudit", requestId, tabId: tab.id, taskId: audit.taskId, planVersion: audit.planVersion, recordRevision: audit.recordRevision, digest: audit.digest, fixIds })) {
        outcomes.set(tab.id, { status: "failed", message: "Not sent: Command Center is not connected." }); changed(); return;
      }
      submits.set(requestId, { tabId: tab.id, total: audit.list.length, fix: fixIds.length });
      outcomes.set(tab.id, { status: "sending", message: "Sending your answer…" }); changed();
    }
    page.$("fixedView")?.addEventListener("change", (event) => {
      const input = event.target, tabId = input?.closest?.("[data-fct-tab]")?.dataset.fctTab, audit = states.get(tabId);
      if (!input?.dataset?.fctPassFix || !audit) return;
      const chosen = choice(tabId, audit.digest);
      if (input.checked) chosen.add(input.dataset.fctPassFix); else chosen.delete(input.dataset.fctPassFix);
      changed(); rerender();
    });
    page.$("fixedView")?.addEventListener("click", (event) => {
      const button = event.target.closest?.("[data-fct-pass]"), tab = page.findTab(button?.closest?.("[data-fct-tab]")?.dataset.fctTab);
      if (!button || button.disabled || !tab) return;
      submit(tab, button.dataset.fctPass); rerender();
    });

    function settleLost() {
      for (const [requestId, item] of submits) { submits.delete(requestId); outcomes.set(item.tabId, { status: "failed", message: "Not confirmed: the connection dropped. The card shows the server's list again after reconnecting." }); changed(); }
      reads.clear();
    }
    // true: a reply or refusal for a read or answer this card sent.
    function onMessage(message) {
      const id = typeof message.requestId === "string" ? message.requestId : "";
      const readFor = [...reads.entries()].find(([, item]) => item.requestId === id)?.[0], mine = submits.get(id);
      if (!readFor && !mine) return false;
      if (message.type === "error" && ["getPassAudit", "submitPassAudit"].includes(message.action)) {
        if (mine) {
          submits.delete(id);
          const changedList = /stale|changed|identity|revision/i.test(String(message.message));
          outcomes.set(mine.tabId, { status: "failed", message: changedList ? "The list changed. Review it again." : `Not sent: ${String(message.message || "the server refused it")}` });
          if (changedList) reads.delete(mine.tabId); // the next draw reads the list again
        } else reads.set(readFor, { key: reads.get(readFor).key, requestId: "" });
        changed(); return true;
      }
      if (message.type !== "passAudit") return false;
      const tabId = mine?.tabId ?? readFor;
      states.set(tabId, message);
      if (mine) { submits.delete(id); outcomes.set(tabId, { status: "done", message: mine.fix ? `${mine.fix} chosen to fix.` : `Kept all ${mine.total} as passed.` }); }
      changed(); return true;
    }
    const required = (tab) => states.get(tab?.id)?.state === "pending" && states.get(tab.id).taskId === tab.fixedTask?.taskId;
    return { render, onMessage, disconnected: settleLost, signature: () => version, required };
  };

  // Finished tasks: the recorded decision or the recorded skip, in plain words. passAudit is the archive manifest's own record.
  FC.passAuditText = (passAudit) => {
    if (!passAudit || typeof passAudit !== "object") return "";
    if (passAudit.state === "skipped" || passAudit.skips?.length) return "PASS audit skipped: the gate was OFF.";
    if (passAudit.state === "empty") return "No findings were passed, so there was nothing to review.";
    const decisions = passAudit.receipt?.decisions ?? [];
    if (!decisions.length) return passAudit.state === "pending" ? "The passed findings were not reviewed." : "";
    const fix = decisions.filter((item) => item.decision === "fix").length;
    return fix ? `You reviewed ${plural(decisions.length, "passed finding", "passed findings")} and chose ${fix} to fix.` : `You reviewed ${plural(decisions.length, "passed finding", "passed findings")} and kept all as passed.`;
  };
})();
