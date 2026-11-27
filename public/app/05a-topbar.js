// Command Center page script, part 5a: the top bar (project tabs, the sound button). Ordered classic scripts (index.html loads public/app/*.js in name order) share one scope.
  "use strict";
  // ---------- top bar ----------
  function renderHeader() {
    const entry = activeEntry();
    const project = entry?.project;
    const tab = entry?.tab;
    if (project && tab) projectLastTab.set(project.id, tab.id);
    // Opening a project reads it; a removed project takes its mark with it.
    if (project) unreadProjects.delete(project.id);
    for (const id of unreadProjects) if (!findProject(id)) unreadProjects.delete(id);
    const box = $("ptabs");
    const focusedProject = document.activeElement?.closest?.("#ptabs .ptab")?.dataset.projectId;
    const focusedMenu = document.activeElement?.closest?.("#ptabs [data-project-menu]")?.dataset.projectMenu;
    box.innerHTML = visibleProjects().map((item) => {
      const on = item.id === project?.id, marker = attentionMark(attentionFor(item.tabs.filter((candidate) => !hiddenTab(candidate.id)))), unread = unreadProjects.has(item.id);
      // The options button is the tab's neighbour, not its child: a tab (role=tab) holds no other control.
      return `<div class="ptabw${on ? " sel" : ""}"><div class="ptab" role="tab" data-project-id="${esc(item.id)}" aria-controls="stage" tabindex="${on ? 0 : -1}" aria-selected="${String(on)}" title="${esc(item.name)}${marker ? ` · ${esc(marker.label)}` : ""}${unread ? " · unread" : ""}"><span class="pn"${on ? ' id="projName"' : ""} title="${esc(item.name)}">${esc(item.name)}</span>${dupHint(item, "project")}${marker ? `<i class="pdot${marker.bad ? " bad" : ""}" role="img" aria-label="${esc(marker.label)}"></i>` : ""}${unread ? '<i class="pdot unread" role="img" aria-label="unread"></i>' : ""}</div><button type="button" class="dots" data-project-menu="${esc(item.id)}" aria-haspopup="dialog" aria-expanded="false" aria-label="Options for ${esc(item.name)}" title="Project options"${on ? "" : ' tabindex="-1"'}>${ICONS.dots}</button></div>`;
    }).join("");
    box.querySelectorAll(".ptab").forEach((node) => {
      node.addEventListener("click", () => selectProject(node.dataset.projectId));
      node.addEventListener("keydown", (event) => tabKeys(event, node, box, ".ptab", (next) => selectProject(next.dataset.projectId)));
    });
    box.querySelectorAll("[data-project-menu]").forEach((button) => button.addEventListener("click", (event) => { event.stopPropagation(); const item = findProject(button.dataset.projectMenu); if (item) togglePopover($("ctxPop"), button, () => projectMenu(item, button)); }));
    if (focusedMenu) box.querySelector(`[data-project-menu="${CSS.escape(focusedMenu)}"]`)?.focus({ preventScroll: true });
    else if (focusedProject) box.querySelector(`[data-project-id="${CSS.escape(focusedProject)}"]`)?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      const more = $("pmore"); more.hidden = box.scrollWidth <= box.clientWidth + 1;
      const selected = box.querySelector(".ptabw.sel");
      if (selected && !more.hidden) { const r = selected.getBoundingClientRect(), b = box.getBoundingClientRect(); if (r.left < b.left || r.right > b.right) box.scrollLeft += r.left < b.left ? r.left - b.left - 14 : r.right - b.right + 14; }
    });
    renderInboxButton();
    renderSoundButton();
    const meImage = $("meImg");
    const wanted = mePic();
    if (meImage.getAttribute("src") !== wanted) { meImage.dataset.fellBack = ""; meImage.src = wanted; }
    meImage.dataset.fallback = `/avatars/${ME_DEFAULT}`;
    applyTheme(activeTheme);
  }
  // Tabs, project tabs and Details pills: arrows, Home and End move and select; Enter and Space select.
  function tabKeys(event, node, box, selector, choose) {
    if (event.target !== node) return;
    const choices = $$(selector, box); const index = choices.indexOf(node);
    let next = null;
    if (event.key === "ArrowRight") next = choices[(index + 1) % choices.length];
    if (event.key === "ArrowLeft") next = choices[(index + choices.length - 1) % choices.length];
    if (event.key === "Home") next = choices[0];
    if (event.key === "End") next = choices.at(-1);
    if (next) { event.preventDefault(); next.focus(); choose(next); }
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(node); }
  }
  // A finished reply (or a failed one) in a project that is not shown marks that project's tab until it is opened.
  function markUnread(tabId) {
    const project = allTabs().find(({ tab }) => tab.id === tabId)?.project;
    if (!project || project.id === currentProject()?.id || unreadProjects.has(project.id)) return;
    unreadProjects.add(project.id); renderHeader();
  }
  // The completion sound's speaker opens a popover: its switch is the same bellEnabled pref as Settings > Behaviour, its slider the bellVolume pref.
  // The speaker shows muted when the sound is off or at 0%.
  let soundSliding = false; // the slider moved and was not let go yet: a state redraw must not pull it back
  function renderSoundButton() {
    const on = Boolean(pref("bellEnabled", false)), volume = bellVolume(), button = $("soundBtn");
    button.dataset.muted = String(!on || volume === 0);
    button.title = on ? `Completion sound: on, ${volume}%` : "Completion sound: off";
    $("soundPop").dataset.on = String(on);
    $("soundSwitch").setAttribute("aria-checked", String(on));
    if (!soundSliding) $("soundVol").value = String(volume);
    showSoundLevel();
  }
