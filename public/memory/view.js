// Memory manager (Settings > Memory): the section's markup, built with DOM calls only. Every note, title, handover and reason goes in as a
// text node (textContent), never as HTML, so a note that holds <img onerror> or <script> shows as plain text and loads nothing.
// editor.js owns the state and the server messages; this file only turns its model into elements. Classic script, no build step.
(() => {
  "use strict";
  const M = (window.CC_MEMORY = window.CC_MEMORY ?? {});
  const LIMITS = (M.LIMITS = Object.freeze({ title: 80, noteBytes: 8192, notes: 20, allBytes: 65536, handoverBytes: 100000 }));
  const encoder = new TextEncoder();
  const bytes = (M.bytes = (text) => encoder.encode(String(text)).length);
  const number = (M.number = (value) => Number(value).toLocaleString("en"));
  const CONTROL_TITLE = /[\u0000-\u001f\u007f-\u009f]/, CONTROL_BODY = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
  const wellFormed = (text) => typeof text.isWellFormed !== "function" || text.isWellFormed();
  M.when = (iso) => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? "" : date.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };

  // h("tag", {attributes}, ...children): strings become text nodes. "value" sets the field's live value; false, null and undefined are skipped.
  const h = (M.h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props ?? {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === "class") el.className = value;
      else if (key === "value") el.value = value;
      else el.setAttribute(key, value === true ? "" : String(value));
    }
    for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  });
  const btn = (label, name, key, opts = {}) => h("button", { type: "button", class: `btn sm${opts.cls ? ` ${opts.cls}` : ""}`, "data-mm": name, "data-mm-id": opts.id, "data-focus-key": key, "aria-label": opts.aria, disabled: Boolean(opts.disabled) }, label);

  // ---- the limits, checked before a Save is offered (the server checks them again) ----
  M.projectedNotes = (draft, notes) => {
    const list = Array.isArray(notes) ? notes : [], editing = draft.noteId && list.some((note) => note.id === draft.noteId);
    // A draft that was already sent (its answer may have been lost) may be one of the notes in the list by now: it is not counted as one more. The server answers it.
    if (!editing && draft.sent) return { count: list.length, size: list.reduce((sum, note) => sum + bytes(note.body), 0) };
    const next = editing ? list.map((note) => (note.id === draft.noteId ? { ...note, body: draft.body } : note)) : [...list, { body: draft.body }];
    return { count: next.length, size: next.reduce((sum, note) => sum + bytes(note.body), 0) };
  };
  M.noteProblem = (draft, notes) => {
    const list = M.projectedNotes(draft, notes);
    if (draft.checking) return "Checking the saved note. Save opens again in a moment.";
    if (!draft.title.trim()) return "Give the note a title.";
    if (CONTROL_TITLE.test(draft.title)) return "Keep the title on one line, without hidden characters.";
    if (draft.title.length > LIMITS.title) return `Shorten the title to ${LIMITS.title} characters.`;
    if (!draft.body.trim()) return "Write the note.";
    if (CONTROL_BODY.test(draft.body) || !wellFormed(draft.body) || !wellFormed(draft.title)) return "Remove the hidden characters from the note.";
    if (bytes(draft.body) > LIMITS.noteBytes) return `Shorten the note to ${number(LIMITS.noteBytes)} bytes.`;
    if (list.count > LIMITS.notes) return `A tab keeps at most ${LIMITS.notes} notes. Delete one first.`;
    if (list.size > LIMITS.allBytes) return `All notes together would be over ${number(LIMITS.allBytes)} bytes. Shorten a note first.`;
    return "";
  };
  M.handoverProblem = (text) => {
    if (!text.trim()) return "The handover cannot be empty.";
    if (text.includes("\u0000") || !wellFormed(text)) return "Remove the hidden characters from the handover.";
    if (bytes(text) > LIMITS.handoverBytes) return `Shorten the handover to ${number(LIMITS.handoverBytes)} bytes.`;
    return "";
  };
  M.counts = {
    title: (draft) => `${draft.title.length} of ${LIMITS.title} characters`,
    body: (draft) => `${number(bytes(draft.body))} of ${number(LIMITS.noteBytes)} bytes · Markdown, line breaks are kept`,
    hbody: (draft) => `${number(bytes(draft.body))} of ${number(LIMITS.handoverBytes)} bytes`,
    limits: (draft, notes) => { const list = M.projectedNotes(draft, notes); return `${list.count} of ${LIMITS.notes} notes · ${number(list.size)} of ${number(LIMITS.allBytes)} bytes for all notes`; },
  };
  const dirtyMark = (draft) => (M.dirty(draft) ? h("span", { class: "wr-dirty", "data-mm-dirty": "" }, "Unsaved changes") : null);

  // ---- the tab picker: projects and their tabs, then the removed tabs that still hold notes ----
  function optionText(tab, m) {
    const name = tab.removed ? `Removed tab · ${tab.tabId}` : tab.tabName;
    const facts = [tab.available === false ? "cannot be read" : typeof tab.noteCount === "number" && tab.noteCount ? `${tab.noteCount} ${tab.noteCount === 1 ? "note" : "notes"}` : "", m.drafts.has(tab.tabId) ? "unsaved" : ""].filter(Boolean);
    return facts.length ? `${name} (${facts.join(", ")})` : name;
  }
  function picker(m) {
    const id = `mm-${m.uid}-tab`, select = h("select", { class: "inp mm-select", id, "data-mm": "pick", "data-focus-key": "mm-pick", disabled: !m.tabs.length });
    const groups = new Map();
    for (const tab of m.tabs) { const label = tab.removed ? "Removed tabs" : tab.projectName || "Tabs"; if (!groups.has(label)) groups.set(label, []); groups.get(label).push(tab); }
    for (const [label, tabs] of groups) select.append(h("optgroup", { label }, tabs.map((tab) => h("option", { value: tab.tabId }, optionText(tab, m)))));
    if (!m.tabs.length) select.append(h("option", { value: "" }, "No tabs yet"));
    select.value = m.shownTabId ?? "";
    return h("div", { class: "mm-pick" }, h("label", { class: "lbl", for: id }, "Tab"), select);
  }

  // ---- the parts of one tab ----
  const SWITCH_LINE = "When off, the AI is given nothing from Memory; chat history, Save and the AI's own access to your files stay as they are, and a reply already running keeps what it started with.";
  function switchCard(m, d) {
    if (m.removed) return h("p", { class: "wr-note", "data-mm-removed": "" }, "This tab was removed. Its notes can only be read, deleted or exported.");
    const busy = m.writingType === "setMemoryEnabled", lineId = `mm-${m.uid}-swline`;
    const state = busy ? h("span", { class: "mm-state busy" }, d.enabled ? "Turning off…" : "Turning on…") : h("span", { class: `mm-state ${d.enabled ? "on" : "off"}`, "data-mm-state": d.enabled ? "on" : "off" }, d.enabled ? "On" : "Off");
    const control = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": String(d.enabled === true), "aria-label": "Use saved notes", "aria-describedby": lineId, "data-mm": "enabled", "data-focus-key": "mm-switch", disabled: !m.canWrite });
    return h("div", { class: "card mm-swcard" }, h("div", { class: "crow mm-swrow" }, h("div", { class: "d" }, h("b", {}, "Use saved notes"), h("small", { class: "wrap", id: lineId, "data-mm-swline": "" }, SWITCH_LINE)), h("div", { class: "mm-swctl" }, state, control)));
  }
  function pendingBanner(m, d) {
    const list = Array.isArray(d.pendingCopies) ? d.pendingCopies : [];
    if (!list.length) return null;
    const busy = Boolean(m.writingType);
    const rows = list.map((item) => h("div", { class: "mm-prow", "data-mm-pending": item.id }, h("span", {}, `The ${item.kind === "vault" ? "vault" : "project"} copy was not ${item.action === "delete" ? "deleted" : "updated"}: ${item.reason}`),
      btn("Resolve", "resolve", `mm-resolve-${item.id}`, { id: item.id, aria: `Resolve: ${item.kind} copy`, disabled: !m.canDelete || busy })));
    return h("div", { class: "blk soft2 mm-pending", "data-mm-pending-box": "" }, h("div", { class: "mm-pbody" }, h("b", {}, list.length === 1 ? "A copy needs attention." : `${list.length} copies need attention.`), rows,
      h("small", {}, m.removed ? "Resolve stops tracking a copy and leaves its file as it is." : "Retry tries again. Resolve stops tracking a copy and leaves its file as it is.")), m.removed ? null : btn("Retry", "retry-copies", "mm-retry", { disabled: !m.canWrite || busy }));
  }
  function copyFacts(d, ho) {
    const pending = Array.isArray(d.pendingCopies) ? d.pendingCopies : [], waiting = (kind) => pending.some((item) => item.kind === kind);
    const saved = ho.source === "shared" ? "Older shared handover of this folder" : d.copies?.savedAt ? `Saved ${M.when(d.copies.savedAt)}` : "Saved time not on record";
    const project = waiting("project") ? "Project copy: needs attention" : ho.source === "shared" ? "Project copy: the shared file" : "Project copy: in this tab's folder";
    const vault = waiting("vault") ? "Vault copy: needs attention" : d.copies?.vault ? "Vault copy: in your notes vault" : "Vault copy: none on record";
    return h("p", { class: "mm-meta", "data-mm-copies": "" }, [saved, project, vault].join(" · "));
  }
  function handoverForm(m, d, ho) {
    const draft = m.draft, fk = `mm-${m.uid}-handover`, why = M.handoverProblem(draft.body);
    return h("div", { class: "mm-form", "data-mm-form": "handover", role: "group", "aria-labelledby": `${fk}-h` },
      h("div", { class: "wr-fhead" }, h("b", { id: `${fk}-h` }, "Edit the latest handover"), dirtyMark(draft)),
      ho.source === "shared" ? h("p", { class: "wr-fnote" }, "Saving makes this tab its own copy. The shared file stays as it is.") : h("p", { class: "wr-fnote mm-calm" }, "Saving also updates the vault copy the app made, when there is one."),
      h("div", { class: "field" }, h("label", { class: "lbl", for: `${fk}-body` }, "Handover"),
        h("textarea", { class: "inp mm-area", id: `${fk}-body`, rows: "10", "data-mm-field": "hbody", "data-focus-key": "mm-hbody", "data-mm-scroll": "mm-hbody", "aria-describedby": `${fk}-hint`, value: draft.body }),
        h("small", { class: "wr-count", id: `${fk}-hint`, "data-mm-count": "hbody", "data-over": bytes(draft.body) > LIMITS.handoverBytes }, M.counts.hbody(draft))),
      formActs(m, why, "Save handover"));
  }
  function formActs(m, why, label) {
    return [h("p", { class: "wr-ferr", "data-mm-ferr": "", "aria-live": "polite" }, why),
      h("div", { class: "wr-acts" }, h("button", { type: "button", class: "btn sm primary", "data-mm": "save", "data-focus-key": "mm-save", disabled: Boolean(why) || !m.canWrite }, m.writingType ? "Saving…" : label),
        btn("Cancel", "cancel", "mm-cancel"), h("small", { class: "wr-keys" }, "Ctrl+Enter saves · Esc closes"))];
  }
  // An unsaved draft text kept on screen where its editor cannot be offered (the saved handover is gone, or the notes cannot be read): the text, Copy and Discard, never a Save the server would refuse.
  function draftLeft(m, lead) {
    const handover = m.draft.kind === "handover", what = handover ? "handover" : "note";
    return h("div", { class: "mm-form mm-left", "data-mm-left": "", role: "group", "aria-label": `Your unsaved ${what} text` },
      h("p", { class: "wr-fnote" }, lead), !handover && m.draft.title.trim() ? h("p", { class: "mm-meta", "data-mm-lefttitle": "" }, m.draft.title) : null,
      h("textarea", { class: "inp mm-area", rows: "8", readonly: true, "aria-label": `Your unsaved ${what} text`, "data-mm-lefttext": "", "data-mm-scroll": "mm-hleft", value: m.draft.body }),
      h("div", { class: "wr-acts" }, btn("Copy text", "hcopy", "mm-hcopy"), btn("Discard", "cancel", "mm-hdiscard", { cls: "danger", aria: `Discard your unsaved ${what} text` })));
  }
  function handoverLeft(m, ho) {
    return draftLeft(m, ho.state === "none" ? "There is no saved handover now. Your text is still here: copy it. When Save above the chat is available, press it to make a new handover, then paste your text in."
      : "The saved handover cannot be changed right now. Your text is still here. Copy it, then paste it in once the handover can be read.");
  }
  function handoverCard(m, d) {
    const ho = d.handover ?? { state: "none" }, shared = ho.state === "present" && ho.source === "shared";
    const head = h("div", { class: "mm-head" }, h("b", {}, "Latest handover"), shared ? h("span", { class: "mm-tag", "data-mm-shared": "" }, "Shared, read only") : null);
    let inner;
    const left = m.draft?.kind === "handover" && ho.state !== "present" ? handoverLeft(m, ho) : null;
    if (ho.state === "present" && m.draft?.kind === "handover" && m.draft.open) inner = handoverForm(m, d, ho);
    else if (ho.state === "present") {
      const held = m.draft?.kind === "handover" && M.dirty(m.draft);
      inner = [copyFacts(d, ho), shared ? h("p", { class: "wr-fnote" }, "Editing it makes this tab its own copy. The shared file stays as it is.") : null,
        h("div", { class: "mm-text", tabindex: "0", "aria-label": "Latest handover text", "data-mm-handover": "", "data-mm-scroll": "mm-htext" }, ho.content),
        m.removed ? null : h("div", { class: "mm-acts" }, held ? h("span", { class: "wr-dirty" }, "Unsaved changes") : null,
          btn(held ? "Continue editing" : "Edit", "hedit", "mm-hedit", { aria: held ? "Continue editing the handover" : "Edit the handover", disabled: !m.canWrite }),
          btn(shared ? "Hide for this tab" : "Delete", "hdelete", "mm-hdelete", { cls: "danger", aria: shared ? "Hide the shared handover for this tab" : "Delete the handover", disabled: !m.canWrite }))];
    } else if (ho.state === "unavailable") inner = h("div", { class: "blk soft2", "data-mm-hunavailable": "" }, h("span", {}, `The handover cannot be shown: ${ho.reason ?? "it could not be read."} Nothing about it can be changed until it can be read.`));
    else if (ho.state === "retired") inner = h("p", { class: "wr-note" }, "This tab was removed, so its handover is not shown here.");
    else inner = h("p", { class: "wr-note", "data-mm-hnone": "" }, ho.suppressed ? "You deleted the latest handover for this tab. You can save a new one from the chat." : "No handover yet. You can save one from the chat.");
    return h("div", { class: "card mm-card", "data-mm-hcard": ho.state }, head, inner, left);
  }
  function noteRow(m, note) {
    const held = m.draft?.kind === "note" && m.draft.noteId === note.id && !m.draft.open && M.dirty(m.draft);
    return h("div", { class: "mm-row", "data-mm-row": note.id },
      h("div", { class: "mm-main" }, h("div", { class: "mm-title" }, h("b", {}, note.title), held ? h("span", { class: "wr-dirty" }, "Unsaved changes") : null),
        h("small", { class: "mm-when" }, `Updated ${M.when(note.updatedAt)}`), h("div", { class: "mm-preview", "data-mm-scroll": `mm-prev-${note.id}` }, note.body)),
      h("div", { class: "mm-ctl" }, m.removed ? null : btn(held ? "Continue editing" : "Edit", "edit", `mm-edit-${note.id}`, { id: note.id, aria: `${held ? "Continue editing" : "Edit"} ${note.title}`, disabled: m.entry.status !== "ready" }),
        btn("Delete", "delete", `mm-delete-${note.id}`, { id: note.id, cls: "danger", aria: `Delete ${note.title}`, disabled: !m.canDelete })));
  }
  // The owner is told a note was deleted only once a completed read of the list says so (the draft is then a new-note draft: removed). Until then it is only being checked.
  const missingLine = (draft, absent) => (draft.removed ? "This note was deleted somewhere else. Save adds it as a new note." : !absent ? "" : draft.checking ? "Checking the saved note…" : "The saved note could not be checked yet. Reload to check.");
  // A closed draft that no row carries (a new note, or a note the list does not show): its own entry, so a stored draft is never out of sight.
  function draftEntry(draft) {
    return h("div", { class: "mm-row mm-draft", "data-mm-draft": "" }, h("div", { class: "mm-main" }, h("div", { class: "mm-title" }, h("b", {}, "Unsaved draft"), h("span", { class: "wr-dirty" }, "Unsaved changes")),
      h("small", { class: "mm-when" }, draft.title.trim() || "No title yet"), h("div", { class: "mm-preview", "data-mm-scroll": "mm-prev-draft" }, draft.body)),
    h("div", { class: "mm-ctl" }, btn("Resume", "resume", "mm-resume", { aria: "Resume the unsaved draft" }), btn("Discard", "cancel", "mm-discard", { cls: "danger", aria: "Discard the unsaved draft" })));
  }
  function noteForm(m, notes) {
    const draft = m.draft, fk = `mm-${m.uid}-${draft.noteId ?? "new"}`, why = M.noteProblem(draft, notes), missing = draft.noteId && !notes.some((note) => note.id === draft.noteId);
    return h("div", { class: "mm-form", "data-mm-form": "note", role: "group", "aria-labelledby": `${fk}-h` },
      h("div", { class: "wr-fhead" }, h("b", { id: `${fk}-h` }, draft.noteId ? "Edit note" : "New note"), dirtyMark(draft)),
      missingLine(draft, missing) ? h("p", { class: "wr-fnote", "data-mm-gone": "" }, missingLine(draft, missing)) : null,
      missing && !draft.checking && !m.stale ? btn("Reload", "reload", "mm-reload-note", { disabled: m.reading || !m.connected }) : null,
      h("div", { class: "field" }, h("label", { class: "lbl", for: `${fk}-title` }, "Title"),
        h("input", { class: "inp", id: `${fk}-title`, "data-mm-field": "title", "data-focus-key": "mm-title", maxlength: String(LIMITS.title), autocomplete: "off", value: draft.title }),
        h("small", { class: "wr-count", "data-mm-count": "title" }, M.counts.title(draft))),
      h("div", { class: "field" }, h("label", { class: "lbl", for: `${fk}-body` }, "Note"),
        h("textarea", { class: "inp mm-area", id: `${fk}-body`, rows: "6", "data-mm-field": "body", "data-focus-key": "mm-body", "data-mm-scroll": "mm-body", "aria-describedby": `${fk}-hint`, value: draft.body }),
        h("small", { class: "wr-count", id: `${fk}-hint`, "data-mm-count": "body", "data-over": bytes(draft.body) > LIMITS.noteBytes }, M.counts.body(draft))),
      h("p", { class: "wr-limits", "data-mm-limits": "" }, M.counts.limits(draft, notes)), formActs(m, why, "Save note"));
  }
  const EMPTY = "Notes here are read by your Leader and crew before they work; add one with the button below, or ask the Leader in chat to remember something.";
  const EMPTY_REMOVED = "No notes are kept for this removed tab. Notes kept for a removed tab can be read, deleted or exported here.";
  const INTRO = "Notes each tab's Leader and crew read before they work. Edit, delete or add your own, or ask the Leader in chat.";
  const INTRO_REMOVED = "This tab was removed. Its kept notes can be read, deleted or exported here.";
  const CHAT_LINE = "The Leader can also propose a change in chat. You see the whole change and press Allow or Deny. Nothing changes without your answer.";
  function notesCard(m, d) {
    const notes = Array.isArray(d.notes) ? d.notes : [], draft = m.draft?.kind === "note" ? m.draft : null;
    const formAt = draft?.open ? (draft.noteId && notes.some((note) => note.id === draft.noteId) ? draft.noteId : "new") : null;
    const total = notes.reduce((sum, note) => sum + bytes(note.body), 0);
    const addLabel = draft && !draft.open && !draft.noteId && M.dirty(draft) ? "Continue the new note" : "Add note";
    return h("div", { class: "card mm-card", "data-mm-notes": "" },
      h("div", { class: "mm-head" }, h("b", {}, "Your notes"), h("span", { class: "mm-count" }, `${notes.length} of ${LIMITS.notes} notes · ${number(total)} of ${number(LIMITS.allBytes)} bytes`)),
      notes.map((note) => (formAt === note.id ? noteForm(m, notes) : noteRow(m, note))),
      draft && !draft.open && !(draft.noteId && notes.some((note) => note.id === draft.noteId)) ? draftEntry(draft) : null,
      !notes.length && formAt !== "new" ? h("p", { class: "mm-empty", "data-mm-empty": "" }, m.removed ? EMPTY_REMOVED : EMPTY) : null,
      formAt === "new" ? noteForm(m, notes) : null,
      m.removed || formAt === "new" ? null : h("div", { class: "mm-foot" }, btn(addLabel, "add", "mm-add", { cls: "primary", disabled: m.entry.status !== "ready" || !m.canWrite })));
  }
  function exportRow(m) {
    const note = m.exportNote;
    return h("div", { class: "mm-export", "data-mm-export": "" }, h("div", { class: "mm-head" }, h("b", {}, "Export")),
      h("p", { class: "mm-xhelp", "data-mm-xhelp": "" }, m.exportable ? "Saves the notes as Markdown files inside one .zip file. You choose where." : "Export is available in the desktop app."),
      h("div", { class: "wr-acts" }, btn("Export this tab", "export-tab", "mm-export-tab", { disabled: !m.exportable || Boolean(m.exporting) || !m.shownTabId }), btn("Export all tabs", "export-all", "mm-export-all", { disabled: !m.exportable || Boolean(m.exporting) })),
      note ? h("p", { class: "wr-status", role: "status", "data-tone": note.tone, "data-mm-xnote": "" }, note.text) : null);
  }
  function tabBody(m) {
    const entry = m.entry;
    if (!m.shownTabId) return [h("p", { class: "wr-note" }, "Add a tab first. Its notes show here.")];
    if (!entry || entry.status === "loading") return [h("p", { class: "wr-note", "data-mm-loading": "" }, "Reading the notes…")];
    if (entry.status !== "ready") {
      const lead = entry.status === "unavailable" ? "These notes cannot be used right now: " : "";
      return [h("div", { class: "blk soft2 wr-hold", "data-mm-hold": entry.status }, h("span", {}, `${lead}${entry.reason} Nothing here can be changed until they can be read.${m.draft ? " Your unsaved text is kept and shows again when they can be read." : ""}`), btn("Check again", "check", "mm-check", { disabled: m.reading || !m.connected })),
        m.draft ? draftLeft(m, `Your unsaved ${m.draft.kind === "handover" ? "handover" : "note"} is kept here. It cannot be saved until the notes can be read.`) : null];
    }
    return [switchCard(m, entry.data), pendingBanner(m, entry.data), handoverCard(m, entry.data), notesCard(m, entry.data)];
  }

  // THE RULE: whenever the status line (or a late note) names Reload, exactly ONE enabled Reload is on the page. The stale box and the missing-note form already carry one; every other state gets this one.
  const namesReload = (text) => /\bReload\b/.test(String(text ?? ""));
  function statusReload(m) {
    if ((!m.note?.late && !namesReload(m.note?.text)) || m.stale) return null;
    const notes = m.entry?.status === "ready" && Array.isArray(m.entry.data?.notes) ? m.entry.data.notes : [];
    const formHasOne = m.entry?.status === "ready" && m.draft?.kind === "note" && m.draft.open && m.draft.noteId && !m.draft.checking && !notes.some((note) => note.id === m.draft.noteId);
    return formHasOne ? null : btn("Reload", "reload", "mm-reload-late", { disabled: m.reading || !m.connected });
  }

  // The whole section's children, in order.
  M.sectionNodes = (m) => {
    const note = m.note, staleBox = m.stale ? h("div", { class: "blk soft2 wr-hold", "data-mm-stale": "" },
      h("span", {}, `These notes changed somewhere else.${m.draft ? " Your unsaved text is still here." : ""} Reload to see the new notes${m.draft ? ", then save again" : ""}.`), btn("Reload", "reload", "mm-reload", { disabled: m.reading || !m.connected })) : null;
    const elsewhere = m.live && !m.selected && m.entry?.status === "ready" ? h("p", { class: "wr-scopeline", "data-mm-elsewhere": "" }, "To change these notes, open this tab first.", btn("Open this tab", "open-tab", "mm-open-tab", { disabled: !m.connected })) : null;
    return [h("h3", {}, "Memory"),
      h("p", { class: "settings-help mm-intro" }, m.removed ? INTRO_REMOVED : INTRO),
      picker(m), elsewhere, staleBox,
      h("p", { class: "wr-status mm-status", role: "status", "data-tone": note?.tone ?? "", "data-mm-status": "" }, note?.text ?? ""), statusReload(m),
      ...tabBody(m), exportRow(m),
      m.removed ? null : h("p", { class: "settings-help mm-chat" }, CHAT_LINE)];
  };
})();
