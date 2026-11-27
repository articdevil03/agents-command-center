// Workflow gates (Pack A, A5): how a gate that is OFF is shown outside Settings. Every label is the server's catalog (server/workflow-gates/
// catalog.ts, sent as workflowGates.catalog) and every OFF list is the server's own (tab.offGates). Nothing here decides a gate's state, and
// nothing here turns a skipped requirement into an approval, a check, a review or a process end. DOM text is written with textContent; the one
// HTML builder (Needs you) escapes every value with the page's own esc.
(() => {
  "use strict";
  const G = (window.CC_GATES = window.CC_GATES ?? {});
  // The two gates that hold work while a run's process end is unknown. Releasing an unknown run is offered only when one of them is OFF.
  G.PROCESS_GATES = ["interrupted-work-hold", "settled-executions"];

  G.catalogOf = (tab, state) => {
    const list = tab?.workflowGates?.catalog ?? state?.workflowGates?.catalog;
    return Array.isArray(list) ? list : [];
  };
  G.offGatesOf = (tab) => (Array.isArray(tab?.offGates) ? tab.offGates.filter((id) => typeof id === "string") : []);
  G.titleOf = (catalog, id) => catalog.find((gate) => gate.id === id)?.title ?? String(id);
  G.processGatesOff = (tab) => G.offGatesOf(tab).filter((id) => G.PROCESS_GATES.includes(id));

  const node = (tag, className, text) => { const el = document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = String(text); return el; };

  // The task panel's strip: one OFF badge per gate the server lists as OFF for this tab, or null when every gate is ON.
  G.offBadges = (tab, state) => {
    const off = G.offGatesOf(tab);
    if (!off.length) return null;
    const catalog = G.catalogOf(tab, state), box = node("div", "gate-offs");
    box.dataset.gateOffs = tab.id;
    box.append(node("span", "gate-offs-lbl", "Gates OFF for this tab:"));
    for (const id of off) { const badge = node("span", "gate-off", `OFF · ${G.titleOf(catalog, id)}`); badge.dataset.gateOff = id; box.append(badge); }
    return box;
  };

  // Needs you: every listed tab that has a gate OFF, with its badges. A record, not a count: an OFF gate is the owner's choice, not a problem.
  G.needsYouHtml = (entries, esc, state, label) => {
    const rows = entries.map(({ tab }) => ({ tab, off: G.offGatesOf(tab) })).filter((row) => row.off.length);
    if (!rows.length) return "";
    const card = ({ tab, off }) => {
      const catalog = G.catalogOf(tab, state);
      const badges = off.map((id) => `<span class="gate-off" data-gate-off="${esc(id)}">OFF · ${esc(G.titleOf(catalog, id))}</span>`).join("");
      return `<div class="ncard sent gate-ncard" data-gate-offs="${esc(tab.id)}"><small title="${esc(label(tab.id))}">${esc(label(tab.id))}</small><div class="gate-offs">${badges}</div><p>Work here can go on without these checks. Each skip is recorded on the task. Change it in Settings, Gates.</p></div>`;
    };
    return `<div class="grp">Gates OFF · ${rows.length} tab${rows.length === 1 ? "" : "s"}</div>${rows.map(card).join("")}`;
  };

  // Finished tasks: what the record says was skipped. gateSkips is the server's list (gateId, what, operation, time, optional owner authorization).
  function skipLine(skip, catalog, when) {
    const el = node("div", "gate-skip");
    el.dataset.gateSkip = String(skip.gateId);
    el.append(node("b", "", G.titleOf(catalog, skip.gateId)), node("small", "fct-why", `Skipped ${skip.count === 1 ? "once" : `${skip.count} times`}: ${skip.stages.join(", ")} · first ${when(skip.time)}`));
    // Each distinct saved reason once, as the record wrote it; the rest are counted.
    const shown = skip.reasons.slice(0, 3);
    for (const reason of shown) el.append(node("p", "fct-ftext", `Skipped check: ${reason}`));
    if (skip.reasons.length > shown.length) el.append(node("small", "fct-why", `and ${skip.reasons.length - shown.length} more`));
    for (const authorization of skip.authorizations) {
      if (Array.isArray(authorization)) {
        const runs = authorization.map((release) => release.executionId).join(", ");
        el.append(node("small", "fct-why", `You released run ${runs} as unknown. Its process end stays unknown.`));
      } else if (authorization && typeof authorization === "object") {
        el.append(node("small", "fct-why", `Fallback assignment for ${authorization.role}, chosen by you.`));
      }
    }
    return el;
  }
  G.groupSkips = (skips) => {
    const groups = new Map();
    for (const skip of skips) {
      // One block per gate: the count, the stages and each distinct saved reason (the saved text differs by call site).
      const key = String(skip.gateId);
      if (!groups.has(key)) groups.set(key, { ...skip, count: 0, stages: [], reasons: [], authorizations: [] });
      const group = groups.get(key); group.count++;
      if (!group.stages.includes(skip.operation)) group.stages.push(skip.operation);
      if (!group.reasons.includes(skip.what)) group.reasons.push(skip.what);
      if (skip.authorization && !group.authorizations.some((item) => JSON.stringify(item) === JSON.stringify(skip.authorization))) group.authorizations.push(skip.authorization);
    }
    return [...groups.values()];
  };
  G.skipsNode = (task, state, when) => {
    const skips = Array.isArray(task?.gateSkips) ? task.gateSkips : [];
    if (!task?.finishedWithGatesOff && !skips.length) return null;
    const catalog = G.catalogOf(null, state), box = node("section", "gate-skips");
    box.dataset.gateSkips = String(task.id);
    box.append(node("h4", "gate-skips-h", "Finished with gates off"),
      node("p", "fct-faint", "Each line shows the saved text for a skipped check. No approval, check, review or process end was recorded for it."));
    if (!skips.length) box.append(node("p", "fct-faint", "The record lists no skipped check."));
    for (const skip of G.groupSkips(skips)) box.append(skipLine(skip, catalog, when));
    return box;
  };
})();
