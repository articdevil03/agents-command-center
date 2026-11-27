// Memory manager (Settings > Memory): one tab's saved notes and latest handover, read and changed only through the server's owner messages
// (server/main/memory-messages.ts): listMemory, getMemory and the eight writes, each with the revision it was shown and a request id.
// A reply settles only the request whose id it carries, and nothing shows as done before that reply. A note or handover being written is a
// draft per tab: it survives every redraw, a tab switch, a reconnect and a stale-revision refusal. The markup is view.js. Classic script.
(() => {
  "use strict";
  const M = (window.CC_MEMORY = window.CC_MEMORY ?? {});
  const listeners = new Set();
  M.listen = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  M.route = (message) => { let used = false; for (const fn of listeners) if (fn(message) === true) used = true; return used; };
  M.isStale = (text) => /changed since you (opened|read)|changed while/i.test(String(text));
  // A draft with a Save in flight or unanswered (draft.unanswered) is never clean, whatever its text: undoing back to the saved text must not let Esc or a switch erase it.
  M.dirty = (draft) => Boolean(draft) && (draft.unanswered === true || JSON.stringify([draft.title, draft.body]) !== draft.origin);
  M.CHECK_DEADLINE_MS = 8000; // how long a re-read for a named saved note may stay unanswered before the page stops saying "Checking" (a late answer is still applied)
  const friendly = (text) => { const raw = String(text || "the server refused it").replace(/^Saved notes unavailable:\s*/i, ""); return /[.!?]$/.test(raw) ? raw : `${raw}.`; };
  const REMOVED_OK = new Set(["deleteMemoryNote", "resolveMemoryCopy"]);
  const COPY = { saved: "saved", deleted: "deleted" };
  const GENERIC_DROPPED = "Not confirmed: the connection dropped. The notes are read again after reconnecting, so check them before saving again.";
  const NOTE_DROPPED = "The connection dropped. Press Save again. A note that was already saved will not be added twice.";
  const HANDOVER_DROPPED = "The connection dropped. Reload to see what was saved, then Save again if needed.";
  const CHECK_LATE = "Could not check the saved note yet. Press Reload.";
  const READ_LATE = "Could not read the notes yet. Press Check again.";

  // page: { request(payload) -> requestId | null, confirmAction, connected(), link() (the socket now), state, render(), selectTab(tabId) }.
  M.createEditor = (page) => {
    const uid = "settings";
    let chosen = null, list = { status: "idle", tabs: [] }, version = 0, painted = "", link, liveKey = "", exporting = null, exportNote = null;
    const details = new Map(); // tabId -> { status: "loading"|"ready"|"unavailable"|"error", data, reason, outdated }
    const drafts = new Map(); // tabId -> { kind: "note"|"handover", noteId, draftId, title, body, origin, open, back, unanswered, checking, unconfirmed }
    const { inList, linkTo, addAgain, relink } = M.createDraftLink({ details, drafts }); // draft-link.js
    const pending = new Map(); // requestId -> { kind: "list"|"read"|"write", tabId, type, link, ... }
    const notes = new Map(); // tabId -> { tone, text }
    const stale = new Set();
    let draftSerial = 0; // every draft gets its own token; a save reply acts only on the draft it was sent from
    const touch = () => { version += 1; };
    const section = M.h("section", { class: "settings-section mm", id: "s-memory", "data-section": "memory", "data-mm-editor": uid });

    const liveTabs = () => (page.state?.projects ?? []).flatMap((project) => (project.tabs ?? []).map((tab) => ({ tabId: tab.id, tabName: tab.name, projectName: project.name })));
    const isLive = (tabId) => liveTabs().some((tab) => tab.tabId === tabId);
    const listed = (tabId) => (list.tabs ?? []).find((tab) => tab.tabId === tabId);
    function shownTabId() {
      if (chosen && (isLive(chosen) || listed(chosen))) return chosen;
      chosen = null;
      const selected = page.state?.selectedTabId;
      return selected && isLive(selected) ? selected : liveTabs()[0]?.tabId ?? list.tabs?.[0]?.tabId ?? null;
    }
    const busy = (tabId, kind) => [...pending.values()].some((item) => item.tabId === tabId && item.kind === kind && !item.late);
    const writingType = (tabId) => [...pending.values()].find((item) => item.tabId === tabId && item.kind === "write")?.type ?? null;
    function canWrite(tabId, type) {
      const entry = details.get(tabId);
      if (!page.connected() || entry?.status !== "ready" || busy(tabId, "write")) return false;
      return isLive(tabId) ? page.state?.selectedTabId === tabId : REMOVED_OK.has(type);
    }

    // ---- requests and replies ----
    function send(payload, meta) {
      if (!page.connected()) return null;
      const requestId = page.request(payload);
      if (requestId) pending.set(requestId, { ...meta, link: page.link() });
      if (requestId && meta.kind === "read") setTimeout(() => expire(requestId), M.CHECK_DEADLINE_MS); // EVERY read the page starts has the deadline (initial, Reload, checking, refresh)
      return requestId;
    }
    // A read that is not answered in time: "Checking" or "Reading" ends with a neutral line and Reload (or Check again) works again. No draft changes (unknown, not deleted);
    // the old request stays registered, so a late answer is still applied normally.
    function expire(requestId) {
      const item = pending.get(requestId);
      if (!item || item.late) return;
      item.late = true;
      const draft = drafts.get(item.tabId), entry = details.get(item.tabId);
      if (draft?.checking) { draft.checking = false; draft.unconfirmed = true; notes.set(item.tabId, { tone: "info", text: CHECK_LATE, late: true }); }
      else if (entry?.status === "loading") details.set(item.tabId, { status: "error", reason: READ_LATE });
      else if (stale.has(item.tabId) || draft) notes.set(item.tabId, { tone: "info", text: CHECK_LATE, late: true }); // the page shows a Reload button whenever this line is up (view.js statusReload)
      touch(); page.render();
    }
    // A new socket means what was sent before may never have arrived: nothing in flight is trusted, and everything is read again.
    function checkLink() {
      const now = page.connected() ? page.link() : null;
      for (const [requestId, item] of pending) {
        if (now && item.link === now) continue;
        pending.delete(requestId); touch();
        if (item.kind === "read" && drafts.get(item.tabId)) drafts.get(item.tabId).checking = false; // the check will not arrive: Reload checks again
        if (item.kind !== "write") continue;
        // The server may or may not have saved it. The page never claims it did: a note or handover Save keeps its draft (and the note's draft id), and the owner presses Save again.
        const draft = item.draftToken === undefined ? null : drafts.get(item.tabId);
        const mine = Boolean(draft) && draft.token === item.draftToken;
        notes.set(item.tabId, { tone: "bad", text: !mine ? GENERIC_DROPPED : item.type === "editMemoryHandover" ? HANDOVER_DROPPED : NOTE_DROPPED });
      }
      if (now === link) return;
      link = now; list.outdated = true; for (const entry of details.values()) entry.outdated = true; touch();
    }
    function loadList() {
      if ((list.status === "ready" && !list.outdated) || [...pending.values()].some((item) => item.kind === "list")) return;
      if (send({ type: "listMemory" }, { kind: "list", tabId: null })) { if (list.status !== "ready") list.status = "loading"; list.outdated = false; touch(); }
    }
    function loadTab(tabId, explicit = false) {
      const entry = details.get(tabId);
      if (!tabId || busy(tabId, "read") || (!explicit && entry && !entry.outdated)) return false;
      if (!send({ type: "getMemory", tabId }, { kind: "read", tabId, explicit: explicit || entry?.status !== "ready" })) return false;
      if (!entry) details.set(tabId, { status: "loading" }); else entry.outdated = false;
      touch();
      return true;
    }
    // A draft is written against what was shown: a newer copy never replaces the view silently, the owner reloads.
    function put(tabId, reply, explicit) {
      const before = details.get(tabId);
      if (!explicit && drafts.has(tabId) && before?.status === "ready" && reply.available !== false && reply.revision !== before.data.revision) { stale.add(tabId); return; }
      details.set(tabId, reply.available === false ? { status: "unavailable", reason: friendly(reply.reason ?? "the file could not be read") } : { status: "ready", data: reply });
      if (explicit) { stale.delete(tabId); relink(tabId); }
    }
    function accept(mine, reply) {
      if (mine.kind === "list") { list = { status: "ready", tabs: Array.isArray(reply.tabs) ? reply.tabs : [], outdated: false }; return; }
      put(mine.tabId, reply, mine.explicit || mine.kind === "write");
      if (mine.kind !== "write") return;
      list.outdated = true;
      const done = mine.done(reply), draft = drafts.get(mine.tabId), sent = mine.sent;
      // The answer settles what was SENT. Text typed after pressing Save is newer: it stays in the editor and is never erased.
      // The reply acts on a draft only when it is the very draft the request came from (its token), never on another that happens to hold the same text.
      const mineDraft = Boolean(draft && sent) && mine.draftToken !== undefined && draft.token === mine.draftToken;
      const typedMore = mineDraft && (draft.title !== sent.title || draft.body !== sent.body);
      const more = mine.closes?.(reply) && typedMore ? " The first part was saved. Your newer typing is still here and is not saved yet." : "";
      notes.set(mine.tabId, { tone: done.tone, text: `${done.text}${reply.notice ? ` ${reply.notice}` : ""}${more}` });
      // An add the server answered names its note (reply.noteId: first add, already or updated): the draft becomes an edit of THAT note, never a guess from the list.
      if (mineDraft) draft.unanswered = false;
      if (mineDraft && mine.type === "addMemoryNote") linkTo(mine.tabId, draft, reply.noteId);
      if (more) {
        draft.origin = JSON.stringify([sent.title, sent.body]);
        refocus(mine.focus);
      } else if (mine.closes?.(reply)) { if (mineDraft) { drafts.delete(mine.tabId); focusKey(draft.back ?? mine.focus); } }
      else refocus(mine.focus);
    }
    function failed(mine, text, noteId) {
      if (mine.kind === "list") { list = { ...list, status: list.tabs?.length ? "ready" : "error", reason: friendly(text) }; return; }
      const entry = details.get(mine.tabId);
      if (mine.kind === "read") {
        if (drafts.get(mine.tabId)) drafts.get(mine.tabId).checking = false;
        if (entry?.status !== "ready") details.set(mine.tabId, { status: "error", reason: `Could not read the notes: ${friendly(text)}` });
        else notes.set(mine.tabId, { tone: "bad", text: `Could not read the notes again: ${friendly(text)}` });
        return;
      }
      // A refusal for a draft the server never saved means nothing was applied: the draft counts again like a fresh one. A refusal for a draft it DID save names the note:
      // the draft becomes an edit of that note and keeps working (it is never counted as one more note).
      const refused = mine.draftToken === undefined ? null : drafts.get(mine.tabId);
      if (refused && refused.token === mine.draftToken) {
        refused.unanswered = false;
        if (typeof noteId === "string" && refused.kind === "note") { linkTo(mine.tabId, refused, noteId); refused.checking = !refused.known && loadTab(mine.tabId, true); } // the list is read again; until it arrives the page says "checking", never "deleted"
        else if (refused.kind === "note" && refused.draftId && /already added and then removed/i.test(text)) addAgain(refused);
        else refused.sent = false;
      }
      // A stale refusal keeps the owner's draft exactly as typed; only the banner and the Reload button are new.
      if (M.isStale(text)) { stale.add(mine.tabId); notes.set(mine.tabId, { tone: "bad", text: "Not saved: these notes changed somewhere else." }); refocus("mm-reload"); return; }
      notes.set(mine.tabId, { tone: "bad", text: `${mine.failText ?? "Not saved"}: ${friendly(text)}` });
      refocus(mine.focus);
    }
    // Another window, the Leader's approved proposal or a Save changed a tab's notes.
    function onChanged(message) {
      list.outdated = true; touch();
      const entry = details.get(message.tabId);
      if (!entry || busy(message.tabId, "write")) return; // our own write: its reply settles it
      if (entry.status === "ready" && message.available !== false && message.revision === entry.data.revision) return;
      if (drafts.has(message.tabId) && entry.status === "ready") stale.add(message.tabId); else entry.outdated = true;
    }
    function onState(state) {
      const key = JSON.stringify((state?.projects ?? []).map((project) => [project.name, (project.tabs ?? []).map((tab) => [tab.id, tab.name])]));
      if (key !== liveKey) { liveKey = key; list.outdated = true; touch(); }
    }
    function onMessage(message) {
      if (message?.type === "memoryChanged" && typeof message.tabId === "string") { onChanged(message); return true; }
      if (message?.type === "state") { onState(message); return false; }
      const mine = typeof message?.requestId === "string" ? pending.get(message.requestId) : null;
      if (!mine || (message.type !== "error" && message.type !== (mine.kind === "list" ? "memoryList" : "memory"))) return false;
      pending.delete(message.requestId); touch();
      if (mine.kind === "read" && notes.get(mine.tabId)?.late) notes.delete(mine.tabId); // a read was answered: "Could not check yet. Press Reload." is no longer true (only that line; a draft's protected fields are not touched here)
      if (message.type === "error") failed(mine, String(message.message ?? ""), message.noteId); else accept(mine, message);
      return true;
    }
    M.listen(onMessage);

    // ---- writes ----
    function write(tabId, type, fields, meta) {
      const entry = details.get(tabId);
      if (!canWrite(tabId, type)) return false;
      const requestId = send({ type, tabId, expectedRevision: entry.data.revision, ...fields }, { kind: "write", tabId, type, ...meta });
      const flying = requestId && meta.draftToken !== undefined ? drafts.get(tabId) : null;
      if (flying && flying.token === meta.draftToken) flying.unanswered = true;
      notes.set(tabId, requestId ? { tone: "info", text: meta.sending } : { tone: "bad", text: "Not sent: Command Center is not connected." });
      touch(); page.render();
      return Boolean(requestId);
    }
    const plain = (text) => ({ tone: "ok", text });
    const copyLine = (label, copy) => (!copy ? "" : COPY[copy.status] ? `${label}: ${COPY[copy.status]}.` : `${label}: ${copy.status === "failed" ? "not changed, " : ""}${friendly(copy.reason ?? copy.status)}`);
    // The server decides what a change did (reply.outcome: applied, partial or refused, from memory-outcome.ts); the page only words it, from that field alone.
    const UNCLEAR = "Not confirmed: the answer was not understood. Reload to see what was saved.";
    const worded = (reply, words) => (words[reply.outcome] === undefined ? { tone: "bad", text: UNCLEAR } : { tone: reply.outcome === "applied" ? "ok" : "bad", text: words[reply.outcome] });
    const handoverDone = (good, none = "Not saved.") => (reply) => {
      const result = reply.changeResult ?? {}, recorded = result.recorded?.ok === false && result.recorded.reason !== result.project?.reason ? friendly(result.recorded.reason) : "";
      const lines = [copyLine("Project copy", result.project), copyLine("Vault copy", result.vault), recorded].filter(Boolean).join(" ");
      return worded(reply, { applied: `${good} ${lines}`, partial: `Saved only in part. ${lines}`, refused: `${none} ${lines}` });
    };
    const retryDone = (reply) => {
      const results = reply.retry?.results ?? [], said = { done: "done", left: "left in place", failed: "failed again" };
      const lines = results.map((item) => `The ${item.kind} copy: ${said[item.status] ?? item.status}${item.reason ? ` (${String(item.reason).replace(/\.$/, "")})` : ""}.`).join(" ") || "Nothing was waiting.";
      return worded(reply, { applied: lines, partial: lines, refused: lines });
    };
    function save(tabId) {
      const entry = details.get(tabId), draft = drafts.get(tabId);
      if (!draft || entry?.status !== "ready" || busy(tabId, "write")) return; // one request per press, also against a double click
      const d = entry.data;
      if (draft.kind === "handover") {
        if (M.handoverProblem(draft.body) || d.handover?.state !== "present") return;
        write(tabId, "editMemoryHandover", { sourceHash: d.handover.hash, content: draft.body }, { sending: "Saving the handover…", focus: "mm-save", draftToken: draft.token, sent: { title: draft.title, body: draft.body }, done: handoverDone("Handover saved."), closes: (reply) => reply.changeResult?.project?.status === "saved" });
        return;
      }
      if (M.noteProblem(draft, d.notes)) return;
      const note = { title: draft.title.trim(), body: draft.body }, exists = Boolean(draft.noteId) && d.notes.some((item) => item.id === draft.noteId);
      // An edit whose note is gone became an add when the page read the tab (relink): it already holds its own fresh draft id, so a repeated Save never adds twice.
      const sentIt = write(tabId, exists ? "editMemoryNote" : "addMemoryNote", exists ? { noteId: draft.noteId, note } : { note, ...(draft.draftId ? { draftId: draft.draftId } : {}) }, { sending: "Saving the note…", focus: "mm-save", draftToken: draft.token, sent: { title: draft.title, body: draft.body },
        done: (reply) => plain(reply.already ? `Already saved “${note.title}”.` : `${exists || reply.updated ? "Saved" : "Added"} “${note.title}”.`), closes: () => true });
      // Sent once, its answer may be lost: from now on the page does not count this draft as one more note (the server says already, updated or a plain refusal).
      if (sentIt && !exists && draft.draftId) draft.sent = true;
    }
    async function copyDraft(tabId) {
      let ok = true;
      try { await navigator.clipboard.writeText(drafts.get(tabId)?.body ?? ""); } catch { ok = false; }
      notes.set(tabId, ok ? { tone: "ok", text: "Copied." } : { tone: "bad", text: "Could not copy. Select the text and copy it." }); touch(); page.render();
    }
    function openForm(tabId, kind, note, opener) {
      const d = details.get(tabId)?.data, draft = drafts.get(tabId), noteId = kind === "note" ? note?.id ?? null : null;
      const same = draft && draft.kind === kind && (draft.noteId ?? null) === noteId;
      const open = () => {
        if (!same) {
          const title = note?.title ?? "", body = kind === "handover" ? d.handover.content : note?.body ?? "";
          drafts.set(tabId, { token: `${++draftSerial}:${noteId ?? "new"}`, kind, noteId, known: Boolean(noteId), title, body, origin: JSON.stringify([title, body]), draftId: kind === "note" && !noteId ? M.newDraftId() : null, open: true, back: opener?.dataset.focusKey ?? null });
        }
        drafts.get(tabId).open = true; touch(); page.render(); focusKey(kind === "handover" ? "mm-hbody" : "mm-title");
      };
      if (draft && !same && M.dirty(draft)) page.confirmAction({ title: "Discard your unsaved changes?", body: `Your changes to ${draft.kind === "handover" ? "the handover" : `“${draft.title.trim() || "the new note"}”`} are not saved. Opening another editor removes them.`, ok: "Discard", danger: true }, open, opener);
      else open();
    }
    function closeForm(tabId, keepDirty) {
      const draft = drafts.get(tabId);
      if (!draft) return;
      if (keepDirty && M.dirty(draft)) draft.open = false; else drafts.delete(tabId);
      touch(); page.render(); focusKey(draft.back ?? (draft.kind === "handover" ? "mm-hedit" : "mm-add"));
    }
    const confirmThen = (opener, options, run) => page.confirmAction({ danger: true, ...options }, run, opener);
    function act(name, id, opener) {
      const tabId = shownTabId(), entry = details.get(tabId), d = entry?.data, note = d?.notes?.find((item) => item.id === id);
      if (name === "reload" || name === "check") { stale.delete(tabId); notes.delete(tabId); loadTab(tabId, true); touch(); page.render(); return; }
      if (name === "open-tab") { page.selectTab(tabId); return; }
      if (name === "export-tab" || name === "export-all") { runExport(name === "export-all" ? { all: true } : { tab: tabId }); return; }
      if (name === "cancel") { closeForm(tabId, false); return; } // a retained draft can be copied or discarded while the notes cannot be read
      if (name === "hcopy") { copyDraft(tabId); return; }
      if (entry?.status !== "ready") return;
      if (name === "add") { openForm(tabId, "note", null, opener); return; }
      if (name === "edit" && note) { openForm(tabId, "note", note, opener); return; }
      if (name === "hedit" && d.handover?.state === "present") { openForm(tabId, "handover", null, opener); return; }
      if (name === "resume" && drafts.has(tabId)) { drafts.get(tabId).open = true; touch(); page.render(); focusKey(drafts.get(tabId).kind === "handover" ? "mm-hbody" : "mm-title"); return; }
      if (name === "save") { save(tabId); return; }
      if (name === "enabled") { write(tabId, "setMemoryEnabled", { enabled: !d.enabled }, { sending: d.enabled ? "Turning saved notes off…" : "Turning saved notes on…", focus: "mm-switch", failText: "The switch was not changed", done: (reply) => plain(reply.enabled ? "Saved notes are on for this tab." : "Saved notes are off for this tab.") }); return; }
      if (name === "delete" && note) {
        confirmThen(opener, { title: `Delete “${note.title}”?`, body: "This removes the note from this tab's memory. A reply already running keeps what it started with.", ok: "Delete" },
          () => write(tabId, "deleteMemoryNote", { noteId: note.id }, { sending: "Deleting…", focus: "mm-add", failText: "Not deleted", done: () => plain(`Deleted “${note.title}”.`) }));
        return;
      }
      if (name === "hdelete" && d.handover?.state === "present") {
        const shared = d.handover.source === "shared", hash = d.handover.hash;
        confirmThen(opener, shared ? { title: "Hide the shared handover for this tab?", body: "The shared file stays for the other tabs. This tab stops using it until the next Save.", ok: "Hide it" }
          : { title: "Delete the latest handover?", body: "This deletes the handover file in this tab's folder and the vault copy the app made. The next Save writes a new one.", ok: "Delete" },
        () => write(tabId, "deleteMemoryHandover", { sourceHash: hash }, { sending: "Deleting the handover…", focus: "mm-hdelete", failText: "Not deleted", done: handoverDone(shared ? "Hidden for this tab." : "Handover deleted.", "Not deleted.") }));
        return;
      }
      if (name === "retry-copies") { write(tabId, "retryMemoryCopies", {}, { sending: "Trying the copies again…", focus: "mm-retry", failText: "Not retried", done: retryDone }); return; }
      if (name === "resolve" && d.pendingCopies?.some((item) => item.id === id)) {
        confirmThen(opener, { title: "Stop tracking this copy?", body: "Its file is left exactly as it is and is not tried again.", ok: "Stop tracking", danger: false },
          () => write(tabId, "resolveMemoryCopy", { pendingId: id }, { sending: "Saving…", focus: "mm-pick", failText: "Not changed", done: (reply) => worded(reply, { applied: "That copy is no longer tracked. Its file was left as it is." }) }));
      }
    }

    // ---- export (desktop app only: the preload's Save As; a plain browser has no way to save it) ----
    const exporter = () => (window.cc?.canSaveMemoryExport === true && typeof window.cc.saveMemoryExport === "function" ? window.cc : null);
    async function runExport(request) {
      const cc = exporter();
      if (!cc || exporting) return;
      exporting = request; exportNote = { tone: "info", text: "Choose where to save the file…" }; touch(); page.render();
      let result;
      try { result = await cc.saveMemoryExport(request); } catch { result = { ok: false, reason: "The export could not be saved." }; }
      exporting = null;
      // An incomplete export is never shown as plain success: what the zip does not hold is said next to the saved name.
      const left = result?.ok === true && Array.isArray(result.leftOut) ? result.leftOut.filter((line) => typeof line === "string" && line).slice(0, 10) : [];
      const saved = typeof result?.name === "string" && result.name ? `Saved ${result.name}.` : "Saved.";
      exportNote = result?.ok === true ? { tone: left.length ? "bad" : "ok", text: left.length ? `${saved} Left out: ${left.join("; ")}.` : saved }
        : result?.canceled ? { tone: "info", text: "Export cancelled. Nothing was saved." }
          : result?.alreadyOpen ? { tone: "bad", text: "An export window is already open. Finish that one first." }
            : { tone: "bad", text: `Not exported: ${friendly(result?.reason ?? "the export failed")}` };
      touch(); page.render(); focusKey(request.all ? "mm-export-all" : "mm-export-tab");
    }

    // ---- focus ----
    function focusKey(key) { if (key) requestAnimationFrame(() => section.querySelector(`[data-focus-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: false })); }
    function refocus(key) { requestAnimationFrame(() => { const lost = !document.activeElement || document.activeElement === document.body; if (lost) focusKey(key); }); }

    // ---- drawing: rebuilt only when something it shows changed, so typing, the caret and scroll positions are never disturbed ----
    function mergedTabs() {
      const info = new Map((list.tabs ?? []).map((tab) => [tab.tabId, tab]));
      const live = liveTabs().map((tab) => ({ ...info.get(tab.tabId), ...tab, removed: false }));
      return [...live, ...(list.tabs ?? []).filter((tab) => !isLive(tab.tabId)).map((tab) => ({ ...tab, removed: true }))];
    }
    function model(tabId) {
      const entry = details.get(tabId) ?? null, live = isLive(tabId);
      return { uid, connected: page.connected(), tabs: mergedTabs(), shownTabId: tabId, entry, draft: drafts.get(tabId) ?? null, drafts, note: notes.get(tabId) ?? null, stale: stale.has(tabId),
        live, removed: Boolean(tabId) && !live, selected: page.state?.selectedTabId === tabId, writingType: writingType(tabId), reading: busy(tabId, "read"),
        canWrite: canWrite(tabId, "addMemoryNote"), canDelete: canWrite(tabId, "deleteMemoryNote"), exportable: Boolean(exporter()), exporting, exportNote };
    }
    function render() {
      checkLink();
      const tabId = shownTabId();
      loadList();
      if (tabId) loadTab(tabId);
      const own = drafts.get(tabId); // the protected fields of the shown draft, readable by the page tests (never the text)
      section.dataset.mmDraftState = own ? JSON.stringify({ kind: own.kind, noteId: own.noteId ?? null, draftId: own.draftId ?? null, removed: Boolean(own.removed) }) : "";
      const signature = JSON.stringify([version, page.connected(), page.state?.selectedTabId ?? null, tabId, liveKey, Boolean(exporter())]);
      if (signature === painted && section.childElementCount) return section;
      painted = signature;
      const scroll = new Map([...section.querySelectorAll("[data-mm-scroll]")].map((el) => [el.dataset.mmScroll, el.scrollTop]));
      section.replaceChildren(...M.sectionNodes(model(tabId)).filter(Boolean));
      for (const el of section.querySelectorAll("[data-mm-scroll]")) if (scroll.get(el.dataset.mmScroll)) el.scrollTop = scroll.get(el.dataset.mmScroll);
      return section;
    }
    // Counters, the reason Save is held and the Unsaved mark follow the typing in place.
    function refreshForm() {
      const tabId = shownTabId(), draft = drafts.get(tabId), d = details.get(tabId)?.data;
      if (!draft || !d) return;
      const set = (selector, text) => { const el = section.querySelector(selector); if (el && el.textContent !== text) el.textContent = text; };
      const why = draft.kind === "handover" ? M.handoverProblem(draft.body) : M.noteProblem(draft, d.notes);
      if (draft.kind === "handover") { set('[data-mm-count="hbody"]', M.counts.hbody(draft)); section.querySelector('[data-mm-count="hbody"]')?.toggleAttribute("data-over", M.bytes(draft.body) > M.LIMITS.handoverBytes); }
      else {
        set('[data-mm-count="title"]', M.counts.title(draft)); set('[data-mm-count="body"]', M.counts.body(draft)); set("[data-mm-limits]", M.counts.limits(draft, d.notes));
        section.querySelector('[data-mm-count="body"]')?.toggleAttribute("data-over", M.bytes(draft.body) > M.LIMITS.noteBytes);
      }
      set("[data-mm-ferr]", why);
      const button = section.querySelector('[data-mm="save"]'); if (button) button.disabled = Boolean(why) || !canWrite(tabId, "addMemoryNote");
      const head = section.querySelector("[data-mm-form] .wr-fhead"), mark = head?.querySelector("[data-mm-dirty]");
      if (head && M.dirty(draft) && !mark) head.append(M.h("span", { class: "wr-dirty", "data-mm-dirty": "" }, "Unsaved changes"));
      if (mark && !M.dirty(draft)) mark.remove();
    }

    // ---- events, bound once on the section, which is never replaced ----
    section.addEventListener("click", (event) => {
      const button = event.target.closest?.("button[data-mm]");
      if (!button || button.disabled || !section.contains(button)) return;
      act(button.dataset.mm, button.dataset.mmId, button);
    });
    section.addEventListener("change", (event) => {
      if (event.target.dataset?.mm !== "pick") return;
      chosen = event.target.value || null; touch(); page.render(); focusKey("mm-pick");
    });
    section.addEventListener("input", (event) => {
      const field = event.target.dataset?.mmField, draft = drafts.get(shownTabId());
      if (!field || !draft) return;
      draft[field === "title" ? "title" : "body"] = event.target.value;
      refreshForm();
    });
    section.addEventListener("keydown", (event) => {
      const tabId = shownTabId(), draft = drafts.get(tabId);
      if (!draft?.open || !event.target.closest?.("[data-mm-form]")) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeForm(tabId, true); return; }
      if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
      if (event.ctrlKey || event.metaKey) { event.preventDefault(); save(tabId); return; }
      if (event.target.dataset?.mmField === "title") { event.preventDefault(); focusKey("mm-body"); }
    });
    return { render, section: () => section, onMessage, hasDraft: () => drafts.size > 0 };
  };
})();
