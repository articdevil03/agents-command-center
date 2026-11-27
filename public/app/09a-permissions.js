// Command Center page script, part 9a: the composer's permission mode and how an approval's text is shown. Ordered classic scripts share one scope.
  "use strict";
  // ---------- composer extras ----------
  const PERMISSIONS = [
    // Each CLI enforces a mode its own way (PROTOCOL.md, Limits): only Claude's wording is a promise; Codex and OpenCode say what really happens.
    ["ask", "Ask before edits", (name, cli) => cli === "codex" ? `${name} asks for commands Codex judges unsafe. Some commands and file writes can still go through without asking`
      : cli === "opencode" ? `${name} asks before edits and commands. Reading files and folders does not ask`
      : `${name} asks before changing any file or running a command`],
    ["accept", "Auto-accept edits", (_name, cli) => cli === "codex" ? "Edits and commands inside the folder go through. Codex asks when it needs more access" : "Edits go through, commands still ask"],
    ["plan", "Plan only", (_name, cli) => cli === "codex" ? "Codex's read-only mode. It is not a lock: a command can still write a file"
      : cli === "opencode" ? "Edits are denied. Commands still ask, and a command you allow can still write a file"
      : "Reads files, searches and writes a plan. File edits and commands are refused, and crew work does not start. Other tools, such as MCP tools, can still run"],
    ["bypass", "Bypass permissions", (name) => `${name} runs everything without asking. Crew access does not change. Use with care.`],
  ];
  let permissionRefocus = false;
  const acpWarning = (tab) => `${tab.acpLeader?.name ?? leaderName(tab)} may edit files and run commands without asking. Command Center cannot make it ask yet.`;
  function permissionActionFor(tab) {
    const requestId = pendingPermissionAction.get(tab?.id) ?? permissionActionResults.get(tab?.id)?.requestId;
    return (requestId && (actionStateFor(requestId) ?? { requestId, status: "running", message: "Working" })) || tab?.permissionAction || null;
  }
  function renderPermissionButton(tab) {
    const button = $("permBtn");
    if (!tab) { button.disabled = true; button.textContent = "Permission"; button.dataset.p = "ask"; $("acpNote").hidden = true; return; }
    const mode = tab.permissionMode ?? serverState?.settings?.permissionModes?.[tab.id] ?? "accept";
    $("acpNote").hidden = !tab.acpLeader; $("acpNote").textContent = tab.acpLeader ? acpWarning(tab) : "";
    const action = permissionActionFor(tab);
    const label = PERMISSIONS.find(([id]) => id === mode)?.[1] ?? "Unknown";
    // The browser drops focus from a button that becomes disabled; hand it back once the change settles.
    if (action?.status === "running" && document.activeElement === button) permissionRefocus = true;
    button.disabled = action?.status === "running";
    if (!button.disabled && permissionRefocus) {
      permissionRefocus = false;
      if (!document.activeElement || document.activeElement === document.body) button.focus({ preventScroll: true });
    }
    button.dataset.p = mode;
    const state = action?.status === "running" ? '<span class="perm-state">· Applying</span>' : action?.status === "failed" ? '<span class="perm-state bad">· Not changed</span>' : "";
    button.innerHTML = `<i class="perm-dot" aria-hidden="true"></i><span data-permission-label>${esc(label)}</span>${state}<svg class="perm-chevron" width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m3 4.5 3 3 3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    button.title = action?.message ? `${label}: ${action.message}` : `Permission mode: ${label}`;
    button.setAttribute("aria-label", `Permission mode: ${label}${action?.status === "running" ? ", applying" : action?.status === "failed" ? ", not changed" : ""}`);
  }
  function openPermissionPicker(tab, anchor) {
    if (!tab) return;
    const mode = tab.permissionMode ?? serverState?.settings?.permissionModes?.[tab.id] ?? "accept";
    const action = permissionActionFor(tab);
    const name = leaderName(tab), cli = leader(tab)?.cli;
    const pop = $("permPop");
    if (tab.acpLeader) {
      // An ACP CLI decides by itself whether it asks (it can edit without ever asking): Full access is the only mode it has, so Ask, Accept and Plan are not offered.
      pop.innerHTML = `<div class="grp lbl">Permissions for this chat</div><button type="button" class="opt perm" aria-pressed="true" disabled><span class="nm">Bypass permissions<small>${esc(acpWarning(tab))}</small></span>${ICONS.tick}</button><div class="hint">Ask, Accept and Plan come back for a CLI only after we have tested that it really asks.</div>`;
      openPopover(pop, anchor);
      return;
    }
    pop.innerHTML = `<div class="grp lbl">Permissions for this chat</div>${PERMISSIONS.map(([id, label, description]) => `<button type="button" class="opt perm" data-permission-mode="${id}" aria-pressed="${String(mode === id)}" ${action?.status === "running" ? "disabled" : ""}><span class="nm">${esc(label)}<small>${esc(description(name, cli))}</small></span>${ICONS.tick}</button>`).join("")}${action?.status === "failed" ? `<p class="hint" data-permission-status style="color:var(--danger-text)">${esc(action.message)}</p>` : ""}<div class="hint">A tool that still needs you shows up above the message box, and in Needs you.</div>`;
    openPopover(pop, anchor);
    pop.querySelectorAll("[data-permission-mode]").forEach((button) => button.addEventListener("click", () => {
      const next = button.dataset.permissionMode;
      if (next === mode) { setLayer(pop, false); return; }
      const apply = () => {
        const requestId = newRequestId();
        if (!send({ type: "setPermissionMode", tabId: tab.id, mode: next, requestId, ...(next === "bypass" ? { confirm: true } : {}) })) return;
        pendingPermissionAction.set(tab.id, requestId);
        renderPermissionButton(tab);
      };
      setLayer(pop, false);
      if (next === "bypass") confirmAction({ title: `Bypass permissions in ${tab.name}?`, body: `${name} will edit files and run commands in ${tab.folder} without asking you first, and launch writable seats without asking. This changes ${name} only: each crew seat keeps the access its crew gives it. You can switch back at any time.`, ok: "Allow bypass", danger: true }, apply, $("permBtn"));
      else apply();
    }));
  }

  // An approval summary the server could not word (server/main/approvals.ts falls back to the raw input as JSON) is shown as plain lines, never as JSON.
  function readableSummary(summary) {
    const text = String(summary ?? "");
    if (!/^\s*[{[]/.test(text)) return text;
    let value;
    try { value = JSON.parse(text); } catch { return text; }
    if (!value || typeof value !== "object") return text;
    const line = (key, item) => `${key ? `${titleCase(key)}: ` : ""}${typeof item === "string" ? item : Array.isArray(item) ? item.map((entry) => typeof entry === "string" ? entry : JSON.stringify(entry)).join(", ") : item && typeof item === "object" ? Object.entries(item).map(([k, v]) => `${titleCase(k)} ${typeof v === "string" ? v : JSON.stringify(v)}`).join(", ") : String(item)}`;
    return (Array.isArray(value) ? value.map((item) => line("", item)) : Object.entries(value).map(([key, item]) => line(key, item))).join("\n") || text;
  }
