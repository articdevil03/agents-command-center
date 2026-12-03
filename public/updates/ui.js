"use strict";
(() => {
  function create({ bridge = window.cc, document = window.document, changed = () => {} } = {}) {
    let state = null, stopped = false, pending = false, message = "", revision = 0;
    const notice = document.createElement("div");
    notice.className = "update-notice card";
    notice.setAttribute("role", "status");
    notice.hidden = true;
    document.body.append(notice);
    let section = null;
    const element = (tag, text, className) => {
      const node = document.createElement(tag);
      if (text !== undefined) node.textContent = text;
      if (className) node.className = className;
      return node;
    };
    const supported = () => state?.supported === true;
    const ready = () => supported() && Boolean(state.readyVersion);
    const readyText = () => `Command Center ${state.readyVersion} is ready.`;
    function button(text, action, className = "btn sm") {
      const node = element("button", text, className);
      node.type = "button"; node.dataset.focusKey = "update-" + action;
      node.setAttribute("aria-disabled", String(pending));
      node.addEventListener("click", () => { void perform(action); });
      return node;
    }
    function draw() {
      const active = document.activeElement;
      const root = notice.contains(active) ? notice : section?.contains(active) ? section : null;
      const focusKey = root && active?.dataset.focusKey;
      drawContents();
      if (focusKey) root.querySelector(`[data-focus-key="${focusKey}"]`)?.focus({ preventScroll: true });
    }
    function drawContents() {
      notice.replaceChildren();
      notice.hidden = !ready() || state.dismissed === true;
      if (!notice.hidden) {
        notice.append(element("span", readyText()), button("Update now", "updateNow", "btn sm primary"), button("Later", "updateLater"));
        if (message) notice.append(element("p", "Last request: " + message, "settings-help"));
      }
      if (!section) return;
      section.replaceChildren(); section.hidden = !supported();
      if (!supported()) return;
      section.append(element("h3", "Updates"));
      const card = element("div", undefined, "card"), row = element("div", undefined, "crow update-row");
      const detail = element("div", undefined, "d");
      detail.append(element("b", `Command Center ${state.version}`), element("small", ready() ? readyText() : statusText(state.status)));
      row.append(detail, button("Check now", "checkForUpdates"));
      if (ready()) row.append(button("Update now", "updateNow", "btn sm primary"));
      const toggleRow = element("div", undefined, "crow update-row"), description = element("div", undefined, "d");
      description.append(element("b", "Automatic updates"), element("small", "Check and download updates from GitHub. Install with Update now or a later Quit when no work is running."));
      const toggle = button("", "setAutomaticUpdates", "switch");
      toggle.setAttribute("role", "switch"); toggle.setAttribute("aria-label", "Automatic updates");
      toggle.setAttribute("aria-checked", String(state.automatic === true));
      toggleRow.append(description, toggle); card.append(row, toggleRow); section.append(card);
      if (ready()) section.append(element("small", "Choose Update now to restart Command Center."));
      if (ready()) section.lastElementChild.className = "settings-help";
      if (message) section.append(element("p", "Last request: " + message, "settings-help"));
    }
    function statusText(status) {
      return ({ stopped: "Updates are stopped. Choose Quit from the tray menu, then open Command Center again.", idle: "Ready to check.", checking: "Checking for updates...", downloading: "Downloading update...", "up-to-date": "You are up to date.", ready: "Update ready." })[status] ?? "Could not check for updates. Choose Check now to try again.";
    }
    function accept(next) {
      if (stopped || !next || typeof next.supported !== "boolean") return;
      if (JSON.stringify(state) !== JSON.stringify(next)) message = "";
      revision++; state = next; draw(); changed();
    }
    async function perform(action) {
      if (!supported() || pending || stopped) return;
      pending = true; message = ""; draw();
      try {
        const result = await bridge[action](...(action === "setAutomaticUpdates" ? [!state.automatic] : []));
        if (stopped) return;
        if (typeof result?.message === "string") message = result.message;
        if (result?.supported === true) accept(result);
      } catch { if (!stopped) message = "The update request did not finish. Try again."; }
      finally { pending = false; if (!stopped) draw(); }
    }
    let unsubscribe = () => {};
    if (typeof bridge?.updateStatus === "function" && typeof bridge?.onUpdateStatus === "function") {
      unsubscribe = bridge.onUpdateStatus(accept);
      const initialRevision = revision;
      Promise.resolve().then(() => bridge.updateStatus()).then((next) => { if (revision === initialRevision) accept(next); }).catch(() => {});
    }
    function destroy() {
      if (stopped) return;
      stopped = true; unsubscribe?.(); notice.remove(); section?.remove();
      window.removeEventListener("pagehide", destroy);
    }
    window.addEventListener("pagehide", destroy);
    return { supported, mount(host) {
      section = host.querySelector("#s-updates");
      if (!section && supported()) { section = element("section", undefined, "settings-section"); section.id = "s-updates"; section.dataset.section = "updates"; host.append(section); }
      draw();
    }, destroy };
  }
  window.CC_UPDATES = { create };
})();
