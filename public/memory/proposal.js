// Memory manager: the Leader's memory-change proposal, shown in the same Allow/Deny panel above the composer as a Work rules proposal
// (05-layers-approvals.js) and listed in Needs you. The server's approval text (server/memory/proposals.ts) is "Memory change: <what>",
// "Scope: This tab (<name>)", an optional line on the project and vault copies, then the COMPLETE Before and After text. This card shows
// that text whole, as text nodes only. It never answers: Allow and Deny stay the panel's own buttons. A proposal whose notes changed
// while it waited says so; how one ended comes only from the server's memoryProposalOutcome message.
(() => {
  "use strict";
  const M = (window.CC_MEMORY = window.CC_MEMORY ?? {});
  const TOOL = "memory-change", SPLIT = "\n\nAfter:\n", SETTLE_MS = 4000;
  const HEAD = /^Memory change: ([^\n]+)\nScope: ([^\n]*)\n((?:(?!Before:\n)[^\n]*\n)*?)Before:\n/;
  // Server-written sides (never owner text): they tell which "After:" is the real divider when a note itself contains one.
  const FIXED_AFTER = new Set(["(this note is deleted)", "(this handover is deleted)", "Use saved notes: on", "Use saved notes: off"]);
  const FIXED_BEFORE = new Set(["(no note)", "Use saved notes: on", "Use saved notes: off"]);
  let page = null, lastNote = null;
  const watched = new Map(); // approvalId -> { tabId, revision (when it was first seen) }, only for the stale warning
  const known = new Set(); // approval ids this window showed: only their outcomes are announced
  const revisions = new Map(); // tabId -> latest revision the page heard of

  M.parseProposal = (summary) => {
    const text = String(summary ?? ""), head = HEAD.exec(text);
    if (!head) return null;
    const rest = text.slice(head[0].length), first = rest.indexOf(SPLIT), last = rest.lastIndexOf(SPLIT);
    if (first < 0) return null;
    const at = first === last ? first : FIXED_AFTER.has(rest.slice(last + SPLIT.length)) ? last : FIXED_BEFORE.has(rest.slice(0, first)) ? first : -1;
    // Two dividers and no way to tell which is real: the whole text is shown as one block rather than cut in the wrong place.
    const sides = at < 0 ? { whole: rest } : { before: rest.slice(0, at), after: rest.slice(at + SPLIT.length) };
    return { label: head[1], scope: head[2], extra: head[3].trim(), ...sides };
  };
  const h = (...args) => M.h(...args);
  const side = (label, text) => h("div", { class: "wr-pside", "data-side": label.toLowerCase().replace(/\W+/g, "-") }, h("span", { class: "wr-plbl" }, label), h("div", { class: "mm-ptext" }, text));
  function cardNodes(parsed, stale) {
    return [h("div", { class: "wr-pmeta" }, h("span", {}, h("b", {}, parsed.label), ` · ${parsed.scope}`)),
      parsed.extra ? h("p", { class: "mm-pextra" }, parsed.extra) : null,
      stale ? h("p", { class: "wr-pstale", role: "alert", "data-mm-pstale": "" }, "The saved notes changed after the Leader asked. Allow will not apply this change. Deny it and ask the Leader to propose it again.") : null,
      h("div", { class: "wr-pbody", tabindex: "0", "aria-label": "The proposed change" }, parsed.whole !== undefined ? side("Before and after", parsed.whole) : h("div", { class: "wr-pgrid" }, side("Before", parsed.before), side("After", parsed.after))),
      h("p", { class: "wr-pfoot" }, "Nothing changes until you press Allow. Deny leaves the notes as they are.")].filter(Boolean);
  }
  const isStale = (approvalId) => { const seen = watched.get(approvalId); return Boolean(seen) && seen.revision !== null && revisions.has(seen.tabId) && revisions.get(seen.tabId) !== seen.revision; };

  const note = (text) => { lastNote = { text, at: new Date() }; page?.showToast(text); };
  function heard(tabId, revision) { if (typeof tabId === "string" && typeof revision === "number") revisions.set(tabId, revision); }
  // The server says how each proposal ended (memoryProposalOutcome). The page never guesses it from a revision change or a timer.
  const plainReason = (reason, fallback) => { const raw = String(reason ?? "").trim(); return raw ? (/[.!?]$/.test(raw) ? raw : `${raw}.`) : fallback; };
  M.outcomeText = (message) => {
    switch (message?.result) {
      case "applied": return `Memory change applied. ${plainReason(message.reason, "Settings, Memory shows it.")}`;
      case "partial": return `Memory change only partly applied. ${plainReason(message.reason, "See Settings, Memory for what was and was not saved.")}`;
      case "refused": return `Not applied. ${plainReason(message.reason, "The server refused it.")} Nothing changed.`;
      case "stale": return `Not applied. ${plainReason(message.reason, "The notes changed while you decided.")} Nothing changed.`;
      case "denied": return "Memory change denied. Nothing changed.";
      case "stopped": return `Memory change stopped. ${plainReason(message.reason, "It was not written.")} Nothing changed.`;
      default: return null;
    }
  };
  function onOutcome(message) {
    const id = message.proposalId;
    if (typeof id !== "string" || !known.has(id)) return; // another proposal, or one this window never showed
    const text = M.outcomeText(message);
    if (text) { known.delete(id); note(text); }
  }
  function onState(state) {
    if (state.memory?.available === true) heard(state.selectedTabId, state.memory.revision);
    const live = new Map();
    for (const project of state.projects ?? []) for (const tab of project.tabs ?? []) for (const item of tab.pendingApprovals ?? []) if (item.tool === TOOL) live.set(item.approvalId, tab.id);
    for (const id of watched.keys()) if (!live.has(id)) watched.delete(id); // gone without an outcome yet: nothing is said
    for (const [id, tabId] of live) { remember(id); if (!watched.has(id)) watched.set(id, { tabId, revision: revisions.get(tabId) ?? null }); }
  }
  function remember(id) { known.add(id); while (known.size > 50) known.delete(known.values().next().value); }
  M.listen?.((message) => {
    if (message?.type === "state") { onState(message); return false; }
    if (message?.type === "memoryProposalOutcome") { onOutcome(message); return true; }
    if (message?.type === "memoryChanged" && message.available !== false) heard(message.tabId, message.revision);
    return false;
  });

  // Called by renderToolApproval for the approval it shows. Any other approval keeps the panel's plain text block.
  M.proposalCard = (panel, item, tab) => {
    const code = panel.querySelector("#approvalSummary"), parsed = item?.tool === TOOL ? M.parseProposal(item.summary) : null;
    let box = panel.querySelector("[data-mm-proposal]");
    if (!parsed) { if (box) box.hidden = true; return; }
    if (!box) { box = h("div", { class: "wr-prop mm-prop", "data-mm-proposal": "" }); code.after(box); }
    remember(item.approvalId);
    if (!watched.has(item.approvalId)) watched.set(item.approvalId, { tabId: tab.id, revision: revisions.get(tab.id) ?? null });
    const stale = isStale(item.approvalId), key = JSON.stringify([item.approvalId, item.summary.length, stale]);
    if (box.dataset.key !== key) { box.replaceChildren(...cardNodes(parsed, stale)); box.dataset.key = key; }
    code.hidden = true; box.hidden = false;
  };
  M.proposalTitle = (who) => `${who} wants to change the saved notes`;
  // Needs you: one plain line; the full change is in the panel "Open it" goes to. (Needs you is drawn as HTML: esc covers both parts.)
  M.inboxLine = (approval) => {
    const parsed = M.parseProposal(approval?.summary), esc = page?.esc ?? ((value) => String(value).replace(/[&<>"']/g, ""));
    return parsed ? `<p class="wr-inbox" data-mm-inbox>${esc(parsed.label)} · ${esc(parsed.scope)}</p>` : `<code class="approval-code"><span class="approval-path">${esc(approval?.summary ?? "")}</span></code>`;
  };
  M.proposalNote = () => lastNote;
  // page: { esc, showToast, state }.
  M.initProposals = (helpers) => { page = helpers; };
})();
