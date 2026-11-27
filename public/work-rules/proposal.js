// Work rules (Pack B, B6): the Leader's rule-change proposal, shown in the existing Allow/Deny panel above the composer (05-layers-approvals.js)
// and listed in Needs you. The server's approval text (server/work-rules/proposals.ts) carries the action, the scope and the whole list before
// and after as JSON; this card shows that exact change as Before and After with the changed words marked. It never answers: Allow and Deny
// stay the panel's own buttons. A proposal whose list changed meanwhile says so, and an ended proposal says what happened to it.
(() => {
  "use strict";
  const W = (window.CC_WORK_RULES = window.CC_WORK_RULES ?? {});
  const TOOL = "work-rule-change", HEAD = /^Work rule change: (\w+)\nScope: ([^\n]*)\nBefore:\n/, SPLIT = "\n\nAfter:\n", SETTLE_MS = 4000;
  const ACTION = { add: "Add a rule", edit: "Change a rule", enabled: "Turn a rule on or off", delete: "Delete a rule", reset: "Reset to the defaults", setTab: "Give this tab its own list", clearTab: "Use the defaults for this tab" };
  let page = null, answers = null, lastNote = null;
  const checks = new Map(); // approvalId -> { requestId, revision, status: "checking" | "current" | "stale" }
  const watched = new Map(); // approvalId -> { tabId }
  const settling = new Map(); // approvalId -> { revision, allow, timer }
  const esc = (value) => (page?.esc ?? String)(String(value ?? ""));

  W.parseProposal = (summary) => {
    const head = HEAD.exec(String(summary ?? ""));
    if (!head) return null;
    const rest = summary.slice(head[0].length), cut = rest.indexOf(SPLIT);
    if (cut < 0) return null;
    try {
      const before = JSON.parse(rest.slice(0, cut)), after = JSON.parse(rest.slice(cut + SPLIT.length));
      if (!Array.isArray(before) || !Array.isArray(after)) return null;
      return { action: head[1], global: head[2] === "Global defaults", scopeText: head[2], beforeText: rest.slice(0, cut), before, after };
    } catch { return null; }
  };
  // Longest common subsequence over two lists of keys: the pairs that stay, in order.
  function common(a, b) {
    const rows = a.length + 1, cols = b.length + 1, table = new Uint16Array(rows * cols);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i * cols + j] = a[i] === b[j] ? table[(i + 1) * cols + j + 1] + 1 : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
    const ops = []; let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { ops.push(["same", i++, j++]); continue; }
      if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) ops.push(["del", i++, -1]); else ops.push(["add", -1, j++]);
    }
    while (i < a.length) ops.push(["del", i++, -1]);
    while (j < b.length) ops.push(["add", -1, j++]);
    return ops;
  }
  // The changed words, marked: <del> in the old text, <ins> in the new one. Long texts are compared by word, never clipped.
  function words(before, after) {
    const split = (text) => String(text).match(/\S+\s*|\s+/g) ?? [], a = split(before), b = split(after);
    if (a.length * b.length > 400000) return [`<del>${esc(before)}</del>`, `<ins>${esc(after)}</ins>`];
    const ops = common(a, b);
    // Neighbouring changed words are one mark; the space after the last one stays outside it.
    const side = (kind, list, index) => {
      const tag = kind === "del" ? "del" : "ins"; let out = "", run = "";
      const flush = () => { if (!run) return; const body = run.trimEnd(); out += `<${tag}>${esc(body)}</${tag}>${esc(run.slice(body.length))}`; run = ""; };
      for (const op of ops) { if (op[0] === "same") { flush(); out += esc(list[op[index]]); } else if (op[0] === kind) run += list[op[index]]; }
      flush();
      return out;
    };
    return [side("del", a, 1), side("add", b, 2)];
  }
  // Rules have no IDs in the preview; they are matched by their whole content, and an old and new rule at the same place pair up as one change.
  function changes(before, after) {
    const key = (rule) => JSON.stringify(rule), ops = common(before.map(key), after.map(key)), out = [];
    for (let k = 0; k < ops.length; k++) {
      const [kind, i, j] = ops[k], next = ops[k + 1];
      if (kind === "del" && next?.[0] === "add") { out.push({ kind: "change", from: before[i], to: after[next[2]] }); k++; }
      else if (kind === "del") out.push({ kind: "delete", from: before[i] });
      else if (kind === "add") out.push({ kind: "add", to: after[j] });
    }
    return { list: out, same: ops.filter((op) => op[0] === "same").length };
  }
  const names = (slots) => { const known = W.positionsOf(page?.state); return (slots ?? []).map((slot) => known.find((item) => item.slot === slot)?.name ?? slot); };
  function ruleBlock(label, rule, marks, other) {
    const mark = label === "Before" ? "del" : "ins", there = new Set(names(other?.positions)), who = names(rule.positions).map((name) => (other && !there.has(name) ? `<${mark}>${esc(name)}</${mark}>` : esc(name))).join(", ");
    const state = other && other.enabled !== rule.enabled ? `<${mark}>${rule.enabled ? "ON" : "OFF"}</${mark}>` : rule.enabled ? "ON" : "OFF";
    return `<div class="wr-pside" data-side="${label.toLowerCase()}"><span class="wr-plbl">${label}</span><b>${marks?.title ?? esc(rule.title)}</b><p>${marks?.text ?? esc(rule.text)}</p><small>Who follows it: ${who || "nobody"} · ${state}</small></div>`;
  }
  function changeHtml(item) {
    if (item.kind === "add") return `<div class="wr-pchange"><span class="wr-pkind">New rule</span><div class="wr-pgrid one">${ruleBlock("After", item.to, { title: `<ins>${esc(item.to.title)}</ins>`, text: `<ins>${esc(item.to.text)}</ins>` })}</div></div>`;
    if (item.kind === "delete") return `<div class="wr-pchange"><span class="wr-pkind">Deleted rule</span><div class="wr-pgrid one">${ruleBlock("Before", item.from, { title: `<del>${esc(item.from.title)}</del>`, text: `<del>${esc(item.from.text)}</del>` })}</div></div>`;
    const [t1, t2] = words(item.from.title, item.to.title), [x1, x2] = words(item.from.text, item.to.text);
    return `<div class="wr-pchange"><span class="wr-pkind">Changed rule</span><div class="wr-pgrid">${ruleBlock("Before", item.from, { title: t1, text: x1 }, item.to)}${ruleBlock("After", item.to, { title: t2, text: x2 }, item.from)}</div></div>`;
  }
  function cardHtml(parsed, approvalId) {
    const diff = changes(parsed.before, parsed.after), check = checks.get(approvalId);
    const where = parsed.global ? "All projects (the default list)" : "This tab only";
    const stale = check?.status === "stale" ? '<p class="wr-pstale" role="alert">The rules changed after the Leader asked. Allow will not apply this change. Deny it and ask the Leader to propose it again.</p>' : "";
    const body = diff.list.length ? diff.list.map(changeHtml).join("") : '<p class="wr-note">The list stays the same.</p>';
    // Only the changes scroll: what it is, the stale warning and the Allow note always stay in view.
    return `<div class="wr-pmeta"><span><b>${esc(ACTION[parsed.action] ?? parsed.action)}</b> · ${esc(where)}</span><span>${diff.same ? `${diff.same} other rule${diff.same === 1 ? " stays" : "s stay"} the same` : ""}</span></div>${stale}<div class="wr-pbody" tabindex="0" aria-label="The proposed change">${body}</div><p class="wr-pfoot">Nothing changes until you press Allow. Deny leaves the rules as they are.</p>`;
  }

  // Is the list the Leader saw still the list now? One read per proposal and per revision; the read's reply is matched by its request id.
  function check(item, tab, parsed) {
    const revision = page?.state?.workRules?.revision ?? null, known = checks.get(item.approvalId);
    if (!page || (known && known.revision === revision) || !page.connected()) return;
    const requestId = page.request({ type: "getWorkRules", ...(parsed.global ? {} : { tabId: tab.id }) });
    checks.set(item.approvalId, { requestId, revision, status: "checking", parsed });
  }
  W.listen?.((message) => {
    if (message?.type === "state") { onState(message); return false; }
    const entry = [...checks.values()].find((item) => item.requestId && item.requestId === message?.requestId);
    if (!entry) return false;
    entry.requestId = null;
    if (message.type === "workRules" && message.available !== false) {
      const rules = entry.parsed.global ? message.global : message.effective;
      entry.status = JSON.stringify((rules ?? []).map(({ id: _, ...rule }) => rule), null, 2) === entry.parsed.beforeText ? "current" : "stale";
    } else entry.status = message.type === "error" || message.available === false ? "stale" : entry.status;
    return true;
  });
  const note = (text) => { lastNote = { text, at: new Date() }; page?.showToast(text); };
  // A proposal that left the list: what this window answered, and whether the rules really changed after an Allow.
  function onState(state) {
    const live = new Map();
    for (const project of state.projects ?? []) for (const tab of project.tabs ?? []) for (const item of tab.pendingApprovals ?? []) if (item.tool === TOOL) live.set(item.approvalId, tab.id);
    const revision = state.workRules?.revision ?? null;
    for (const [id, item] of settling) if (revision !== null && revision !== item.revision) { clearTimeout(item.timer); settling.delete(id); note("Rule change applied. Settings, Work rules shows the new list."); }
    for (const [id, entry] of watched) {
      if (live.has(id)) continue;
      watched.delete(id); checks.delete(id);
      const answer = answers?.get(id);
      if (answer && answer.allow === false) { note("Rule change denied. Nothing changed."); continue; }
      // Compared with the revision seen while the card was up, so an apply that arrives in the same update still counts.
      const before = entry.revision ?? revision;
      if (revision !== null && before !== null && revision !== before) { note("Rule change applied. Settings, Work rules shows the new list."); continue; }
      const allowed = answer?.allow === true;
      const timer = setTimeout(() => { settling.delete(id); note(allowed ? "The rule change was not applied: the rules or the tab changed while you decided. Nothing changed." : "The rule change request ended: it was answered in another window, or the Leader stopped. Check Settings, Work rules."); }, SETTLE_MS);
      settling.set(id, { revision: before, allow: allowed, timer });
    }
    for (const [id, tabId] of live) { const entry = watched.get(id); if (!entry) watched.set(id, { tabId, revision }); else if (revision !== null) entry.revision = revision; }
  }

  // Called by renderToolApproval for the approval it shows. Any other approval keeps the plain text block.
  W.proposalCard = (panel, item, tab, answerMap) => {
    answers = answerMap ?? answers;
    const code = panel.querySelector("#approvalSummary");
    let box = panel.querySelector("[data-wr-proposal]");
    const parsed = item?.tool === TOOL ? W.parseProposal(item.summary) : null;
    if (!parsed) { if (box) box.hidden = true; if (code) code.hidden = false; return; }
    if (!box) { box = document.createElement("div"); box.className = "wr-prop"; box.dataset.wrProposal = ""; code.after(box); }
    if (!watched.has(item.approvalId)) watched.set(item.approvalId, { tabId: tab.id, revision: page?.state?.workRules?.revision ?? null });
    check(item, tab, parsed);
    const html = cardHtml(parsed, item.approvalId);
    if (box.dataset.html !== html) { box.innerHTML = html; box.dataset.html = html; }
    code.hidden = true; box.hidden = false;
  };
  W.proposalTitle = (who) => `${who} wants to change the work rules`;
  // Needs you: one plain line instead of the whole JSON preview; the full change is in the panel "Open it" goes to.
  W.inboxLine = (approval) => {
    const parsed = W.parseProposal(approval?.summary);
    return parsed ? `<p class="wr-inbox">${esc(ACTION[parsed.action] ?? parsed.action)} · ${parsed.global ? "all projects" : "this tab only"}</p>` : `<code class="approval-code"><span class="approval-path">${esc(approval?.summary)}</span></code>`;
  };
  W.proposalNote = () => (lastNote ? `<p class="settings-help wr-last">Last change from chat: ${esc(lastNote.text)} (${esc(lastNote.at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))})</p>` : "");
  // page: { esc, request(payload) -> requestId | null, showToast, connected(), state }.
  W.initProposals = (helpers) => { page = helpers; };
})();
