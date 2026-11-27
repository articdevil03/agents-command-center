// Old rows whose `from` text moved when the final audit fix pack (blocks A to I) rewrote their target files.
// A repoint keeps the row's name and what it breaks (the `to` follows the new source the same way) and, where the code moved, the file.
// Each entry: row name -> { from, to, file? }. A row not listed here passes through unchanged.
const NL = "\n";
const R = {
  "ccmm-h10a-idempotent-add-by-draft-id": { from: "if (remembered !== undefined && known !== undefined) {", to: "if (false) {" },
  "ccmm-r1a-same-draft-changed-text-updates": {
    from: "const saved = store.editNote(tabId, nothingElseChanged ? current.memory.revision : expectedRevision, known, value);" + NL
      + "      draftIds.remember(draftScope(tabId), draftId, known, saved.revision);" + NL
      + "      return { revision: saved.revision, updated: true, noteId: known };",
    to: "return { revision: current.memory.revision, already: true, noteId: known };" },
  "ccpa-schema-overlapping-blocks": { from: "invalid: (plan: Plan) => !plan.integration && blocksOverlap(plan) },", to: "invalid: (plan: Plan) => false && blocksOverlap(plan) }," },
  "ccpa-recovery-publication-brake": {
    from: "try { publishEndReceipt(dir, ended); } catch { result.unchecked = true; return; }",
    to: "unlinkSync(file);" + NL + "      try { publishEndReceipt(dir, ended); } catch { result.unchecked = true; return; }" },
  "ccpa-ui-unknown-needs-you": {
    from: 'for (const run of tab.recoveryRuns ?? []) if (recoveryNeedsYou(run)) items.push({ type: "recovery", tab, run, bad: true });',
    to: 'for (const run of []) if (recoveryNeedsYou(run)) items.push({ type: "recovery", tab, run, bad: true });' },
  "audit-p5-branch-full-ref": {
    from: 'const branchRef = (await probe("symbolic-ref", "--quiet", "HEAD"))',
    to: 'const branchRef = (await probe("symbolic-ref", "--quiet", "--short", "HEAD"))' },
  "audit-p5-unstage-first-failure": {
    from: 'if (now === null) await git("rm", "--cached", "-f", "-r", "--ignore-unmatch", "--", ...owned);',
    to: "if (now === null) { /* pack staging left behind */ }" },
  "audit-p1-git-no-staging-restore": { from: 'await git("reset", "-q", now, "--", ...owned);', to: "/* staging restoration removed */" },
  "audit-p1-git-unstage-unrelated": { from: 'await git("reset", "-q", now, "--", ...owned);', to: 'await git("reset", "-q", now);' },
  "audit-p1-git-skip-head-confirmation": {
    from: 'if (now !== before && !branchDrifted) throw new Error("The commit may have completed. Reconcile it before continuing.");',
    to: "/* HEAD confirmation removed */" },
  // The "/" boundary now lives in one helper (isOwned); each row breaks it at its own call site, as before.
  "audit-p1-git-prefix-staged": {
    from: "staged.some(isOwned)",
    to: "staged.some((name) => owned.some((p) => name === prefix + p || name.startsWith(prefix + p)))" },
  "audit-p1-git-prefix-committed": {
    from: "committed.some((name) => !isOwned(name))",
    to: "committed.some((name) => !owned.some((p) => name === prefix + p || name.startsWith(prefix + p)))" },
  "audit-p1-history-prefix-outgoing": {
    from: "outgoing.find((name) => !isOwned(name))",
    to: "outgoing.find((name) => !owned.some((p) => name === prefix + p || name.startsWith(prefix + p)))" },
  // from is derived: the old inline owned.some at the end of the condition is now isOwned.
  "fcx-checkpoint-verification": { from: null, to: "if (false)" },
  "guard-single-instance-second-instance-wiring": {
    from: 'app.on("second-instance", () => {' + NL
      + "    // A stop that could not be confirmed keeps the app open: a second launch only brings the warning back and relaunches once the stop is confirmed." + NL
      + "    if (quitHeld) { relaunchAfterQuit = true; showStopWarning(); return; }" + NL
      + "    if (serverStopping && (quitPending || !showingFailure)) { relaunchAfterQuit = true; return; }" + NL
      + "    const win = BrowserWindow.getAllWindows()[0];" + NL
      + "    if (!win) return;" + NL
      + "    if (win.isMinimized()) win.restore();" + NL
      + "    win.focus();" + NL
      + "  });",
    to: "" },
  "guard-notif-toggle-aria-pressed": {
    file: "public/app/01-markdown-state.js",
    from: '    $("setBody")?.querySelectorAll("[data-setting]").forEach((button) => button.setAttribute("aria-checked", String(settingValue(button.dataset.setting))));' + NL,
    to: "" },
  "guard-client-pref-send-call": { from: 'const sent = send({ type: "updateClientPref", key, value, requestId: record.requestId });', to: "const sent = true;" },
  "guard-rightpanel-width-write": { from: '    saveClientPref("rightPanelWidth", value);' + NL, to: "" },
  "guard-topbar-pg-sound-persists": { from: 'if (saveClientPref("bellEnabled", next) && next', to: "if (true && next" },
  "guard-topbar-pg-sound-override": { file: "public/app/01-markdown-state.js", from: "clientPrefOverrides.set(key, value); prefRequests.set(key, record);", to: "prefRequests.set(key, record);" },
  "guard-topbar-pg-sound-sample-on-enable": { from: 'if (saveClientPref("bellEnabled", next) && next && pref("bellEnabled", false) === true) playCompletionSound();', to: 'saveClientPref("bellEnabled", next);' },
  "guard-topbar-pg-sound-button-render": { from: "renderSoundButton(); paintSettingSwitches();", to: "paintSettingSwitches();" },
  "guard-topbar-pg-looks-theme-send": {
    from: 'function setTheme(theme) { const sent = saveClientPref("theme", theme); applyTheme(sent ? pref("theme", theme) : theme); }',
    to: "function setTheme(theme) { applyTheme(theme); }" },
  "guard-topbar-pg-looks-theme-back-to-localstorage": {
    from: 'function setTheme(theme) { const sent = saveClientPref("theme", theme); applyTheme(sent ? pref("theme", theme) : theme); }',
    to: 'function setTheme(theme) { setStored("cc-theme", theme); applyTheme(theme); }' },
  "guard-topbar-pg-looks-override-compare": {
    file: "public/app/01-markdown-state.js",
    from: "JSON.stringify(actualPrefs?.[key]) === JSON.stringify(value)", to: "actualPrefs?.[key] === value" },
  "guard-pack2-r1-failed-kill-keeps-registry-file": {
    from: "      if ((await killEach(killOrder(decided.live, now), counted)).includes(false)) { result.unchecked = true; return; } // a failed kill keeps the file, so the next start retries" + NL
      + "      const after = await deps.list();" + NL
      + '      if (!after || inspectTree(decided.tree, after).state !== "ended") { result.unchecked = true; return; }' + NL,
    to: "      await killEach(killOrder(decided.live, now), counted);" + NL },
  "guard-pack8-r1-email-lockfile-exempt": {
    from: "if (!EMAIL_OK.test(match[0]) && !lockfileDeprecation(path, text, match)) found.push(",
    to: 'if (!EMAIL_OK.test(match[0]) && path !== "package-lock.json") found.push(' },
  "p28-stop-gate": { from: "stopped.then((confirmed) => {", to: "Promise.resolve(true).then((confirmed) => {" },
  "p28-relaunch-setter": { from: "!showingFailure)) { relaunchAfterQuit = true;", to: "!showingFailure)) {" },
  "p29-scan-node-modules": {
    from: "  for (const [position, { path, bytes }] of files.entries()) {",
    to: "  for (const [position, { path, bytes }] of files.entries()) {" + NL + '    if (packaged && path.startsWith("node_modules/")) continue;' },
};
// The ownership check the old fcx row replaced inline now calls isOwned.
const OWNED_INLINE = '!owned.some((p) => name === p || name.startsWith(p + "/")))';

export function afRepoint(row) {
  const fix = R[row[0]];
  if (!fix) return row;
  const next = [...row];
  if (fix.file) next[1] = fix.file;
  next[2] = fix.from ?? row[2].replace(OWNED_INLINE, "!isOwned(name))");
  next[3] = fix.to;
  return next;
}
