// Work rules (Pack B, B6): the ONE editor for Settings > Work rules and the setup wizard's Customize step. It shows the server's list for
// a scope (all projects, or this tab's own list) and sends only the server's messages (server/main/work-rule-messages.ts): getWorkRules
// and the seven writes, each with the revision it was shown. A write never shows as done before its reply. A rule being written is kept as
// a draft per scope: it survives every redraw, a switch of section or scope, and a stale-revision refusal. Classic script, no build step.
(() => {
  "use strict";
  const W = (window.CC_WORK_RULES = window.CC_WORK_RULES ?? {});
  const LIMITS = Object.freeze({ title: 80, textBytes: 2000, rules: 40, listBytes: 24000 });
  const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g, HAS_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
  const encoder = new TextEncoder();
  const bytes = (text) => encoder.encode(String(text)).length;
  const number = (value) => value.toLocaleString("en");
  const ruleCount = (count) => `${count} ${count === 1 ? "rule" : "rules"}`;
  W.LIMITS = LIMITS; W.bytes = bytes;

  // One message route for every editor, the proposal card and the wizard (public/app/04-messages.js calls route once per message).
  const listeners = new Set();
  W.listen = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  W.route = (message) => { let used = false; for (const fn of listeners) if (fn(message) === true) used = true; return used; };

  // Plain names for the positions: the server's roles, numbered where two positions share one ("Reviewer 1", "Reviewer 2").
  W.positionsOf = (state) => {
    const defs = Array.isArray(state?.fixedCrewDefinitions) ? state.fixedCrewDefinitions.filter((def) => def && typeof def.slot === "string") : [];
    const seen = new Map();
    return defs.map((def) => {
      const label = String(def.label ?? def.slot), twins = defs.filter((item) => item.label === def.label).length;
      seen.set(label, (seen.get(label) ?? 0) + 1);
      return { slot: def.slot, group: def.group ?? "Crew", name: twins > 1 ? `${label} ${seen.get(label)}` : label };
    });
  };
  const FRIENDLY = [
    [/Stale work rules revision/i, "These rules changed somewhere else. Reload to see them"],
    [/Invalid work rule title or text/i, "Check the title and text: no line breaks, a title up to 80 characters and text up to 2000 bytes"],
    [/positions or enabled/i, "Choose at least one position"],
    [/limit is 40/i, "A list holds at most 40 rules"],
    [/exceeds 24000/i, "The whole list is over 24,000 bytes. Shorten a rule first"],
  ];
  W.friendly = (text) => { const raw = String(text || "the server refused it"); const hit = FRIENDLY.find(([re]) => re.test(raw)); const out = hit ? hit[1] : raw; return /[.!?]$/.test(out) ? out : `${out}.`; };

  // page: { esc, request(payload) -> requestId | null, confirmAction, connected(), state, render() }.
  // options: { uid, variant: "settings" | "wizard", tab() -> { id, name, selected } | null }.
  W.createEditor = (page, options) => {
    const uid = options.uid, esc = (value) => page.esc(String(value ?? ""));
    let scope = "global", bound = null;
    const data = new Map(); // scope key -> { status: "loading"|"ready"|"unavailable"|"error", revision, rules, inherited, reason, outdated }
    const drafts = new Map(); // scope key -> the form being written
    const pending = new Map(); // requestId -> { kind: "read"|"write", key, tabId, done, closeForm, explicit }
    const notes = new Map(); // scope key -> { tone, text }
    const stale = new Set();

    function view() {
      const tab = options.tab?.() ?? null;
      if (scope === "tab" && !tab) scope = "global";
      return scope === "tab" ? { tab, key: `tab:${tab.id}`, tabId: tab.id } : { tab, key: "global", tabId: undefined };
    }
    const writing = (key) => [...pending.values()].some((item) => item.kind === "write" && item.key === key);
    const reading = (key) => [...pending.values()].some((item) => item.kind === "read" && item.key === key);
    const canWrite = (v, entry) => page.connected() && entry?.status === "ready" && !writing(v.key) && (!v.tabId || v.tab.selected);
    const positions = () => W.positionsOf(page.state);
    const nameOf = (slot) => positions().find((item) => item.slot === slot)?.name ?? slot;

    function put(key, entry, explicit) {
      const before = data.get(key);
      // A draft is written against what was shown: a newer list never replaces it silently, the owner reloads.
      if (!explicit && drafts.has(key) && before?.status === "ready" && entry.revision !== before.revision) { stale.add(key); return; }
      data.set(key, entry);
    }
    function load(v, reload = false) {
      if (reading(v.key)) return;
      const entry = data.get(v.key);
      // Offline: nothing is sent (a send would only warn on every redraw); the list is read again after reconnecting.
      if (!page.connected()) { if (entry?.rules) entry.outdated = true; else data.set(v.key, { status: "error", reason: "Not connected. The rules load when Command Center reconnects.", outdated: true }); return; }
      const requestId = page.request({ type: "getWorkRules", ...(v.tabId ? { tabId: v.tabId } : {}) });
      if (!requestId) { if (!entry?.rules) data.set(v.key, { status: "error", reason: "Not connected." }); return; }
      pending.set(requestId, { kind: "read", key: v.key, tabId: v.tabId, explicit: reload || !entry });
      if (!entry) data.set(v.key, { status: "loading" }); else entry.outdated = false;
    }
    function accept(mine, reply) {
      if (reply.available === false) { data.set(mine.key, { status: "unavailable", reason: W.friendly(String(reply.reason ?? "").replace(/^Work rules (are )?unavailable:?\s*/i, "") || "the file could not be read") }); return; }
      const list = (rules) => (Array.isArray(rules) ? rules : []);
      const explicit = mine.explicit || mine.kind === "write";
      put(mine.key, { status: "ready", revision: reply.revision, rules: list(reply.tabId ? reply.effective : reply.global), inherited: Boolean(reply.inherited), changedFromIncluded: reply.changedFromIncluded }, explicit);
      if (mine.key !== "global") put("global", { status: "ready", revision: reply.revision, rules: list(reply.global), inherited: false, changedFromIncluded: reply.changedFromIncluded }, false);
      for (const [key, entry] of data) if (key !== mine.key && key !== "global" && entry.revision !== reply.revision) entry.outdated = true;
      if (explicit) stale.delete(mine.key);
      if (mine.kind === "write") { notes.set(mine.key, { tone: "ok", text: mine.done }); if (mine.closeForm) { const form = drafts.get(mine.key); drafts.delete(mine.key); focusRow(form); } }
    }
    function failed(mine, text) {
      if (/Stale work rules revision/i.test(text)) { stale.add(mine.key); notes.delete(mine.key); return; }
      if (mine.kind === "read" && !data.get(mine.key)?.rules) data.set(mine.key, { status: "error", reason: W.friendly(text) });
      notes.set(mine.key, { tone: "bad", text: `${mine.kind === "read" ? "Could not read the rules" : "Not saved"}: ${W.friendly(text)}` });
    }
    // Another window, the Leader's approved proposal or a reset changed the file: reload what is shown, or mark a draft's list stale.
    function onState(state) {
      const revision = state?.workRules?.available === true ? state.workRules.revision : null;
      if (typeof revision !== "number") return;
      for (const [key, entry] of data) {
        if (entry.status !== "ready" || entry.revision === revision || writing(key)) continue;
        if (drafts.has(key)) stale.add(key); else entry.outdated = true;
      }
    }
    function onMessage(message) {
      if (message?.type === "state") { onState(message); return false; }
      const mine = typeof message?.requestId === "string" ? pending.get(message.requestId) : null;
      if (!mine) return false;
      if (message.type === "error") { pending.delete(message.requestId); failed(mine, String(message.message ?? "")); return true; }
      if (message.type !== "workRules") return false;
      pending.delete(message.requestId); accept(mine, message);
      return true;
    }
    W.listen(onMessage);
    function lost() {
      for (const [requestId, mine] of pending) { pending.delete(requestId); notes.set(mine.key, { tone: "bad", text: "Not confirmed: the connection dropped. The list shows the server's rules again after reconnecting." }); const entry = data.get(mine.key); if (entry) entry.outdated = true; }
    }

    // ---- writes ----
    function write(type, fields, meta) {
      const v = view(), entry = data.get(v.key);
      if (!canWrite(v, entry)) return false;
      const requestId = page.request({ type, ...(v.tabId ? { tabId: v.tabId } : {}), scope: v.tabId ? "tab" : "global", revision: entry.revision, ...fields });
      if (!requestId) { notes.set(v.key, { tone: "bad", text: "Not sent: Command Center is not connected." }); page.render(); return false; }
      pending.set(requestId, { kind: "write", key: v.key, tabId: v.tabId, ...meta });
      notes.set(v.key, { tone: "info", text: meta.sending ?? "Saving…" });
      page.render();
      return true;
    }
    const blankForm = () => ({ mode: "add", ruleId: null, title: "", text: "", enabled: true, positions: ["leader", "planner"], open: true });
    function startForm(rule) {
      const v = view(), form = rule ? { mode: "edit", ruleId: rule.id, title: rule.title, text: rule.text, enabled: rule.enabled, positions: [...rule.positions], open: true } : blankForm();
      form.origin = JSON.stringify([form.title, form.text, form.enabled, form.positions]);
      drafts.set(v.key, form);
    }
    const dirty = (form) => JSON.stringify([form.title, form.text, form.enabled, form.positions]) !== form.origin;
    function projected(form, rules) {
      const value = { id: form.ruleId ?? "00000000-0000-0000-0000-000000000000", title: form.title.trim(), text: form.text.trim(), enabled: form.enabled, positions: form.positions };
      const next = form.mode === "edit" && rules.some((rule) => rule.id === form.ruleId) ? rules.map((rule) => (rule.id === form.ruleId ? value : rule)) : [...rules, value];
      return { count: next.length, size: bytes(JSON.stringify(next)) };
    }
    function problem(form, rules) {
      const list = projected(form, rules);
      if (!form.title.trim()) return "Give the rule a title.";
      if (form.title.length > LIMITS.title) return "Shorten the title to 80 characters.";
      if (!form.text.trim()) return "Write what the rule asks.";
      if (bytes(form.text) > LIMITS.textBytes) return "Shorten the text to 2000 bytes.";
      if (!form.positions.length) return "Choose at least one position.";
      if (list.count > LIMITS.rules) return "A list holds at most 40 rules.";
      if (list.size > LIMITS.listBytes) return "The whole list would be over 24,000 bytes. Shorten a rule.";
      return "";
    }
    function save() {
      const v = view(), form = drafts.get(v.key), entry = data.get(v.key);
      if (!form || !entry?.rules || problem(form, entry.rules) || writing(v.key)) return; // one request per press, also against a double click
      const rule = { title: form.title.trim(), text: form.text.trim(), enabled: form.enabled, positions: [...form.positions] };
      const exists = form.mode === "edit" && entry.rules.some((item) => item.id === form.ruleId);
      write(exists ? "editWorkRule" : "addWorkRule", exists ? { ruleId: form.ruleId, rule } : { rule }, { done: exists ? `Saved “${rule.title}”.` : `Added “${rule.title}”.`, closeForm: true });
    }
    function confirmThen(opener, opts, run) { page.confirmAction(opts, run, opener); }
    function act(name, ruleId, opener) {
      const v = view(), entry = data.get(v.key), rule = entry?.rules?.find((item) => item.id === ruleId), where = v.tabId ? `${v.tab.name} only` : "all projects";
      if (name === "reload" || name === "retry") { stale.delete(v.key); load(v, true); page.render(); return; }
      if (name === "add" || (name === "edit" && rule)) {
        const draft = drafts.get(v.key), target = name === "add" ? null : ruleId, same = draft && (draft.ruleId ?? null) === target;
        const open = () => { if (!same) startForm(rule ?? null); drafts.get(v.key).open = true; page.render(); focusForm(); };
        if (draft && !same && dirty(draft)) confirmThen(opener, { title: "Discard your unsaved rule?", body: `Your changes to “${draft.title.trim() || "the new rule"}” are not saved. Opening another rule removes them.`, ok: "Discard", danger: true }, open);
        else open();
        return;
      }
      if (name === "cancel") { const form = drafts.get(v.key); drafts.delete(v.key); page.render(); focusRow(form); return; }
      if (name === "save") { save(); return; }
      if (name === "all" || name === "none") { const form = drafts.get(v.key); if (form) { form.positions = name === "all" ? positions().map((item) => item.slot) : []; page.render(); } return; }
      if (name === "toggle" && rule) { write("setWorkRuleEnabled", { ruleId, enabled: !rule.enabled }, { done: `“${rule.title}” is ${rule.enabled ? "OFF" : "ON"}.`, sending: rule.enabled ? "Turning it OFF…" : "Turning it ON…" }); return; }
      if (name === "delete" && rule) {
        confirmThen(opener, { title: `Delete “${rule.title}”?`, body: `This removes the rule from ${where}. New tasks stop following it. Tasks already running keep the rules they started with.`, ok: "Delete", danger: true },
          () => write("deleteWorkRule", { ruleId }, { done: `Deleted “${rule.title}”.`, sending: "Deleting…" }));
        return;
      }
      if (name === "reset") {
        confirmThen(opener, { title: "Reset to the defaults?", body: `This replaces all ${ruleCount(entry?.rules?.length ?? 0)} for all projects with the 6 rules Command Center comes with. Rules you added or changed in this list are removed. A tab with its own list keeps it.`, ok: "Reset", danger: true },
          () => write("resetWorkRules", {}, { done: "The 6 default rules are back.", sending: "Resetting…" }));
        return;
      }
      if (name === "cleartab") {
        confirmThen(opener, { title: "Use the defaults for this tab?", body: `${v.tab.name}'s own list (${ruleCount(entry?.rules?.length ?? 0)}) is removed. The tab follows the list for all projects again.`, ok: "Use the defaults", danger: true },
          () => write("clearTabWorkRules", {}, { done: "This tab uses the default list again.", sending: "Removing this tab's list…" }));
      }
    }
    function focusForm() { requestAnimationFrame(() => bound?.querySelector(`[data-wr-editor="${uid}"] [data-wr-field="title"]`)?.focus({ preventScroll: false })); }
    function focusRow(form) {
      requestAnimationFrame(() => {
        const key = form?.ruleId ? `wr-${uid}-edit-${form.ruleId}` : `wr-${uid}-add`;
        (bound?.querySelector(`[data-focus-key="${CSS.escape(key)}"]`) ?? bound?.querySelector('[data-wr="add"]'))?.focus({ preventScroll: true });
      });
    }

    // ---- markup ----
    const chipsOf = (slots) => {
      const all = positions();
      if (all.length && all.every((item) => slots.includes(item.slot))) return '<span class="wr-chip">Everyone</span>';
      const names = slots.map(nameOf), shown = names.slice(0, 3).map((name) => `<span class="wr-chip">${esc(name)}</span>`).join("");
      return shown + (names.length > 3 ? `<span class="wr-chip more" title="${esc(names.slice(3).join(", "))}">+${names.length - 3} more</span>` : "");
    };
    function rowHtml(rule, v, entry, draft) {
      const off = !rule.enabled, locked = !canWrite(v, entry), held = draft?.ruleId === rule.id && !draft.open && dirty(draft);
      return `<div class="wr-row${off ? " off" : ""}" data-wr-row="${esc(rule.id)}"><div class="wr-main"><div class="wr-title"><b>${esc(rule.title)}</b>${off ? '<span class="wr-off">OFF</span>' : ""}${held ? '<span class="wr-dirty">Unsaved changes</span>' : ""}</div>`
        + `<p class="wr-excerpt">${esc(rule.text)}</p><div class="wr-chips" role="group" aria-label="Who follows it">${chipsOf(rule.positions)}</div></div>`
        + `<div class="wr-ctl"><button type="button" class="switch" role="switch" aria-checked="${String(rule.enabled)}" aria-label="${esc(rule.title)}" data-wr="toggle" data-wr-rule="${esc(rule.id)}" data-focus-key="wr-${uid}-toggle-${esc(rule.id)}"${locked ? " disabled" : ""}></button>`
        + `<button type="button" class="btn sm" data-wr="edit" data-wr-rule="${esc(rule.id)}" data-focus-key="wr-${uid}-edit-${esc(rule.id)}" aria-label="${held ? "Continue editing" : "Edit"} ${esc(rule.title)}"${entry.status !== "ready" ? " disabled" : ""}>${held ? "Continue editing" : "Edit"}</button>`
        + `<button type="button" class="btn sm danger" data-wr="delete" data-wr-rule="${esc(rule.id)}" data-focus-key="wr-${uid}-delete-${esc(rule.id)}" aria-label="Delete ${esc(rule.title)}"${locked ? " disabled" : ""}>Delete</button></div></div>`;
    }
    function formHtml(form, v, entry) {
      const fk = `wr-${uid}-${v.key}-${form.ruleId ?? "new"}`, why = problem(form, entry.rules), list = projected(form, entry.rules), missing = form.mode === "edit" && !entry.rules.some((rule) => rule.id === form.ruleId);
      const groups = [...new Set(positions().map((item) => item.group))].map((group) => `<div class="wr-pgroup"><span class="wr-pgh">${esc(group)}</span><div class="wr-pboxes">${positions().filter((item) => item.group === group).map((item) => `<label class="wr-pbox"><input type="checkbox" data-wr-pos="${esc(item.slot)}" data-focus-key="${fk}-pos-${esc(item.slot)}"${form.positions.includes(item.slot) ? " checked" : ""}><span>${esc(item.name)}</span></label>`).join("")}</div></div>`).join("");
      const note = missing ? '<p class="wr-fnote">This rule was deleted somewhere else. Save adds it as a new rule.</p>' : v.tabId && entry.inherited ? '<p class="wr-fnote">Saving gives this tab its own list: a copy of the default list with this change.</p>' : "";
      return `<div class="wr-form" data-wr-form role="group" aria-labelledby="${fk}-h"><div class="wr-fhead"><b id="${fk}-h">${form.mode === "edit" ? "Edit rule" : "New rule"}</b>${dirty(form) ? '<span class="wr-dirty">Unsaved changes</span>' : ""}</div>${note}`
        + `<div class="field"><label class="lbl" for="${fk}-title">Title</label><input class="inp" id="${fk}-title" data-wr-field="title" data-focus-key="${fk}-title" maxlength="${LIMITS.title}" autocomplete="off" value="${esc(form.title)}"><small class="wr-count" data-wr-count="title">${form.title.length} of ${LIMITS.title} characters</small></div>`
        + `<div class="field"><label class="lbl" for="${fk}-text">What the rule asks</label><textarea class="inp wr-text" id="${fk}-text" data-wr-field="text" data-focus-key="${fk}-text" rows="4" aria-describedby="${fk}-hint">${esc(form.text)}</textarea><small class="wr-count" id="${fk}-hint" data-wr-count="text"${bytes(form.text) > LIMITS.textBytes ? ' data-over="true"' : ""}>${number(bytes(form.text))} of ${number(LIMITS.textBytes)} bytes · one paragraph, line breaks become spaces</small></div>`
        + `<fieldset class="wr-pos"><legend class="lbl">Who follows it</legend><div class="wr-pquick"><button type="button" class="btn sm" data-wr="all" data-focus-key="${fk}-all">Everyone</button><button type="button" class="btn sm" data-wr="none" data-focus-key="${fk}-none">Clear</button></div>${groups}</fieldset>`
        + `<label class="wr-onbox"><input type="checkbox" data-wr-field="enabled" data-focus-key="${fk}-on"${form.enabled ? " checked" : ""}><span>Rule is ON</span></label>`
        + `<p class="wr-limits" data-wr-limits>${list.count} of ${LIMITS.rules} rules · ${number(list.size)} of ${number(LIMITS.listBytes)} bytes for the whole list</p>`
        + `<p class="wr-ferr" data-wr-ferr aria-live="polite">${esc(why)}</p><div class="wr-acts"><button type="button" class="btn sm primary" data-wr="save" data-focus-key="${fk}-save"${why || !canWrite(v, entry) ? " disabled" : ""}>${writing(v.key) ? "Saving…" : "Save rule"}</button><button type="button" class="btn sm" data-wr="cancel" data-focus-key="${fk}-cancel">Cancel</button><small class="wr-keys">Ctrl+Enter saves · Esc closes</small></div></div>`;
    }
    function scopeHtml(v, entry) {
      if (!v.tab) return "";
      const radio = (value, label) => `<button type="button" role="radio" aria-checked="${String(scope === value)}" data-wr="scope" data-wr-scope="${value}" data-focus-key="wr-${uid}-scope-${value}">${label}</button>`;
      const line = scope !== "tab" || entry?.status !== "ready" ? "" : entry.inherited ? `<p class="wr-scopeline">Using the default list. Changing a rule here gives ${esc(v.tab.name)} its own list.</p>`
        : `<p class="wr-scopeline own">This tab has its own list.<button type="button" class="btn sm" data-wr="cleartab" data-focus-key="wr-${uid}-cleartab"${canWrite(v, entry) ? "" : " disabled"}>Use the defaults for this tab</button></p>`;
      return `<div class="wr-scope" role="radiogroup" aria-label="Which list">${radio("global", "All projects")}${radio("tab", `This tab only · ${esc(v.tab.name)}`)}</div>${line}${scope === "tab" && !v.tab.selected ? '<p class="wr-note">Select this tab to change its rules.</p>' : ""}`;
    }
    function bodyHtml(v, entry) {
      if (!entry || entry.status === "loading") return '<p class="wr-note">Reading the rules…</p>';
      if (entry.status === "unavailable" || entry.status === "error") return `<div class="blk soft2 wr-hold"><span>${entry.status === "unavailable" ? "Work rules cannot be used right now: " : ""}${esc(entry.reason)} Nothing here changes until the rules can be read.</span><button type="button" class="btn sm" data-wr="retry" data-focus-key="wr-${uid}-retry"${reading(v.key) ? " disabled" : ""}>Check again</button></div>`;
      const draft = drafts.get(v.key), formAt = draft?.open ? (draft.mode === "edit" && entry.rules.some((rule) => rule.id === draft.ruleId) ? draft.ruleId : "new") : null;
      const rows = entry.rules.map((rule) => (formAt === rule.id ? formHtml(draft, v, entry) : rowHtml(rule, v, entry, draft))).join("");
      const list = rows ? `<div class="card wr-list">${rows}</div>` : '<p class="wr-empty">No rules. The crew still follows the plan format and tool rules.</p>';
      const adding = formAt === "new" ? `<div class="card wr-list wr-new">${formHtml(draft, v, entry)}</div>` : "";
      const reset = v.tabId ? "" : `<button type="button" class="btn sm" data-wr="reset" data-focus-key="wr-${uid}-reset"${canWrite(v, entry) ? "" : " disabled"}>Reset to the defaults</button>`;
      const addLabel = draft && !draft.open && draft.mode === "add" && dirty(draft) ? "Continue the new rule" : "Add rule";
      return `${list}${adding}<div class="wr-foot">${formAt === "new" ? "" : `<button type="button" class="btn sm primary" data-wr="add" data-focus-key="wr-${uid}-add"${entry.status === "ready" ? "" : " disabled"}>${addLabel}</button>`}${reset}</div>`;
    }
    function html() {
      const v = view();
      if (!page.connected()) lost();
      const entry = data.get(v.key);
      if (!entry || (entry.outdated && !reading(v.key))) load(v);
      const shown = data.get(v.key), note = notes.get(v.key);
      const staleHtml = stale.has(v.key) ? `<div class="blk soft2 wr-hold" data-wr-stale><span>These rules changed somewhere else. Reload to see them. Your unsaved rule stays here.</span><button type="button" class="btn sm" data-wr="reload" data-focus-key="wr-${uid}-reload">Reload</button></div>` : "";
      const noteHtml = `<p class="wr-status" role="status" data-tone="${esc(note?.tone ?? "")}">${esc(note?.text ?? "")}</p>`;
      const inner = `${scopeHtml(v, shown)}${staleHtml}${noteHtml}${bodyHtml(v, shown)}`;
      if (options.variant === "wizard") return `<div class="wr wr-wizard" data-wr-editor="${uid}">${inner}</div>`;
      return `<section class="settings-section wr" id="s-workrules" data-section="workrules" data-wr-editor="${uid}"><h3>Work rules</h3>`
        + `<p class="settings-help wr-intro">The working rules your crew follows. They come with Command Center; edit, turn off, delete or add your own. Existing tasks keep the rules they started with, the Leader included. New tasks and chat without a task use the current rules.</p>`
        + `${inner}<p class="settings-help wr-chat">The Leader can also propose a change in chat. You see the exact change and press Allow or Deny. Nothing changes without your answer.</p>${W.proposalNote?.() ?? ""}</section>`;
    }

    // ---- events, bound once on a container that is never replaced ----
    function within(event) { const root = event.target.closest?.("[data-wr-editor]"); return root?.dataset.wrEditor === uid ? root : null; }
    function refreshFormState(root) {
      const v = view(), form = drafts.get(v.key), entry = data.get(v.key);
      if (!form || !entry?.rules) return;
      const why = problem(form, entry.rules), list = projected(form, entry.rules), set = (sel, text) => { const el = root.querySelector(sel); if (el && el.textContent !== text) el.textContent = text; };
      set('[data-wr-count="title"]', `${form.title.length} of ${LIMITS.title} characters`);
      set('[data-wr-count="text"]', `${number(bytes(form.text))} of ${number(LIMITS.textBytes)} bytes · one paragraph, line breaks become spaces`);
      root.querySelector('[data-wr-count="text"]')?.toggleAttribute("data-over", bytes(form.text) > LIMITS.textBytes);
      set("[data-wr-limits]", `${list.count} of ${LIMITS.rules} rules · ${number(list.size)} of ${number(LIMITS.listBytes)} bytes for the whole list`);
      set("[data-wr-ferr]", why);
      const button = root.querySelector('[data-wr="save"]'); if (button) button.disabled = Boolean(why) || !canWrite(v, entry);
      const head = root.querySelector(".wr-fhead"), mark = head?.querySelector(".wr-dirty");
      if (head && dirty(form) && !mark) head.insertAdjacentHTML("beforeend", '<span class="wr-dirty">Unsaved changes</span>');
      if (mark && !dirty(form)) mark.remove();
    }
    function bind(root) {
      if (bound === root) return;
      bound = root;
      root.addEventListener("click", (event) => {
        const host = within(event), button = event.target.closest?.("[data-wr]");
        if (!host || !button || button.disabled || !host.contains(button)) return;
        if (button.dataset.wr === "scope") { scope = button.dataset.wrScope === "tab" ? "tab" : "global"; page.render(); requestAnimationFrame(() => bound?.querySelector(`[data-focus-key="wr-${uid}-scope-${scope}"]`)?.focus({ preventScroll: true })); return; }
        act(button.dataset.wr, button.dataset.wrRule, button);
      });
      root.addEventListener("input", (event) => {
        const host = within(event), field = event.target.dataset?.wrField, form = drafts.get(view().key);
        if (!host || !form || !["title", "text"].includes(field)) return;
        const el = event.target;
        if (HAS_CONTROL.test(el.value)) { const at = el.selectionStart; el.value = el.value.replace(CONTROL, " "); el.setSelectionRange?.(at, at); }
        form[field] = el.value; refreshFormState(host); page.draftChanged?.();
      });
      root.addEventListener("change", (event) => {
        const host = within(event), form = drafts.get(view().key), el = event.target;
        if (!host || !form) return;
        if (el.dataset?.wrPos) { form.positions = el.checked ? [...new Set([...form.positions, el.dataset.wrPos])] : form.positions.filter((slot) => slot !== el.dataset.wrPos); refreshFormState(host); page.draftChanged?.(); }
        else if (el.dataset?.wrField === "enabled") { form.enabled = el.checked; refreshFormState(host); page.draftChanged?.(); }
      });
      root.addEventListener("keydown", (event) => {
        const host = within(event), form = drafts.get(view().key);
        if (host && event.target.dataset?.wr === "scope" && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
          event.preventDefault(); scope = scope === "tab" ? "global" : "tab"; page.render();
          requestAnimationFrame(() => bound?.querySelector(`[data-focus-key="wr-${uid}-scope-${scope}"]`)?.focus({ preventScroll: true }));
          return;
        }
        if (!host || !form?.open || !event.target.closest?.("[data-wr-form]")) return;
        if (event.key === "Escape") {
          event.preventDefault(); event.stopPropagation();
          const back = form.mode === "edit" ? `wr-${uid}-edit-${form.ruleId}` : `wr-${uid}-add`;
          if (dirty(form)) form.open = false; else drafts.delete(view().key);
          page.render(); requestAnimationFrame(() => bound?.querySelector(`[data-focus-key="${CSS.escape(back)}"]`)?.focus({ preventScroll: true }));
          return;
        }
        if (event.key !== "Enter" || event.target.dataset?.wrField === undefined || event.target.type === "checkbox") return;
        event.preventDefault(); // no line breaks: the server refuses control characters in a rule
        if (event.isComposing || event.keyCode === 229) return;
        if (event.ctrlKey || event.metaKey) save();
      });
    }
    return { html, bind, onMessage, hasDraft: () => drafts.size > 0, rulesFor: (key = "global") => data.get(key) ?? null, reload: (explicit = true) => load(view(), explicit) };
  };
})();
