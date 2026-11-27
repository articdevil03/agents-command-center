  "use strict";
  // ---------- details: activity, changes, notes and usage ----------
  function renderSide() {
    const tab = currentTab();
    $("side").hidden = !sideOpen; $("main").classList.toggle("side", sideOpen);
    $("sideBtn").setAttribute("aria-pressed", String(sideOpen));
    const rows = activity.filter((item) => !item.tabId || item.tabId === tab?.id);
    $("feed").innerHTML = rows.length ? rows.map((item) => `<div class="ev"><span class="d ${esc(item.type)}"></span><span class="x">${esc(item.text)}</span><time>${esc(item.at)}</time></div>`).join("") : '<span class="faint">Nothing yet in this tab.</span>';
    renderUsage(tab);
    renderLower();
  }
  function renderUsage(tab) {
    const usage = $("usage");
    if (!tab) { usage.innerHTML = '<span class="faint">No usage reported yet.</span>'; return; }
    $("usageTitle").textContent = `This session in ${tab.name}`;
    // Numbers only where the server measured them (the leader's last turn, each live run); every other seat says Not reported.
    const rows = [];
    const lead = leader(tab);
    for (const seat of tab.crew) {
      if (seat.isLeader) { rows.push({ seat, model: formatModel(seat.cli, seat.model, tab), value: formatUsage(tab.leaderUsage) }); continue; }
      const live = (tab.runs ?? []).filter((run) => run.seatSlotId === seat.slot && run.status === "working" && formatUsage(run.usage));
      if (live.length) for (const run of live) rows.push({ seat, model: formatModel(run.cli, run.model), value: formatUsage(run.usage) });
      else rows.push({ seat, model: formatModel(seat.cli, seat.model), value: null });
    }
    // An advisor is a per-seat setting now: every seat that has one shows its row, whichever seat it is.
    const advisors = tab.crew.filter((seat) => seat.advisor && cliCap(seat.cli)?.advisor);
    const row = (picture, name, model, value, note) => `<div class="useRow${value ? "" : " unmeasured"}">${picture}<span title="${esc(name)} · ${esc(model)}">${esc(name)} <span class="faint">· ${esc(model)}</span></span>${value ? `<span class="v">${esc(value)}</span>` : `<span class="nr">${esc(note)}</span>`}</div>`;
    usage.innerHTML = (rows.some((item) => item.value) ? "" : '<p class="faint" data-usage-empty>No usage reported yet.</p>')
      + rows.map((item) => row(seatImg(item.seat), item.seat.name, item.model, item.value, "Not reported")).join("")
      + advisors.map((seat) => row('<span class="advglyph" aria-hidden="true">✦</span>', `Advisor for ${seat.name}`, formatModel(seat.cli, seat.advisor), null, "Not reported separately")).join("");
    $("contextLine").textContent = lead ? `${lead.name}'s context: ${contextLine(tab)} · ${formatModel(lead.cli, lead.model, tab)}. Numbers cover the leader's last turn and live runs; a finished run's numbers stay in its own log.` : "";
  }
  function renderLower() {
    document.querySelectorAll(".pills [data-l]").forEach((button) => { const on = button.dataset.l === lowerSection; button.setAttribute("aria-selected", String(on)); button.tabIndex = on ? 0 : -1; });
    $("sideBody").setAttribute("aria-labelledby", `sp-${lowerSection}`);
    $("feed").hidden = lowerSection !== "activity";
    $("usagePanel").hidden = lowerSection !== "usage";
    $("lowerBody").hidden = !["changes", "notes"].includes(lowerSection);
    if (lowerSection === "changes") renderChanges();
    else if (lowerSection === "notes") renderNotes();
  }
  // What git measured about the branch's tracking branch. Only a tracking branch confirmed equal says Up to date; a payload with no upstream state says it is unavailable.
  function remoteState(changes) {
    const count = (value) => Math.max(0, Number(value) || 0), plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    if (changes.upstream === "none") return { text: "No upstream branch set. Nothing to compare with.", ok: false };
    if (changes.upstream === "gone") return { text: "Upstream branch is gone", ok: false };
    if (changes.upstream !== "present") return { text: "Remote status unavailable", ok: false };
    const ahead = count(changes.ahead), behind = count(changes.behind);
    if (ahead && behind) return { text: `${plural(ahead, "commit")} not pushed · ${behind} behind (diverged)`, ok: false };
    if (ahead) return { text: `${plural(ahead, "commit")} not pushed`, ok: false };
    if (behind) return { text: `${plural(behind, "commit")} behind`, ok: false };
    return { text: "Up to date", ok: true };
  }
  function renderChanges() {
    const tab = currentTab(); const changes = tab?.changes;
    if (!tab || !changes) { $("lowerBody").innerHTML = '<p class="faint" data-change-unavailable style="margin:0">Git status is unavailable right now. It is read again when a run finishes or you open this tab.</p>'; return; }
    if (!changes.repo) { $("lowerBody").innerHTML = `<div class="kv"><span>Folder</span><span class="path" title="${esc(tab.folder)}">${esc(tab.folder)}</span></div><p class="change-empty faint" data-change-not-repo style="margin:0">Not a git repository. This folder has no commits or uncommitted files to show.</p>`; return; }
    const files = Array.isArray(changes.uncommittedFiles) ? changes.uncommittedFiles : [];
    const remote = remoteState(changes);
    // Only an explicit null (the server saw an unborn branch) says no commit exists; a failed lookup or a payload with no lastCommit field is unavailable.
    const hash = changes.lastCommit === null ? "No commit recorded" : changes.lastCommit?.hash ?? "Last commit unavailable right now";
    const rows = [
      `<div class="kv" data-change-row="branch"><span>Branch</span><span class="mono" title="${esc(changes.branch ?? "Unknown")}">${esc(changes.branch ?? "Unknown")}</span></div>`,
      `<div class="kv" data-change-row="commit"><span>Last commit</span><span class="mono" title="${esc(`${hash}${changes.lastCommit?.subject ? ` ${changes.lastCommit.subject}` : ""}`)}">${esc(hash)}</span></div>`,
      `<div class="kv" data-change-row="remote"><span>Remote</span><span style="color:${remote.ok ? "var(--working-text)" : "var(--warn-text)"}">${esc(remote.text)}</span></div>`,
      `<div class="kv" data-change-row="files"><span>Not committed</span><span class="mono change-count" style="color:${files.length ? "var(--warn-text)" : "var(--text-2)"}">${files.length} file${files.length === 1 ? "" : "s"}</span></div>`,
    ];
    const fileList = files.length ? `<div class="fl changes-files" data-change-file-list>${files.map((file) => {
      const status = file.status === "??" ? "A" : (String(file.status || "?").match(/[MAD]/)?.[0] ?? "M");
      return `<div><b class="${status}" aria-label="${status}">${status}</b><span title="${esc(file.path)}">${esc(file.path)}</span></div>`;
    }).join("")}</div>` : '<span class="faint">Working tree clean.</span>';
    $("lowerBody").innerHTML = `${rows.join("")}${fileList}`;
  }
  function openObsidianVault() {
    const vaultPath = serverState?.settings?.vault?.path;
    if (!vaultPath) return;
    if (!window.cc || typeof window.cc.openObsidian !== "function") return;
    const url = `obsidian://open?path=${encodeURIComponent(vaultPath)}`;
    Promise.resolve(window.cc.openObsidian(url)).then((result) => {
      if (result?.ok === false) showToast(result.message ?? "Could not open Obsidian");
    }).catch((error) => showToast(error?.message ?? "Could not open Obsidian"));
  }
