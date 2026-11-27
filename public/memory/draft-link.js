// Memory manager (Settings > Memory): the link between an owner's draft and the saved note it edits. Classic script, loaded before editor.js.
// THE RULE: unknown is never a conclusion. An unavailable read, an unanswered read, a lost reply or an absent list never changes a draft's note id, draft id,
// removed flag or text, and never deletes a draft. Only a COMPLETED read of the tab's notes (status "ready") may decide that a note is there or gone.
(() => {
  "use strict";
  const M = (window.CC_MEMORY = window.CC_MEMORY ?? {});
  // A new-note draft's name for the server: made once, kept across a dropped link and every re-save, so a repeated add is recognised.
  M.newDraftId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`).slice(0, 64);

  // The draft-to-note link. Unsent or refused-unknown: a draft id, no note. Sent, answer unknown: a draft id, `sent`. Linked (the server named the note): a note id, never counted as one more.
  // A linked note seen in a completed read and then gone (deleted elsewhere), or the server saying "already added and then removed": the draft is a plain NEW-note draft again (no note id, the text kept)
  // with a FRESH draft id (the old one is refused for good), so Add note resumes it. A note the server named but the list has not shown yet is only "checking" (or "unconfirmed" after the
  // deadline) until a completed read arrives.
  M.createDraftLink = ({ details, drafts }) => {
    const inList = (tabId, noteId) => (details.get(tabId)?.data?.notes ?? []).some((item) => item.id === noteId);
    // The server named this note, so the draft is an edit of it and is no longer "removed" (a recreated note is a real note again).
    function linkTo(tabId, draft, noteId) { if (draft.kind === "note" && typeof noteId === "string" && noteId) { draft.noteId = noteId; draft.sent = false; draft.removed = false; draft.known = inList(tabId, noteId); } }
    function addAgain(draft, removed = false) { draft.draftId = M.newDraftId(); draft.sent = false; draft.known = false; draft.checking = false; draft.unconfirmed = false; draft.noteId = null; if (removed) draft.removed = true; }
    function relink(tabId) {
      if (details.get(tabId)?.status !== "ready") return; // unknown (unavailable, not loaded yet): never a deletion
      const draft = drafts.get(tabId);
      if (draft?.kind !== "note" || !draft.noteId) return;
      if (inList(tabId, draft.noteId)) { draft.known = true; draft.checking = false; draft.unconfirmed = false; } else if (draft.known || draft.checking || draft.unconfirmed) addAgain(draft, true);
    }
    return { inList, linkTo, addAgain, relink };
  };
})();
