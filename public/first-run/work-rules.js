// Command Center setup wizard, the Work rules step (Pack B, B7). "Keep these" shows the server's default list read only; "Customize" embeds the
// same editor Settings uses (public/work-rules/editor.js), on the list for all projects, live against the server: each change is saved when
// it is made, so Start sends nothing about rules. Classic script, loaded after editor.js and before view.js, which owns the step order.
"use strict";
(() => {
  const W = window.CC_WORK_RULES;
  const EMPTY = "No rules. The crew still follows the plan format and tool rules.";

  // page: the wizard's page helpers (view.js init). update: the wizard's redraw.
  function create(page, { draft, update, updateFooter }) {
    if (!W?.createEditor) return null;
    const sent = new Set();
    // The page's shared action tracking adds the request id; the reply retires it here so nothing is left waiting.
    const request = (payload) => { const requestId = page.sendSettingsAction("first-run-work-rules", payload); if (requestId) sent.add(requestId); return requestId; };
    W.listen((message) => {
      if (!sent.has(message?.requestId) || !["workRules", "error"].includes(message.type)) return false;
      sent.delete(message.requestId);
      page.retireAction({ requestId: message.requestId, status: message.type === "error" ? "failed" : "done", message: message.message ?? "" });
      return false;
    });
    const editor = W.createEditor({ esc: page.esc, request, confirmAction: page.confirmAction, connected: page.connected, get state() { return page.state; }, render: () => update(), draftChanged: () => updateFooter() },
      { uid: "wizard", variant: "wizard", tab: () => null });
    let drawn = "", boundTo = null;

    function entry() {
      const shown = editor.rulesFor("global");
      if (!shown || shown.outdated) editor.reload(false);
      return editor.rulesFor("global");
    }
    function keepHtml(shown) {
      const esc = page.esc;
      if (!shown || shown.status === "loading") return '<p class="frun-note">Reading the rules…</p>';
      if (shown.status !== "ready") return `<div class="blk soft2 wr-hold"><span>The rules cannot be read now: ${esc(shown.reason ?? "the file could not be read.")} Setup can still finish; the rules can be fixed later in Settings.</span><button type="button" class="btn sm" data-frun-rules-retry data-focus-key="frun-rules-retry">Check again</button></div>`;
      if (!shown.rules.length) return `<p class="wr-empty">${EMPTY}</p>`;
      const rows = shown.rules.map((rule) => `<li class="frun-rule${rule.enabled ? "" : " off"}"><b>${esc(rule.title)}${rule.enabled ? "" : ' <span class="wr-off">OFF</span>'}</b><small>${esc(rule.text)}</small></li>`).join("");
      return `<ol class="card frun-rlist" aria-label="The work rules">${rows}</ol>`;
    }
    // The step's slot, redrawn only when what it shows changed; focus and the caret come back to the same control.
    function draw(slot) {
      if (!slot) return;
      if (boundTo !== slot) {
        editor.bind(slot); boundTo = slot;
        slot.addEventListener("click", (event) => { if (event.target.closest?.("[data-frun-rules-retry]")) { editor.reload(); update(); } });
      }
      const html = draft.rulesChoice === "customize" ? editor.html() : keepHtml(entry());
      if (html === drawn && slot.firstChild) return;
      const active = slot.contains(document.activeElement) ? document.activeElement : null, key = active?.dataset.focusKey;
      const caret = active && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
      slot.innerHTML = html; drawn = html;
      const again = key ? slot.querySelector(`[data-focus-key="${CSS.escape(key)}"]`) : null;
      if (again && !again.disabled) { again.focus({ preventScroll: true }); if (caret && again.setSelectionRange) try { again.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ } }
    }
    function summary() {
      const shown = editor.rulesFor("global");
      if (!shown || shown.status === "loading") return "Reading the rules…";
      if (shown.status !== "ready") return "The rules cannot be read now. Setup can still finish.";
      const on = shown.rules.filter((rule) => rule.enabled).length;
      return `Rules: ${shown.rules.length}, ${on} ON${shown.changedFromIncluded ? ", changed from the included set" : ""}`;
    }
    const blocker = () => (draft.rulesChoice === "customize" && editor.hasDraft() ? "Save or cancel the rule you are writing first." : "");
    return { draw, summary, blocker };
  }
  window.CC_FIRST_RUN_RULES = Object.freeze({ create });
})();
