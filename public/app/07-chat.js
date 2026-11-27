// Command Center page script, part 7 of 12: the chat. Ordered classic scripts (index.html loads public/app/*.js in name order) share one scope.
  "use strict";
  function meName() { return "You"; }
  function contextLine(tab) {
    const context = Number(tab?.leaderUsage?.contextTokens);
    const window = Number(tab?.leaderUsage?.contextWindow);
    if (tab?.leaderUsage?.contextTokens === null || tab?.leaderUsage?.contextTokens === undefined || !Number.isFinite(context) || !Number.isFinite(window) || window <= 0) return "not reported yet";
    return `${Math.max(0, Math.min(100, context / window * 100)).toFixed(1)}% of ${fmtK(window)} (estimate from the last turn)`;
  }
  function savedLabel(tab) {
    const meta = chatMeta.get(tab.id) ?? {};
    const revision = Number.isSafeInteger(meta.revision) ? meta.revision : tab.chatRevision;
    const savedRevision = Number.isSafeInteger(meta.savedRevision) ? meta.savedRevision : tab.savedRevision;
    if (!Number.isSafeInteger(revision) || !Number.isSafeInteger(savedRevision)) return "";
    if (revision === savedRevision) return revision === 0 ? "Nothing to save yet" : tab.vaultCopyNeedsAttention ? "Saved · vault copy needs attention" : "Saved";
    const at = meta.lastAt ?? transcript(tab).at(-1)?.at;
    if (Number.isFinite(at) && at > 0) return `Not saved since ${clockTime(at)}`;
    return "Not saved yet";
  }
  // The server decides whether Save can run (tab.save from server/main/save-handover.ts saveEligibility): the button follows it, and a refusal
  // that is not a calm state is said in words under the status line, never only in a tooltip.
  const SAVE_WHY = {
    "waiting-approval": "Save waits: answer the approval above the message box first.",
    "no-leader": "Save needs the leader running. Send a message first, then save.",
    "read-first": "Send a message first. The leader must read the saved handover, or Save would overwrite it.",
  };
  function saveBlock(tab) {
    const save = tab?.save;
    if (!save || save.eligible !== false) return null;
    return { calm: save.state === "saving" || save.state === "nothing-new", text: SAVE_WHY[save.state] ?? cap(String(save.reason ?? "Save is not available right now")) };
  }
  // The last Save's receipt (tab.saveReceipt): this project's copy, the vault copy and the daily note, each reported on its own.
  function receiptHtml(receipt) {
    const part = (tone, text) => `<span class="${tone}">${esc(text)}</span>`;
    const local = receipt.local?.status === "saved" ? part("ok", "Saved in this project") : part("bad", `Not saved in this project${receipt.local?.reason ? `: ${receipt.local.reason}` : ""}`);
    const vault = receipt.vault?.status === "saved" ? part("ok", "Vault copy saved") : receipt.vault?.status === "failed" ? part("bad", `Vault copy needs attention${receipt.vault.reason ? `: ${receipt.vault.reason}` : ""}`)
      : part("", /plan/i.test(receipt.vault?.reason ?? "") ? "No vault copy in Plan only" : "No vault copy: no vault is connected");
    return `${local}${vault}${part("", "Daily note link not added")}`;
  }
  function renderSaveLine(tab, blocked, dirty, saving) {
    const line = $("saveLine"), receipt = tab.saveReceipt;
    let html = "";
    if (blocked && !blocked.calm) html = `<span class="warn">${esc(blocked.text)}</span>`;
    else if (!saving && tab.save?.state === "plan-local-only") html = "<span>Plan only: Save writes in this project only. The vault copy is not written.</span>";
    else if (!saving && !dirty && receipt?.local) html = receiptHtml(receipt);
    if (line.dataset.html !== html) { line.dataset.html = html; line.innerHTML = html; }
    line.hidden = !html;
  }
  function renderSaveArea(tab) {
    const status = $("saveSt"), button = $("saveBtn"), save = saveStates.get(tab.id), saving = savePending.has(tab.id) || tab.save?.state === "saving";
    const label = savedLabel(tab), dirty = /^Not saved/.test(label), refused = saveBlock(tab);
    // An empty new chat has nothing to save whatever the reason: that is calm, not something to explain.
    const blocked = refused && label === "Nothing to save yet" ? { ...refused, calm: true } : refused;
    const word = saving ? "Saving…" : save?.status === "failed" ? "Save failed" : save?.status === "unknown" ? "Save not confirmed" : tab.save?.state === "nothing-new" && label !== "Nothing to save yet" ? "Nothing new to save" : label;
    status.className = `savest${save?.status === "failed" ? " bad" : (dirty && !saving) || save?.status === "unknown" ? " warn" : ""}`;
    const split = word.match(/^(Not saved)( since .+)$/);
    status.innerHTML = `${saving ? '<span class="spin" aria-hidden="true"></span>' : ""}${split ? `${esc(split[1])}<span class="sw2">${esc(split[2])}</span>` : esc(word)}`;
    status.title = `${word}${save?.message ? `. ${save.message}` : ""}`;
    button.disabled = saving || Boolean(blocked);
    button.innerHTML = `${ICONS.save}${save && !blocked ? "Retry save" : "Save"}${dirty && !saving && !blocked ? '<span class="udot" aria-hidden="true"></span>' : ""}`;
    button.title = `${blocked ? `${blocked.text} ` : save?.message ? `${save.message}. ` : ""}Saves the handover to ${tab.folder}${tab.folder?.includes("/") ? "/" : "\\"}.command-center${tab.folder?.includes("/") ? "/" : "\\"}${tab.id}${tab.folder?.includes("/") ? "/" : "\\"}RESUME.md`;
    button.setAttribute("aria-label", `${save && !blocked ? "Retry save" : "Save"}. ${word}${blocked && !blocked.calm ? `. ${blocked.text}` : ""}`);
    renderSaveLine(tab, blocked, dirty, saving);
  }
  function startSave(tab) {
    if (!tab || savePending.has(tab.id)) return;
    savePending.add(tab.id); saveStates.delete(tab.id); renderStage();
    if (!send({ type: "save", tabId: tab.id })) { savePending.delete(tab.id); renderStage(); }
  }
  function chatMenu(anchor) {
    const tab = currentTab(); if (!tab) return;
    const name = leaderName(tab);
    makeMenu($("ctxPop"), anchor, [
      { label: "Past sessions", sub: `Saved sessions with ${name}, and runs from earlier crews`, attrs: 'data-session-action="history"', run: () => showLeaderHistory(tab) },
      { label: "Clear chat", danger: true, sub: `Asks first. Stops ${name} and starts fresh`, keepFocusAway: true, attrs: 'data-session-action="clear"', run: () => clearConfirmMenu(anchor) },
      { hr: true },
      { hint: `${name}'s context: ${contextLine(tab)}`, attrs: `data-context-meter title="${esc(contextLine(tab))}"` },
    ], "Chat options");
  }
  function clearConfirmMenu(anchor) {
    const tab = currentTab(); if (!tab) return;
    const name = leaderName(tab), label = savedLabel(tab), dirty = /^Not saved/.test(label), saved = Number(tab.savedRevision) > 0;
    makeMenu($("ctxPop"), anchor?.isConnected ? anchor : $("chatMore"), [
      { hint: tab.chatProblem
        ? "Clear moves the damaged chat file aside as a copy and starts a fresh chat. This cannot be undone."
        : `${dirty ? `${label}. ` : ""}Clear stops ${name} and starts a fresh chat. ${saved ? `${name} reads the saved handover first.` : "Nothing is saved yet, so the fresh chat has no handover."} You can undo for 10 seconds.` },
      ...(dirty ? [{ label: "Save first", sub: "Then clear it yourself", run: () => startSave(tab) }] : []),
      { label: "Clear chat", danger: true, attrs: "data-clear-confirm", run: () => send({ type: "clear", tabId: tab.id }) },
      { label: "Cancel", attrs: "data-clear-cancel", run: () => {} },
    ], "Clear chat?");
  }

  // ---------- chat ----------
  function transcript(tab) { return transcripts.get(tab.id) ?? []; }
  function messageRole(message) { return message.role ?? message.kind ?? message.type ?? "assistant"; }
  function messageText(message) { return message.text ?? message.content ?? message.message ?? ""; }
  function attachmentList(tabId) { return attachmentsByTab.get(tabId) ?? []; }
  function noteTextEdit(tabId) { textVersionByTab.set(tabId, (textVersionByTab.get(tabId) ?? 0) + 1); }
  // Only a send still on its way locks the composer: while the leader replies a message is queued instead (see queueComposer).
  function chatSendLocked(tabId) { return pendingChatByTab.has(tabId); }
  function newChatRequestId() {
    let requestId;
    do { requestId = crypto.randomUUID().replaceAll("-", ""); } while (chatRequestsById.has(requestId));
    return requestId;
  }
  function newRequestId() { return crypto.randomUUID().replaceAll("-", ""); }
  function listedActions() {
    const settings = serverState?.settings ?? {};
    return [
      ...Object.values(settings.tools ?? {}).map((item) => item?.action),
      settings.github?.action, settings.preferenceAction,
      ...Object.values(settings.skills ?? {}).map((item) => item?.action),
      ...Object.values(settings.permissionActions ?? {}),
      ...Object.values(settings.uploads ?? {}),
      ...Object.values(serverState.requestActions ?? {}),
      ...allTabs().map(({ tab }) => tab.permissionAction),
    ];
  }
  function actionStateFor(requestId) {
    if (!requestId || !serverState) return null;
    const finished = [...settingsActionResults.values(), ...permissionActionResults.values(), ...requestActionResults.values()].find((item) => item.requestId === requestId);
    if (finished) return finished;
    const listed = listedActions().find((item) => item?.requestId === requestId);
    if (listed) return listed;
    return null;
  }
  function actionStatusMarkup(key) {
    const requestId = settingsActionId(key);
    if (!requestId) return '<span class="action-status" aria-live="polite"></span>';
    const state = actionStateFor(requestId);
    const status = state?.status ?? "running";
    return `<span class="action-status" data-status="${esc(status)}" data-status-for="${esc(requestId)}" aria-live="polite">${esc(state?.message ?? (status === "running" ? "Working" : ""))}</span>`;
  }
  const settingsSubmits = new Map();
  const settingsEdits = new Set();
  const savedBy = { "vault-save": ["vault-path"], "folder-save": ["default-folder"], "plugin-add": ["plugin-name"], "acp-add": ["acp-name", "acp-command"], ...Object.fromEntries(["claude", "codex", "opencode", "gemini"].map((cli) => [`mcp-add-${cli}`, [`mcp-name-${cli}`, `mcp-command-${cli}`]])) };
  function sendSettingsAction(key, payload) {
    const requestId = newRequestId();
    if (!send({ ...payload, requestId })) return null;
    if (savedBy[key]) settingsSubmits.set(key, { requestId, fields: new Map((savedBy[key] ?? []).map((field) => [field, $("setBody").querySelector(`[data-focus-key="${field}"]`)?.value])) });
    pendingSettingsActions.set(key, requestId);
    return requestId;
  }
  function abandonChatOnTabSwitch(tabId) {
    const requestId = pendingChatByTab.get(tabId);
    if (!requestId) return;
    pendingChatByTab.delete(tabId);
    const request = chatRequestsById.get(requestId);
    if (!request) return;
    if (request.sent) request.status = "abandoned";
    else chatRequestsById.delete(requestId);
  }
  function settleChatRequest(request, accepted) {
    if (chatRequestsById.get(request.requestId) !== request) return;
    // A queued message that was sent or steered: it leaves the queue when the server took it, otherwise it waits where it was.
    if (request.queueItem) {
      chatRequestsById.delete(request.requestId);
      request.queueItem.state = "waiting"; request.queueItem.requestId = null;
      if (accepted) removeQueued(request.tabId, request.queueItem);
      if (currentTab()?.id === request.tabId) { renderQueue(); updateChatLoading(request.tabId); }
      return;
    }
    const anotherRequestIsPending = pendingChatByTab.get(request.tabId) !== undefined
      && pendingChatByTab.get(request.tabId) !== request.requestId;
    chatRequestsById.delete(request.requestId);
    if (pendingChatByTab.get(request.tabId) === request.requestId) pendingChatByTab.delete(request.tabId);
    if (accepted && !anotherRequestIsPending) {
      if ((textVersionByTab.get(request.tabId) ?? 0) === request.textVersion) {
        draftsByTab.set(request.tabId, "");
        if (composerTabId === request.tabId) { $("ci").value = ""; fitComposer(); }
      }
      const list = attachmentList(request.tabId);
      const remaining = list.filter((item) => !request.items.includes(item));
      for (const item of request.items) if (list.includes(item)) releaseAttachment(item);
      if (remaining.length) attachmentsByTab.set(request.tabId, remaining);
      else attachmentsByTab.delete(request.tabId);
    }
    if (currentTab()?.id === request.tabId) { renderAttachments(); updateChatLoading(request.tabId); }
  }
  function releaseAttachment(item) {
    if (!item || item.released) return;
    item.released = true;
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    item.previewUrl = ""; item.file = null; item.promise = null;
  }
  // Correlation keeps accepted sends tied to their original composer snapshot.
  function releaseTabAttachments(tabId) {
    pendingChatByTab.delete(tabId);
    for (const [requestId, request] of chatRequestsById) if (request.tabId === tabId) chatRequestsById.delete(requestId);
    for (const item of attachmentList(tabId)) releaseAttachment(item);
    clearQueue(tabId);
    attachmentsByTab.delete(tabId); draftsByTab.delete(tabId); textVersionByTab.delete(tabId);
    if (currentTab()?.id === tabId) renderAttachments();
  }
  function updateChatLoading(tabId) {
    if (currentTab()?.id === tabId) {
      const loadingAttachment = attachmentList(tabId).some((item) => item.status === "loading");
      const pending = pendingChatByTab.has(tabId);
      const activeTurn = findTab(tabId)?.derived?.leaderTurnActive === true;
      const canChat = inChat(currentTab());
      const status = pending ? loadingAttachment ? "Loading file" : "Sending" : loadingAttachment ? "Loading file" : "";
      $("chatStatus").textContent = status;
      $("chatStatus").hidden = !status;
      $("ci").readOnly = pending;
      $("attachBtn").disabled = !canChat || pending;
      $("sendBtn").disabled = !canChat || !$("ci").value.trim() || pending || savePending.has(tabId);
      // Mid-reply the button queues the message (it goes out when the reply ends, or when its Steer is clicked).
      const label = activeTurn ? "Queue message" : "Send message";
      $("sendBtn").setAttribute("aria-label", label); $("sendBtn").title = activeTurn ? "Queue message: it is sent when the reply ends" : label;
      if (activeTurn) $("ci").placeholder = "Type your next message. It waits until the reply ends.";
      renderStopReply(findTab(tabId), activeTurn && canChat);
    }
    renderQueue();
  }
  // Stop in the composer stops this tab's reply only (stopSeat on its leader, the same as the seat card's Stop).
  function renderStopReply(tab, show) {
    const button = $("stopReplyBtn"), lead = leader(tab);
    button.hidden = !show || !lead;
    if (button.hidden) return;
    button.title = `Stop ${lead.name}'s reply in this tab`; button.setAttribute("aria-label", button.title);
  }
  function stopReply() {
    const tab = currentTab(), lead = leader(tab);
    if (!tab || !lead || !replyActive(tab.id)) return;
    stopSeat(tab, lead);
  }
  // Lines the page adds to a chat for things the server does not write into it (a reply stopped before its first word, a launch Plan only refused,
  // an action you denied). They stay until the chat is cleared or the page reloads.
  const pageNotes = new Map();
  function addPageNote(tabId, text) {
    if (!tabId || !text) return;
    const notes = pageNotes.get(tabId) ?? [];
    const afterRevision = Math.max(0, ...transcript({ id: tabId }).map((item) => Number(item.revision) || 0));
    if (notes.some((note) => note.text === text && note.afterRevision === afterRevision)) return;
    notes.push({ text, at: Date.now(), afterRevision });
    pageNotes.set(tabId, notes.slice(-20));
    if (currentTab()?.id === tabId) renderStage();
  }
  function savedPageNotice(tabId, text, afterRevision) {
    const messages = transcript({ id: tabId });
    const anchor = afterRevision === undefined ? messages.length - 1 : messages.findIndex((m) => Number(m.revision) === afterRevision);
    let start = anchor;
    while (start >= 0 && messageRole(messages[start]) !== "user") start--;
    let end = anchor + 1;
    while (end < messages.length && messageRole(messages[end]) !== "user") end++;
    return messages.slice(Math.max(0, start), end).some((m) => m.role === "notice" && m.text === text);
  }
  function reconcilePageNotes(tabId) {
    const revisions = new Set([0, ...transcript({ id: tabId }).map((item) => Number(item.revision) || 0)]);
    const notes = (pageNotes.get(tabId) ?? []).filter((note) => revisions.has(note.afterRevision)
      && !savedPageNotice(tabId, note.text, note.afterRevision));
    pageNotes.set(tabId, notes);
  }
  function pageNotesHtml(tabId, afterRevision) {
    return (pageNotes.get(tabId) ?? []).filter((note) => note.afterRevision === afterRevision).map((note) => `<div class="msg note page-note" data-page-note="${esc(note.at)}"><p>${esc(note.text)} <span class="faint">${esc(clockTime(note.at))}</span></p></div>`).join("");
  }
  function messageTime(message) {
    if (typeof message.createdAt === "string") return message.createdAt;
    const timestamp = Number(message.at ?? message.time);
    return Number.isFinite(timestamp) && timestamp > 0 ? clockTime(timestamp) : "";
  }
  function screenshotPaths(tab) {
    const paths = transcript(tab).flatMap((message) => Array.isArray(message.images) ? message.images.filter((path) => typeof path === "string") : []);
    return [...new Set(paths)];
  }
  // A finished message is rendered once: the html is kept per tab + revision (the server sends no id) and reused until anything it shows changes.
  // ponytail: cleared past 3000 entries, a smarter eviction if a long session ever shows the refill cost.
  const messageHtmlCache = new Map();
  function renderMessage(tab, message) {
    const speaker = leader(tab);
    const sig = [messageRole(message), message.revision, messageText(message), messageTime(message), speaker?.name, seatPic(speaker), speaker?.slot, JSON.stringify(message.images ?? null), JSON.stringify(message.files ?? null), JSON.stringify(message.imageNames ?? null), JSON.stringify(message.fileNames ?? null)].join("\u0001");
    const key = Number.isFinite(message.revision) ? `${tab.id}\u0001${message.revision}` : null;
    // The html holds the picture's blob URL, which a later upload revokes: the URL itself is part of what the html depends on.
    const pic = mePic();
    const cached = key && messageHtmlCache.get(key);
    if (cached && cached.sig === sig && cached.pic === pic) return cached.html;
    const html = renderMessageHtml(tab, message);
    if (key) { if (messageHtmlCache.size > 3000) messageHtmlCache.clear(); messageHtmlCache.set(key, { sig, pic, html }); }
    return html;
  }
  function renderMessageHtml(tab, message) {
    // A heads-up from Command Center itself: a quiet line, not the leader speaking and not you.
    if (messageRole(message) === "notice") return `<div class="msg note" data-message-id="${esc(message.id ?? message.revision ?? "")}"><p>${esc(messageText(message))}</p></div>`;
    const user =["user", "human"].includes(messageRole(message));
    const speaker = leader(tab);
    const text = esc(messageText(message));
    const when = messageTime(message);
    const chips = messageImages(message) + messageFiles(message);
    const files = chips ? `<div class="files">${chips}</div>` : "";
    return user
      ? `<div class="msg mine" data-message-id="${esc(message.id ?? message.revision ?? "")}"><div class="body"><span class="meta">${esc(when)} <b>${esc(meName())}</b></span><div class="bubble"><p>${text}</p></div>${files}</div>${img(mePic(), `/avatars/${ME_DEFAULT}`, ' class="uav" alt="Your avatar"').replace(' alt=""', "")}</div>`
      : `<div class="msg" data-message-id="${esc(message.id ?? message.revision ?? "")}">${seatImg(speaker)}<div class="body"><span class="meta"><b>${esc(speaker?.name ?? "Lead")}</b>${esc(when)}</span><div class="md">${mdHtml(messageText(message))}</div>${files}</div></div>`;
  }
  function askForChanges() {
    const tab = currentTab(); if (!tab) return;
    selectedSeatByTab.set(tab.id, leader(tab)?.slot); selectedView = "live";
    renderStage();
    const input = $("ci");
    if (!input.value.trim()) { input.value = "Please make these changes: "; draftsByTab.set(tab.id, input.value); noteTextEdit(tab.id); }
    fitComposer(); updateChatLoading(tab.id);
    input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  }
  // A streamed delta only rewrites the text of the bubble already on screen, at most once per frame; anything else renders the stage as before.
  let streamFrame = 0;
  function streamDraftUpdate(tabId) {
    const view = $("view");
    const bubble = view.dataset.tabId === tabId && view.dataset.mode === "chat" ? view.querySelector("[data-stream] .md") : null;
    if (!bubble || !streamingByTab.get(tabId) || selectedSeat(currentTab())?.isLeader === false || selectedView === "history") { renderStage(); return; }
    if (streamFrame) return;
    // The timer is the fallback for a window that is not painting (hidden, minimized), where frames never come.
    let timer = 0;
    streamFrame = requestAnimationFrame(() => { clearTimeout(timer); paint(); });
    timer = setTimeout(() => { cancelAnimationFrame(streamFrame); paint(); }, 50);
    function paint() {
      streamFrame = 0;
      // The one scheduled paint serves whichever chat is shown now: a delta for it may have returned early while this frame was held for another tab.
      const shown = currentTab()?.id, live = $("view"), p = live.dataset.tabId === shown && live.dataset.mode === "chat" ? live.querySelector("[data-stream] .md") : null, draft = streamingByTab.get(shown);
      if (!p || !draft) { if (shown === tabId) renderStage(); return; }
      const stick = live.scrollHeight - live.scrollTop - live.clientHeight <= 4;
      p.innerHTML = mdHtml(draft);
      if (stick) live.scrollTop = live.scrollHeight;
    }
  }
  // The step line sits in the Replying bubble's header; a change repaints just that span.
  function paintStep(tabId) {
    const view = $("view");
    if (tabId !== currentTab()?.id || view.dataset.tabId !== tabId || view.dataset.mode !== "chat") return;
    const label = stepByTab.get(tabId) ?? "";
    for (const element of view.querySelectorAll("[data-activity]")) { element.textContent = label; element.hidden = !label; }
  }
