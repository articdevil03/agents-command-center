// Command Center page script, part 10a of 12: the Settings editors. Ordered classic scripts (index.html loads public/app/*.js in name order) share one scope.
  "use strict";
  // Binds every Settings control after renderSettings (11-settings-render.js) has drawn the body: section nav, theme, refresh, add forms, help, switches, row actions and the MCP, ACP and plugin forms.
  function wireSettingsEditors(body, nav, settings) {
    nav.querySelectorAll("[data-settings-section]").forEach((button) => button.addEventListener("click", () => {
      closePopovers(); // a menu over Settings belongs to the section it was opened in
      settingsSection = button.dataset.settingsSection; settingsScrollLock = Date.now(); markSettingsNav(); const target = body.querySelector(`#s-${CSS.escape(settingsSection)}`); if (target) body.scrollTop = target.offsetTop - 20; button.focus({ preventScroll: true });
    }));
    body.onscroll = () => { trackSettingsScroll(); closeScrolledMenus(); };
    body.querySelectorAll("[data-theme]").forEach((button) => button.addEventListener("click", () => {
      setTheme(button.dataset.theme); renderSettings();
      body.querySelector(`[data-theme="${CSS.escape(activeTheme)}"]`)?.focus({ preventScroll: true });
    }));
    $("vaultPath").addEventListener("input", updateVaultControls);
    body.querySelectorAll("[data-settings-refresh]").forEach((button) => button.addEventListener("click", () => {
      const requestId = newRequestId(), previous = refreshState;
      refreshState = { status: "running", at: Date.now(), requestId }; // before the send: a local server's answer can arrive inside it
      if (!send({ type: "refreshSettings", requestId })) { refreshState = previous; return; }
      renderSettings();
      // The server answers success and failure alike; if it never answers at all, "Checking…" does not stay on forever.
      setTimeout(() => { if (refreshState?.status === "running" && refreshState.requestId === requestId) { refreshState = { status: "failed", at: Date.now() }; if (!$("setModal").hidden) renderSettings(); } }, REFRESH_WAIT_MS);
    }));
    body.querySelectorAll("[data-settings-add]").forEach((button) => button.addEventListener("click", () => {
      const key = button.dataset.settingsAdd;
      if (openSettingsForms.has(key)) openSettingsForms.delete(key); else openSettingsForms.add(key);
      renderSettings();
    }));
    body.querySelectorAll("[data-settings-help]").forEach((button) => button.addEventListener("click", () => {
      const cli = button.dataset.settingsHelp;
      if (openSettingsHelp.has(cli)) openSettingsHelp.delete(cli); else openSettingsHelp.add(cli);
      renderSettings();
    }));
    body.querySelectorAll("[data-setting]").forEach((button) => button.addEventListener("click", () => {
      const key = button.dataset.setting; const next = button.getAttribute("aria-checked") !== "true";
      if (send({ type: "updateClientPref", key, value: next })) {
        clientPrefOverrides.set(key, next);
        if (key === "bellEnabled") renderSoundButton();
        if (key === "notificationsEnabled" && next && "Notification" in window && Notification.permission === "default") Promise.resolve(Notification.requestPermission()).then(() => { if (!$("setModal").hidden) renderSettings(); }).catch(() => {});
      }
      renderSettings(); body.querySelector(`[data-setting="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
    }));
    body.querySelectorAll("[data-setting-action]").forEach((button) => button.addEventListener("click", () => {
      const action = button.dataset.settingAction; const cli = button.dataset.cli; const name = button.dataset.name;
      if (action === "vault-browse") { pickFolder((folder) => { if ($("setModal").hidden) return; $("vaultPath").value = folder; settingsEdits.add("vault-path"); updateVaultControls(); }); return; }
      if (action === "folder-browse") { pickFolder((folder) => { $("defaultProjectFolder").value = folder; settingsEdits.add("default-folder"); }); return; }
      if (action === "tab-folder-browse") { const tabId = button.dataset.tabId; pickFolder((folder) => send({ type: "changeFolder", tabId, folder })); return; }
      if (action === "project-folder-browse") { const projectId = currentProject()?.id; if (projectId) pickFolder((folder) => send({ type: "changeProjectFolder", projectId, folder })); return; }
      let payload = null; let key = ""; let confirmation = null;
      if (action === "cancel-cli-install") {
        const progress = serverState?.settings?.catalogTools?.[cli]?.action;
        if (progress?.kind !== "install" || !(progress.status === "running" || progress.reason === "cleanupUnconfirmed") || settingsActionRunning(`cancel-install-${cli}`)) return;
        sendSettingsAction(`cancel-install-${cli}`, { type: "cancelCliInstall", cli, installRequestId: progress.requestId });
        renderSettings(); return;
      }
      if (action === "install-cli") {
        if (cli === "opencode" || cli === "copilot") {
          const tool = settingsToolFacts(cli), active = installBusy();
          if (cliLoginUi?.busy() || active || settingsActionRunning(`install-${cli}`) || (tool?.installed !== false && !(tool?.installed === true && tool.supportedVersion !== true))) return;
        }
        key = `install-${cli}`; payload = { type: "installCli", cli, confirm: true }; confirmation = { title: `Install ${toolName(cli)}?`, body: `${installConsent(cli)} Signing in comes after.`, ok: "Install" };
      }
      if (action === "remove-cli-install") {
        const tool = settingsToolFacts(cli);
        const retry = tool?.action?.kind === "remove" && tool.action.status === "failed" && tool.action.message === "Some files could not be removed. Close programs that use them and try again.";
        if (!["opencode", "copilot"].includes(cli) || (!(tool?.installed === true && tool.managedInstall === true) && !retry) || settingsActionRunning(`remove-install-${cli}`)) return;
        key = `remove-install-${cli}`; payload = { type: "removeCliInstall", cli, confirm: true };
        confirmation = { title: `Remove ${toolName(cli)} from this PC?`, body: "Command Center installed it for your Windows account. This removes that copy only. Your sign-in and settings stay.", ok: "Remove", danger: true };
      }
      if (action === "connect-cli") {
        if (!settingsCanConnect(cli, settingsToolFacts(cli)) || settingsActionRunning(`connect-${cli}`)) return;
        key = `connect-${cli}`; payload = { type: "registerCatalogCli", cli, confirm: true };
      }
      if (action === "login-cli") { if (cliLoginUi?.start(cli)) renderSettings(); return; } // sends only {type, requestId, cli} (login.js)
      if (action === "github-login") { if (cliLoginUi?.start("github")) renderSettings(); return; }
      if (action === "vault-toggle") {
        key = "vault-save";
        const selected = $("vaultPath").value.trim(); const saved = String(settings.vault?.path ?? "");
        payload = { type: "setNotesVault", path: saved && selected === saved ? null : selected || null };
      }
      if (action === "folder-save") { key = "folder-save"; payload = { type: "setDefaultProjectFolder", folder: $("defaultProjectFolder").value.trim() }; }
      if (action === "mcp-remove") { key = `mcp-remove-${cli}-${name}`; payload = { type: "mcpRemove", cli, name, confirm: true }; confirmation = { title: `Remove ${name} from ${CLI_LABEL[cli]}?`, body: `Runs ${CLI_LABEL[cli]}'s own remove command. Agents lose this tool from their next session.`, ok: "Remove", danger: true }; }
      if (action === "acp-remove") { key = `acp-remove-${button.dataset.id}`; payload = { type: "removeAcpCli", id: button.dataset.id }; confirmation = { title: `Remove ${name}?`, body: `${name} leaves the ACP CLI list. A tab that leads with it must pick another CLI first.`, ok: "Remove", danger: true }; }
      if (action === "plugin-remove") { key = `plugin-remove-${name}`; payload = { type: "pluginUninstall", name, confirm: true }; confirmation = { title: `Remove the ${name} plugin?`, body: "Runs Claude Code's own uninstall command.", ok: "Remove", danger: true }; }
      if (!payload) return;
      const run = () => { const sentId = sendSettingsAction(key, payload); if (sentId) renderSettings(); };
      if (confirmation) confirmAction(confirmation, run, button); else run();
    }));
    body.querySelectorAll("[data-mcp-form]").forEach((form) => form.addEventListener("submit", (event) => {
      event.preventDefault(); const cli = form.dataset.mcpForm; const name = form.elements.name.value.trim(); const commandOrUrl = form.elements.commandOrUrl.value.trim();
      const error = window.CC_FIRST_RUN_CATALOG.mcpInputValid(name, commandOrUrl);
      if (error) { showToast(error); return; }
      const key = `mcp-add-${cli}`;
      // The Settings text promises "Add and Remove ... ask first": an MCP tool is a program that runs on this PC.
      confirmAction({ title: `Add ${name} to ${CLI_LABEL[cli]}?`, body: `Runs ${CLI_LABEL[cli]}'s own add command for ${commandOrUrl}. Agents get this tool from their next session and it runs on this PC, so only add one you trust.`, ok: "Add" },
        () => { if (sendSettingsAction(key, { type: "mcpAdd", cli, name, commandOrUrl })) renderSettings(); }, event.submitter ?? document.activeElement);
    }));
    body.querySelector("[data-acp-form]")?.addEventListener("submit", (event) => {
      event.preventDefault(); const name = event.currentTarget.elements.name.value.trim(); const command = event.currentTarget.elements.command.value.trim();
      if (!name || !command) return;
      confirmAction({ title: `Add ${name}?`, body: `Command Center will start ${command} from your PC when you pick ${name} as a leader. It runs with Full access, so only add a CLI you trust.`, ok: "Add" },
        () => { if (sendSettingsAction("acp-add", { type: "addAcpCli", name, command })) renderSettings(); }, event.submitter ?? document.activeElement);
    });
    body.querySelector("[data-plugin-form]")?.addEventListener("submit", (event) => {
      event.preventDefault(); const name = event.currentTarget.elements.name.value.trim(); if (!name) return;
      confirmAction({ title: `Install the ${name} plugin?`, body: "Runs Claude Code's own plugin install command. A plugin can run code on this PC, so only install one you trust.", ok: "Install" },
        () => { if (sendSettingsAction("plugin-add", { type: "pluginInstall", name })) renderSettings(); }, event.submitter ?? document.activeElement);
    });
  }
