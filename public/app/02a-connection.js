// Command Center page script, part 2a: the app key and the server connection. Ordered classic scripts (index.html loads public/app/*.js in name order) share one scope.
  "use strict";
  // This run's secret for the server. The Electron app hands it over through its preload (window.cc.appKey); a plain browser tab opened
  // from `npm start` carries it as #key=... in the address, which is read once, removed from the address bar and kept for reloads of this tab only.
  let appKeyValue = "", connectTicket = 0, reconnectTabId = null;
  async function getAppKey() {
    if (appKeyValue) return appKeyValue;
    try {
      if (window.cc && typeof window.cc.appKey === "function") appKeyValue = String(await window.cc.appKey() ?? "");
      else {
        appKeyValue = /(?:^|[#&])key=([0-9a-fA-F]+)/.exec(location.hash)?.[1] ?? sessionStorage.getItem("cc-app-key") ?? "";
        if (appKeyValue) sessionStorage.setItem("cc-app-key", appKeyValue);
        if (location.hash) history.replaceState(null, "", location.pathname + location.search);
      }
    } catch { /* no key: the server refuses the connection and the Disconnected banner shows */ }
    return appKeyValue;
  }
  // A key the server refused (a 403: it restarted with a new one) must not be kept for the page's life: forget it so the next attempt re-reads it.
  // Only a 403 forgets it. A socket that fails or a server that is down or restarting never does (F-17): the page keeps retrying with its key.
  function forgetAppKey() { appKeyValue = ""; try { sessionStorage.removeItem("cc-app-key"); } catch { /* storage unavailable */ } }
  // A socket that closed before it opened does not say why. One keyed request asks: 403 = the key was refused, any other answer = the key
  // is fine, no answer = the server is not reachable yet. The route does not exist, so a valid key gets 405 and nothing runs; no key is
  // ever read from or shown by the server here.
  let keyRefused = false, keyCheckTicket = 0;
  function checkKeyAccepted() {
    const ticket = ++keyCheckTicket;
    keyedFetch("/api/key-check", { method: "POST", headers: {} })
      .then((res) => { if (ticket !== keyCheckTicket || connState === "on") return; keyRefused = res.status === 403; renderConn(); })
      .catch(() => { /* not reachable yet: the ordinary Disconnected banner stays and the reconnect goes on */ });
  }
  // Every POST carries the key (a wrong or missing one is a 403 the callers already show as a failed upload).
  async function keyedFetch(url, options) {
    const res = await fetch(url, { ...options, headers: { ...options.headers, "X-App-Key": await getAppKey() } });
    if (res.status === 403) {
      forgetAppKey(); keyRefused = true; connectTicket++;
      clearTimeout(reconnectTimer); reconnectTimer = 0;
      connState = "off"; renderConn();
    }
    return res;
  }
  function connect() {
    clearTimeout(reconnectTimer); reconnectTimer = 0;
    if (keyRefused) { renderConn(); return; }
    connState = "connecting"; renderConn();
    const ticket = ++connectTicket;
    getAppKey().then((key) => {
      if (ticket !== connectTicket || keyRefused) return;
      if (key) openSocket(key);
      else { keyRefused = true; connState = "off"; renderConn(); }
    });
  }
  function openSocket(key) {
    const next = new WebSocket(`ws://${location.host}/?key=${encodeURIComponent(key)}`);
    socket = next;
    let everOpened = false;
    next.addEventListener("open", () => {
      everOpened = true; keyRefused = false; keyCheckTicket++;
      connState = "on"; renderConn();
      reconnectDelay = 1000;
      historyRequested.clear(); historyInFlight.clear(); historyRefreshAfterFlight.clear(); historyFailed.clear(); transcriptRequests.clear();
      clientPrefOverrides.clear(); prefRequests.clear();
      send({ type: "hello" });
      // A held action whose send was lost with the connection waits for the first state: it is dropped there if the server did apply it, resent if not.
      for (const item of pendingActions.values()) {
        if (item.sent || item.lost) continue;
        if (item.dueAt <= Date.now()) sendHeld(item.id);
        else scheduleHeld(item);
      }
      const tab = currentTab(); const seat = selectedSeat(tab);
      if (selectedView === "history" && tab && seat) requestHistory(tab, seat, true);
    });
    next.addEventListener("message", (event) => {
      try { onMessage(JSON.parse(event.data)); }
      catch (error) { console.error("Invalid Command Center message", error); }
    });
    next.addEventListener("close", () => {
      if (socket !== next) return;
      if (!everOpened) checkKeyAccepted();
      reconnectTabId ??= currentTab()?.id ?? null;
      historyInFlight.clear(); transcriptRequests.clear();
      // What was sent and not answered before the drop may never have arrived: a held action goes back to waiting (see the next state), and
      // a stop request nobody confirmed is forgotten, so neither a tab stays hidden nor a Stop button stays disabled until a reload.
      heldActionInFlight = null;
      for (const item of pendingActions.values()) if (item.sent) { item.sent = false; item.lost = true; item.readyToSend = false; }
      for (const [runId, state] of stopStates) if (state === "requested") stopStates.delete(runId);
      killOrder = [];
      if (stopAllTrack && !stopAllTrack.accepted) stopAllTrack = null;
      for (const answer of approvalAnswers.values()) if (answer.status === "running") { answer.status = "failed"; answer.message = "Disconnected. Reconnect before answering."; }
      renderToolApproval();
      for (const [tabId, requestId] of [...pendingChatByTab]) {
        pendingChatByTab.delete(tabId);
        const request = chatRequestsById.get(requestId);
        if (!request) continue;
        if (request.sent) request.status = "disconnected";
        else chatRequestsById.delete(requestId);
      }
      // A queued message sent and not answered before the drop may or may not have arrived: the chat history after the reconnect decides.
      for (const list of queueByTab.values()) for (const item of list) if (item.state === "sending") { item.state = "unknown"; chatRequestsById.delete(item.requestId); }
      streamingByTab.clear();
      lostActions = pendingActionIds();
      // A Save in flight is neither saved nor failed: the server's revisions settle it after the reconnect.
      for (const tabId of savePending) saveStates.set(tabId, { status: "unknown", message: "The connection dropped while saving. Whether the handover was written is checked when Command Center reconnects", startRevision: findTab(tabId)?.chatRevision ?? null, startSavedRevision: findTab(tabId)?.savedRevision ?? 0, checking: true });
      savePending.clear();
      if (pendingRun) runDialogStatus("The connection dropped before the server answered. Check the seat before starting it again.", true);
      if (pendingCreate) pendingCreate.dropped = true; // the reconnect snapshot decides whether it was created
      if (refreshState?.status === "running") { refreshState = { status: "failed", at: Date.now() }; if (!$("setModal").hidden) renderSettings(); }
      connState = "off"; retryAt = Date.now() + reconnectDelay;
      renderStage(); renderConn(); ensureTicker();
      if (!keyRefused) reconnectTimer = setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, 10000);
    });
    next.addEventListener("error", () => next.close());
  }
  function renderConn() {
    const box = $("conn"); if (!box) return;
    box.hidden = connState === "on";
    box.classList.toggle("off", connState === "off");
    box.classList.toggle("keyoff", keyRefused);
    box.dataset.conn = keyRefused ? "key-refused" : connState;
    const electron = Boolean(window.cc && typeof window.cc.appKey === "function");
    const refused = electron ? "Command Center did not accept this window's key. Choose Quit from the tray menu, then open Command Center again."
      : "Command Center did not accept this tab's key. It may have restarted with a new one. Reopen the current local launch link: the address it printed or opened when it started, ending in #key=.";
    box.innerHTML = keyRefused ? `<span data-key-refused>${refused}</span>`
      : connState === "connecting" ? '<span class="spin" aria-hidden="true"></span>Connecting to Command Center…'
      : `<span>Disconnected. Reconnecting in <b id="retryS">${Math.max(0, Math.ceil((retryAt - Date.now()) / 1000))} s</b></span><button type="button" data-reconnect>Retry now</button>`;
    box.querySelector("[data-reconnect]")?.addEventListener("click", () => connect());
    renderStatusLine(currentTab());
  }

  window.addEventListener("hashchange", () => {
    if (!/(?:^|[#&])key=[0-9a-fA-F]+/.test(location.hash)) return;
    forgetAppKey(); keyRefused = false; keyCheckTicket++; connect();
  });
