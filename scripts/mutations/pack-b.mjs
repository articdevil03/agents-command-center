export const packBMutations = [
  ["ccpb-ship-choice-after-revision","server/fixed-crew/task-shipping.ts","const virgin = !task.scopeWasApproved && task.stage === \"planned\"","const virgin = task.planVersion === 1 && !task.scopeWasApproved && task.stage === \"planned\""],
  ["ccpb-title-after-revision","server/main/commit-subject.ts","taskTitle(firstScope?.trim() || scope, 72 - prefix.length)","taskTitle(scope, 72 - prefix.length)"],
  ["ccpb-skip-grouping","public/gates/status.js","for (const skip of G.groupSkips(skips)) box.append(skipLine(skip, catalog, when));","for (const skip of skips) box.append(skipLine({ ...skip, count: 1, stages: [skip.operation] }, catalog, when));"],
  ["ccpb-name-example-after-prepare", "server/main/messages/projects.ts", 'name = validateNewName(name, draft.projects, "project", id);', 'name = validateNewName(name, workspaces.projects, "project", id);'],
  ["ccpb-snapshot-across-plan-versions","server/fixed-crew/task-plan.ts","  rulesSnapshot = current.rulesSnapshot;","  rulesSnapshot = rulesSnapshot;"],
  ["ccpb-commit-subject","server/main/fixed-task-actions.ts","commitSubject(task.plan.scope, action.kind as \"checkpoint\" | \"commit\", firstScopeOf(task))","task.plan.scope"],
  ["ccpb-name-addproject-stored","server/main/messages/projects.ts","draft.projects.push({ id, name, folder, tabs: [tab] });","draft.projects.push({ id, name: message.name.trim(), folder, tabs: [tab] });"],
  ["ccpb-page-stop-note-steer","public/app/07-chat.js","      && !savedPageNotice(tabId, note.text, note.afterRevision)","      && true"],
  ["ccpb-scratch-attachments","server/fixed-crew/task-scratch.ts","if (!entry.isDirectory()) return false;","if (!entry.isDirectory()) { id(entry.name); return false; }"],
  ["ccpb-page-rail-no-model","public/app/06-crew-rail.js","seats.forEach((seat, index) => {","seats.filter((seat) => !seat.unassigned).forEach((seat, index) => {"],
  ["ccpb-name-inner-space","server/main/tab-names.ts","name.trim().replace(/\\s+/gu, \" \")","name.trim()"],
  ["ccpb-page-stop-note-once","public/app/07-chat.js","if (notes.some((note) => note.text === text && note.afterRevision === afterRevision)) return;","if (false) return;"],
  ["ccpb-page-rough-wait","public/fixed-crew/task-view.js","if (task.plan.visibleWork && task.stage === \"rough\" && task.roughRevision === revisionOf(task)","if (false && task.plan.visibleWork && task.stage === \"rough\" && task.roughRevision === revisionOf(task)"],
  ["ccpb-dataroot-execution-logs","server/project-folders.ts","...Object.values(DATA_FOLDERS), SETTINGS_FILE","...Object.values(DATA_FOLDERS).filter((name) => name !== DATA_FOLDERS.executionLogs), SETTINGS_FILE"],
  ["ccpb-vault-handover-identity", "server/memory/publish.ts", 'if (owner !== expected)', 'if (false)'],
  ["ccpb-leader-snapshot", "server/main/leader-turn.ts", '? { available: true, snapshot: activeTask.rulesSnapshot, taskRunning: true }', '? { ...createWorkRulesStore(dataRoot).read(tabId), taskRunning: true }'],
  ["ccpb-gate-historical-display", "server/main/task-gate-messages.ts", 'historicalPassAudit: !!task && !Object.hasOwn(task.policySnapshot?.gates ?? {}, "pass-audit"),', 'historicalPassAudit: false,'],
  ["ccpb-upload-junction", "server/main/uploads.ts", 'if (info.isSymbolicLink() || !info.isDirectory())', 'if (false)'],
  ["ccpb-page-stop-note","public/app/04-messages.js"," && !savedStoppedReplies.has(message.tabId)",""],
  ["ccpb-page-note-order","public/app/07-chat.js","note.afterRevision === afterRevision","true"],
  ["ccpb-page-upload-name","public/app/07b-attachments.js","encodeURIComponent(uploadName)","encodeURIComponent(attachmentLabel(item.name, \"Attachment\"))"],
  ["ccpb-live-isolation-force","test/live-data-imports.ts"," && assignedBefore(\"CC_TEST_FORCE_PACKAGED\", entry.index)",""],
  ["ccpb-tab-name-visible","server/main/tab-names.ts","if (!/[^\\s\\p{Cf}\\p{Default_Ignorable_Code_Point}]/u.test(name))","if (false)"],
  ["ccpb-dataroot-project","server/main/workspace.ts","if (isInternalDataPath(dataRoot, canonical))","if (false)"],
  ["ccpb-page-editor-scope","public/work-rules/editor.js","scope: v.tabId ? \"tab\" : \"global\", revision: entry.revision","scope: \"global\", revision: entry.revision"],
  ["ccpb-page-editor-draft","public/work-rules/editor.js","if (button.dataset.wr === \"scope\") { scope =","if (button.dataset.wr === \"scope\") { drafts.clear(); scope ="],
  ["ccpb-page-proposal-preview","public/work-rules/proposal.js","const diff = changes(parsed.before, parsed.after), check = checks.get(approvalId);","const diff = changes(parsed.after, parsed.before), check = checks.get(approvalId);"],
  ["ccpb-page-audit-click","public/work-rules/pass-audit.js","chosen.add(input.dataset.fctPassFix)","chosen.add(audit.list[0].findingId)"],
  ["ccpb-page-audit-double-submit","public/work-rules/pass-audit.js","submits.set(requestId, { tabId: tab.id, total: audit.list.length, fix: fixIds.length });","void requestId;"],
  ["ccpb-page-wizard-step","public/first-run/steps.js","    Object.freeze({ id: \"rules\", title: \"Work rules\" }),\n",""],
  ["ccpb-page-wizard-folder","public/first-run/view.js","message.type !== \"error\" && message.ok === true","true"],
  ["ccpb-page-wizard-mode-payload","public/first-run/view.js","permissionMode: draft.mode","permissionMode: \"accept\""],
  ["ccpb-page-wizard-draft","public/first-run/view.js","sessionStorage.setItem(STORE, JSON.stringify(Object.fromEntries(KEPT.map((key) => [key, draft[key]]))))","sessionStorage.setItem(STORE, \"{}\")"],
  ["ccpb-page-wizard-double-start","public/first-run/view.js","page.sendSettingsAction(KEY.complete, confirmBypass ? { ...payload, confirmBypass: true } : payload)","page.sendSettingsAction(KEY.complete + crypto.randomUUID(), confirmBypass ? { ...payload, confirmBypass: true } : payload)"],
  ["ccpb-page-image-decode-wait","public/app/07b-attachments.js","if (check && !(await check()))","if (false && check && !(await check()))"],
  ["ccpb-page-save-button-state","public/app/07-chat.js","button.disabled = saving || Boolean(blocked);","button.disabled = saving;"],
  ["ccpb-page-stop-empty","public/app/04-messages.js","addPageNote(message.tabId, \"Stopped before the first reply. Nothing from this reply is in the chat.\");","void message;"],
  ["ccpb-page-phrase-enable","public/app/09-needs-you-stopping.js","button.disabled = !matches;","button.disabled = true;"],
  ["ccpb-page-extras-byte-limit","public/fixed-crew/view.js","!dirty || over || state.saving || state.busy","!dirty || state.saving || state.busy"],
  ["ccpb-page-plan-refusal-visible","public/app/04-messages.js","addPageNote(item.tabId, \"You allowed it, but Plan only is on, so this crew work was not started. Switch the tab out of Plan only, then ask the Leader again.\");","void item;"],
  ["ccpb-proposal-preview","server/work-rules/proposals.ts","afterRules = value.scope === \"global\" ? defaultWorkRules() : read.settings.global;","afterRules = defaultWorkRules();"],
  ["ccpb-audit-ship-call","server/fixed-crew/task-gates.ts","    assertPassAudit(task, action.kind);","    void task;"],
  ["ccpb-audit-finish-call","server/fixed-crew/task-completion.ts","  assertPassAudit(task, \"complete\");","  void task;"],
  ["ccpb-folder-probe-cleanup","server/first-run/folder-validation.ts","try { unlinkSync(probe); return; }","try { return; }"],
  ["ccpb-model-launch-select","server/main/fixed-task-launch.ts","  assertModelEligible(assignment.cli, assignment.model, requested, fixedCatalogue(false));","  void assignment;"],
  ["ccpb-model-launch-assert","server/main/fixed-task-launch.ts","  assertModelEligible(execution.assignment.cli, execution.assignment.model, execution.role, fixedCatalogue(false));\n  const task = fixedTasks.get(tabId);","  const task = fixedTasks.get(tabId);"],
  ["ccpb-save-eligibility", "server/main/save-handover.ts", '({ eligible: false, state, reason })', '({ eligible: true, state, reason })'],
  ["ccpb-save-read-first", "server/main/save-handover.ts", 'pendingHandoverReads.has(tabId) && !(activeLeaderTurns.has(tabId) && handoverReadTurns.has(tabId))', 'false'],
  ["ccpb-save-owner", "server/main/save-handover.ts", 'request.mode === "ask"', 'false'],
  ["ccpb-save-publication", "server/memory/publish.ts", '    io.writeFileSync(descriptor, content, "utf8");', '    writeFileSync(destination, ""); io.writeFileSync(descriptor, content, "utf8");'],
  ["ccpb-save-receipt-setter", "server/main/save-handover.ts", '      saveReceipts.set(actor.tabId, receipt);', '      void receipt;'],
  ["ccpb-save-late", "server/main/save-handover.ts", '    throw new Error("Save is no longer current. Nothing was published by this result.");', '    return;'],
  ["ccpb-save-vault-only", "server/main/save-handover.ts", '      request.receipt = receipt;', '      if (receipt.vault.status === "failed") receipt.local = receipt.vault; request.receipt = receipt;'],
  ["ccpb-attachment-name", "server/chat-store.ts", '...(files.length ? { files: [...files] } : {}), ...attachmentNames(names, images, files)', '...(files.length ? { files: files.map((file, index) => names.fileNames?.[index] ?? file) } : {}), ...attachmentNames(names, images, files)'],
  ["ccpb-attachment-steer", "server/main/leader-turn.ts", 'message.text, images, Date.now(), requestId, files, names)', 'message.text, images, Date.now(), requestId, files)'],
  ["ccpb-image-signature", "server/main/http.ts", 'if (!imageSignatureMatches(body, mime))', 'if (false)'],
  ["ccpb-leader-edit-boundary", "server/leader/crew-policy.ts", 'return crewOnly() && !LOCAL_TOOLS.has(tool)', 'return crewOnly() && !["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(tool) && !LOCAL_TOOLS.has(tool)'],
  ["ccpb-setup-mode", "server/settings/service.ts", "    this.state.permissionModes[tabId] = permissionMode;\n  }\n  takeRecoveryNotice", "    void permissionMode;\n  }\n  takeRecoveryNotice"],
  ["ccpb-setup-publish-order", "server/main/messages/projects.ts", "  const rollback = options.beforePublish?.(tabId);\n  let published = false;\n  try { syncWorkspace(draft, () => { published = true; }); }", "  let rollback: void | (() => void);\n  let published = false;\n  try { syncWorkspace(draft, () => { published = true; }); rollback = options.beforePublish?.(tabId); }"],
  ["ccpb-setup-provenance", "server/first-run/complete.ts", "if (tab?.fixedCrew) tab.fixedCrew.preferences.leader.source = \"auto\";", "if (tab?.fixedCrew) tab.fixedCrew.preferences.leader.source = \"user\";"],
  ["ccpb-setup-adapter", "server/first-run/complete.ts", "      assertCrewAdapter(cli, () => crewOnlyOn(dataRoot, tabId));", "      void cli;"],
  ["ccpb-folder-recheck", "server/first-run/complete.ts", "const folder = validateFirstRunFolder(message.folder);", "const folder = message.folder;"],
  ["ccpb-folder-stale", "server/first-run/messages.ts", "type: \"firstRunFolderValidation\", requestId, ok: true, folder", "type: \"firstRunFolderValidation\", ok: true, folder"],
  ["ccpb-tab-duplicate", "server/main/tab-names.ts", "if (siblings.some((item) => item.id !== exceptId && nameKey(item.name) === nameKey(name)))", "if (false)"],
  ["ccpb-model-alias","server/fixed-crew/model-eligibility.ts","return candidates[0];","return undefined;"],
  ["ccpb-model-preserve","server/fixed-crew/assignment.ts","if (current.source === \"user\") return current;","if (false) return current;"],
  ["ccpb-model-auto","server/fixed-crew/assignment.ts","&& modelEligibility(cli.id, model, seat, catalogue).status !== \"known-incompatible\"","&& true"],
  ["ccpb-model-manual","server/main/fixed-crew.ts","  assertModelEligible(assignment.cli, assignment.model, slot, catalogue);",""],
  ["ccpb-model-bulk","server/fixed-crew/bulk-assignment.ts","    assertModelEligible(selected.cli, selected.model, slot, catalogue);",""],
  ["ccpb-model-preview","server/fixed-crew/preferences.ts","if (selected) assertModelEligible(selected.cli, selected.model, slot as FixedSlot, catalogue);","void selected;"],
  ["ccpb-model-launch","server/main/fixed-task-launch.ts","    assertModelEligible(assignment.cli, assignment.model, slot, fixedCatalogue(false));",""],
  ["ccpb-model-projection","server/config.ts","...(discovered?.capabilities ? { capabilities: discovered.capabilities } : {})","...{}"],
  ["ccpb-inventory-skill-file","server/settings/skill-inventory.ts","if (entry.name === \"SKILL.md\" && info.isFile())","if (info.isDirectory())"],
  ["ccpb-inventory-unknown","server/settings/skill-inventory.ts","status: previous?.checkedAt != null ? \"stale\" : \"unknown\",","status: \"known\","],
  [
    "ccpb-rules-seed",
    "server/work-rules/store.ts",
    "if (bytes === null) {",
    "if (false && bytes === null) {"
  ],
  [
    "ccpb-rules-empty",
    "server/work-rules/store.ts",
    "const settings = validateRulesSettings(JSON.parse(bytes!.toString(\"utf8\")));",
    "const settings = validateRulesSettings(JSON.parse(bytes!.toString(\"utf8\"))); if (!settings.global.length) settings.global = defaultWorkRules();"
  ],
  [
    "ccpb-rules-override",
    "server/work-rules/store.ts",
    "const rules = tabId !== undefined && Object.hasOwn(settings.tabs, tabId) ? settings.tabs[tabId] : settings.global;",
    "const rules = settings.global;"
  ],
  [
    "ccpb-rules-revision-setter",
    "server/work-rules/store.ts",
    "    settings.revision++;",
    "    void settings.revision;"
  ],
  [
    "ccpb-rules-snapshot-setter",
    "server/fixed-crew/task-plan.ts",
    "    ...(rulesSnapshot === undefined ? {} : { rulesSnapshot: validateRulesSnapshot(rulesSnapshot) }),",
    ""
  ],
  [
    "ccpb-rules-prompt-call",
    "server/main/fixed-task-launch.ts",
    "!execution.taskId ? execution.rulesSnapshot : fixedTasks.get(tabId)?.rulesSnapshot, false, undefined, memory.text);",
    "undefined, false, undefined, memory.text);"
  ],
  [
    "ccpb-rules-role-filter",
    "server/work-rules/prompt-context.ts",
    "rule.enabled && rule.positions.includes(position)",
    "rule.enabled"
  ],
  [
    "ccpb-rules-digest",
    "server/work-rules/schema.ts",
    "if (snapshot?.digestVersion === 2) return { rulesSnapshot: { digestVersion: 2, rules: validateRulesSnapshot(snapshot).rules.filter((rule) => rule.enabled) } };",
    "return {};"
  ],
  [
    "ccpb-rules-history",
    "server/fixed-crew/task-types.ts",
    "if (Object.hasOwn(raw, \"rulesSnapshot\")) validateRulesSnapshot(raw.rulesSnapshot);",
    "validateRulesSnapshot(raw.rulesSnapshot);"
  ],
  ["ccpb-proposal-origin", "server/work-rules/proposals.ts", "current.tabId !== proposal.tabId || current.instance !== proposal.instance", "false"],
  ["ccpb-proposal-allow", "server/main/work-rule-tools.ts", "const allowed = await askLeaderApproval(actor.tabId, actor.instance, \"work-rule-change\", { command: proposal.summary });", "const allowed = true;"],
  ["ccpb-proposal-stale", "server/work-rules/proposals.ts", "  const fresh = prepareRuleProposal(root, proposal.tabId, proposal.instance, proposal.change);\n  if (fresh.scopeDigest !== proposal.scopeDigest || fresh.before !== proposal.before || fresh.after !== proposal.after) throw new Error(\"The work rules scope changed while approving\");\n  return applyRuleChange(root, proposal.tabId, proposal.change);", "  const revision = createWorkRulesStore(root).requireSnapshot(proposal.tabId).revision;\n  return applyRuleChange(root, proposal.tabId, { ...proposal.change, revision });"],
  ["ccpb-proposal-stop", "server/work-rules/proposals.ts", "if (!allowed) throw new Error(\"The user denied this action\");", "if (false) throw new Error(\"The user denied this action\");"],
  ["ccpb-audit-owner", "server/fixed-crew/task-pass-audit.ts", "if (actor.role !== \"owner\") throw new Error(\"Only the owner page may answer the PASS audit\");", "if (false) throw new Error(\"Only the owner page may answer the PASS audit\");"],
  ["ccpb-audit-setter", "server/fixed-crew/task-pass-audit.ts", "  task.passAudit = { digest, list: state.list, decisions: state.list.map(({ findingId }) => ({ findingId, decision: fixIds.includes(findingId) ? \"fix\" : \"keep\" })),\n    actor: { role: \"owner\", sessionId: actor.sessionId }, time: new Date().toISOString(), ...(history.length ? { history } : {}) };", "  void digest;"],
  ["ccpb-audit-list-change", "server/fixed-crew/task-pass-audit.ts", "const current = receipt?.digest === digest || kept !== undefined && listDigest(kept) === digest;", "const current = !!task.passAudit;"],
  ["ccpb-audit-fix-selection", "server/fixed-crew/task-gates.ts", "(task.triage[f.id]?.outcome === \"FIX\" || ownerSelectedFix(task, f.id))", "(task.triage[f.id]?.outcome === \"FIX\")"],
  ["ccpb-audit-on", "server/fixed-crew/task-pass-audit.ts", "  if (state.required) throw new Error(PASS_AUDIT_REFUSAL);", "  if (false) throw new Error(PASS_AUDIT_REFUSAL);"],
  ["ccpb-audit-off", "server/fixed-crew/task-pass-audit.ts", "    requireGate(task, \"pass-audit\", \"PASS audit skipped because the gate was OFF\", operation);", "    void operation;"],
  ["ccpb-audit-archive", "server/fixed-crew/task-archive.ts", "...(finishPassAudit(task) === undefined ? {} : { passAudit: finishPassAudit(task) })", "...{}"],
  ["ccpb-live-guard-compare","scripts/live-data-guard.mjs",".filter((name) => JSON.stringify(before[name]) !== JSON.stringify(after[name]));",".filter(() => false);"],
  ["ccpb-live-guard-test-leftover", "scripts/live-data-guard.mjs", 'entries[name] = { testTemporary: true };', 'void name;'],
  ["ccpb-live-isolation-scan","test/live-data-imports.ts","problems.push(`test/${name}`);","void name;"],
  ["ccpb-report-kind-context","server/fixed-crew/report-schema.ts","if (![\"review\", \"final\"].includes(execution.kind)","if (false && ![\"review\", \"final\"].includes(execution.kind)"],
  ["ccpb-report-finding-id","server/fixed-crew/task-reports.ts","f.executionId !== execution.id || typeof f.real","false || typeof f.real"],
  ["ccpb-report-triage-target","server/fixed-crew/task-transitions.ts","const finding = next.findings.find((f) => f.id === raw.findingId && f.real);","const finding = { id: raw.findingId };"],
  ["ccpb-report-refusal","server/fixed-crew/report-schema.ts","Set findings and resolved to []; set baseFinal to null. Put observations in the summary or ask for a review run.","Invalid report."],
  ["ccpb-task-output-page","server/main/task-tool-output.ts","const READ_PAGE = 8_000;","const READ_PAGE = 80_000;"],
  ["ccpb-owner-request-capture","server/fixed-crew/task-plan.ts","  const next = structuredClone(current);","  const next = structuredClone(current); next.firstScope = clampFirstScope(plan.scope);"],
  ["ccpb-planning-pending-clears","server/fixed-crew/task-presentation.ts","[\"reserved\", \"running\"].includes(run.status)","[\"reserved\", \"running\", \"done\"].includes(run.status)"],
  ["ccpb-stage-text","public/fixed-crew/task-view.js","return card(\"ok\", progress, \"progress\");","return card(\"ok\", \"Task\", \"progress\");"],
  ["ccpb-rules-notice-needs-task","server/work-rules/prompt-context.ts","(taskRunning ? taskRulesNotice(snapshot.revision) : currentRulesNotice(snapshot.revision))","taskRulesNotice(snapshot.revision)"],
  ["ccpb-scope-approved-set","server/fixed-crew/task-plan.ts","if (current.ownerScopeApproval) next.scopeWasApproved = true;","void current;"],
  ["ccpb-planning-pending-window","server/fixed-crew/task-presentation.ts","run.status === \"done\" && run.processEnded && now - (awaiting.get(run.id)?.endedAt ?? -Infinity) < windowMs()","false"],
  ["ccpb-discard-unapproved-plan","server/fixed-crew/task-discard.ts","if (task.ownerScopeApproval || task.scopeWasApproved || task.ownerRoughApproval || task.roughRevision || task.stage !== \"planned\" || task.executions.length) {","if (false) {"],
  ["ccpb-discard-all-or-nothing","server/fixed-crew/task-store.ts","else { try { publish(previous); }","else { try { void previous; }"],
  ["ccpb-pending-window-expiry","server/fixed-crew/task-presentation.ts","awaiting.delete(runId); onExpire(); }","awaiting.delete(runId); void onExpire; }"],
  ["ccpb-discard-state-refetch","public/fixed-crew/task-state.js"," && detail.discardState === summary.discardState",""],
  ["ccpb-title-lead-in-plural","server/fixed-crew/task-title.ts","(?:requests?|words|asks?)\\s*,?\\s*(?:(?:verbatim|exactly|as\\s+written)\\s*)?:","(?:request|words|asks?)\\s*,?\\s*(?:(?:verbatim|exactly|as\\s+written)\\s*)?:"],
  ["ccpb-original-request-extract","server/fixed-crew/task-archive-files.ts",'originalRequest: ownerRequestOf(firstScopeOf(task) ?? "")',"originalRequest: null"],
];

// Preserve the existing shipping mutation after adding rules to the approval digest.
export function packBRepoint(row) {
  if (row[0] === "ccpa2-subject") return [row[0], row[1], row[2].replace('commitSubject(task.plan.scope, action.kind as "checkpoint" | "commit")', 'commitSubject(task.plan.scope, action.kind as "checkpoint" | "commit", firstScopeOf(task))'), row[3]];
  if (["guard-pack13-addproject-message-dropped", "guard-pack13-addproject-failure-undoes-project"].includes(row[0])) return [row[0], row[1], row[2].replaceAll("message.name.trim()", "name"), row[3].replaceAll("message.name.trim()", "name")];
  const registrations = {
    "p26r5-list-scope": ["server/fixed-crew/task-archive-files.ts", "scope: taskTitle(firstScopeOf(archive.task) || archive.task.plan.scope)", "scope: archive.manifest.reason"],
    "ccpa-crew-personal-roster": ["server/leader/crew-policy.ts", "The app assignments win over personal terminal rosters.", "Use " + ["Boo", "gie"].join("") + " and Opus."],
    "ccpa-crew-missing-assignments": ["server/leader/crew-policy.ts", "App crew assignments for this tab: ${seats}.", "App crew assignments for this tab: unassigned."],
    "guard-scratch-follows-data-root": ["server/index.ts", "setScratchDir(join(dataRoot, DATA_FOLDERS.scratch));", "setScratchDir(join(root, DATA_FOLDERS.scratch));"],
    "guard-data-root-config-call-site": ["server/config-files.ts", "const configDir = join(dataRoot, DATA_FOLDERS.config);", "const configDir = join(repoRoot, DATA_FOLDERS.config);"],
    "guard-data-root-logs-call-site": ["server/runner.ts", "export const logsDir = join(resolveDataRoot(process.env, repoRoot), DATA_FOLDERS.logs);", "export const logsDir = join(repoRoot, DATA_FOLDERS.logs);"],
    "ccpb-page-note-order": ["public/app/07-chat.js", "filter((note) => note.afterRevision === afterRevision)", "filter((note) => true)"],
  };
  if (registrations[row[0]]) return [row[0], ...registrations[row[0]]];
  if (row[0] === "ccpa-fix8-rough-step") return [row[0], row[1], row[2].replace("Run and verify the Leader inspection of the rough; the owner's Approve rough button appears after that.", "The Leader still has to inspect the rough. Run and verify that inspection next. The Approve rough button appears after that."), row[3]];
  if (row[0] === "guard-packc-r2-upload-image-realpath") return [row[0], row[1],
    'const imageScratchDir = uploadScratchFolder();', 'const imageScratchDir = realpathSync(scratchDir);'];
  if (row[0] === "guard-packc-r2-upload-file-realpath") return [row[0], row[1],
    'const fileScratchDir = uploadScratchFolder();', 'const fileScratchDir = realpathSync(scratchDir);'];
  if (row[0] === "fcx-report-run") return [row[0], row[1],
    "if (report.runId !== execution.id) throw new Error(`Report belongs to another run. runId must be ${execution.id}. Copy this run's server-bound id.`);",
    "if (false) throw new Error(`Report belongs to another run. runId must be ${execution.id}. Copy this run's server-bound id.`);"];
  if (row[0] === "guard-pack16-preload-all-files") return [row[0], "scripts/live-data-guard.mjs",
    '["--import", "./test/crash-catcher-self.ts", "--test", "test/*.test.ts"]', '["--test", "test/*.test.ts"]'];
  const pageRepoints = {
  "upload-setter": [
    "public/app/07b-attachments.js",
    "    item.promise = (async () => {",
    "    void (async () => {"
  ],
  "guard-packc-permission-tab": [
    "public/app/09a-permissions.js",
    null,
    null
  ],
  "guard-packc-r7-escape-approval-summary": [
    "public/app/09-needs-you-stopping.js",
    "<span class=\"approval-path\">${esc(readableSummary(item.approval.summary))}</span>",
    "<span class=\"approval-path\">${readableSummary(item.approval.summary)}</span>"
  ],
  "guard-pack9-page-writer-line": [
    "public/app/10-dialogs-seat-card.js",
    "    if (writer) {",
    "    if (false) {"
  ],
  "guard-pack9-page-chat-confirm-flag": [
    "public/app/12-events-queue-init.js",
    "const payload = { type: \"chat\", tabId, text, requestId, ...attachmentPayload(stillAttached), ...(confirmBusy === true ? { confirmBusy: true } : {}) };",
    "const payload = { type: \"chat\", tabId, text, requestId, ...attachmentPayload(stillAttached) };"
  ],
  "guard-pack12-page-queue-confirm-flag": [
    "public/app/12-events-queue-init.js",
    "const payload = { type: steer ? \"steer\" : \"chat\", tabId, text: item.text, requestId, ...attachmentPayload(item.items), ...(confirmBusy === true ? { confirmBusy: true } : {}) };",
    "const payload = { type: steer ? \"steer\" : \"chat\", tabId, text: item.text, requestId, ...attachmentPayload(item.items) };"
  ],
  "guard-pack12-page-queued-images-dropped": [
    "public/app/12-events-queue-init.js",
    "...attachmentPayload(item.items)",
    "...attachmentPayload(item.items.filter(attachment => attachment.kind !== \"image\"))"
  ],
  "guard-pack12-page-queued-files-dropped": [
    "public/app/12-events-queue-init.js",
    "...attachmentPayload(item.items)",
    "...attachmentPayload(item.items.filter(attachment => attachment.kind !== \"file\"))"
  ]
};
  if (pageRepoints[row[0]]) { const [file, from, to] = pageRepoints[row[0]]; return [row[0], file, from ?? row[2], to ?? row[3]]; }
  if (row[0] === "p18-editor-load-order") {
    const update = text => text.replace('  <script defer src="/app/07a-conversation-dom.js"></script>', '  <script defer src="/app/07a-conversation-dom.js"></script>\n  <script defer src="/app/07b-attachments.js"></script>').replace('  <script defer src="/app/09-needs-you-stopping.js"></script>', '  <script defer src="/app/09-needs-you-stopping.js"></script>\n  <script defer src="/app/09a-permissions.js"></script>').replace('  <script defer src="/app/11-settings-render.js"></script>', '  <script defer src="/app/10a-settings-editors.js"></script>\n  <script defer src="/app/11-settings-render.js"></script>');
    return [row[0], row[1], update(row[2]), update(row[3])];
  }

  if (row[0] === "guard-pack9-page-run-unlock") return [row[0], row[1], row[2].replace("Another agent is working in this folder.", "Another agent is working in this folder or a related one."), row[3]];
  const saveFile = "server/main/save-handover.ts";
  const repoints = {
    "p31-save-plan-write": [saveFile, 'const root = request.mode === "plan" ? null : resolvedVault(request.vaultSetting);', 'const root = resolvedVault(request.vaultSetting);'],
    "p31-save-vault-read-guard": [saveFile, 'leaderNeedsVaultReplacement(tabId) || pendingHandoverReads.has(tabId)', 'pendingHandoverReads.has(tabId)'],
    "p31-save-retry-history": [saveFile, 'if (!retry) await recordLeaderSession(tabId, receipt.local.path!);', 'await recordLeaderSession(tabId, receipt.local.path!);'],
    "p31-save-warning-clear": [saveFile, 'vaultSaveRetries.delete(tabId); vaultCopyAttention.delete(tabId);', 'vaultSaveRetries.delete(tabId);'],
    "p31-save-warning-plan": [saveFile, '} else if (receipt.vault.status === "saved" || !request.vaultSetting) {', '} else {'],
    "p31-save-warning-setter": [saveFile, 'vaultCopyAttention.add(tabId);', 'void tabId;'],
    "p31-save-retry-setter": [saveFile, 'if (receipt.vault.path) vaultSaveRetries.set(tabId, { revision, path: receipt.vault.path });', 'void revision;'],
    "p31-fixed-save-replaced-leader": [saveFile, 'leaders.get(request.tabId) !== request.leader || leaderInstances.get(request.tabId) !== request.instance', 'false'],
    "guard-approval-saved-once": [saveFile, 'broadcast({ type: "saved", tabId, revision: saved.revision, savedRevision: saved.savedRevision, receipt });', 'broadcast({ type: "saved", tabId, revision: saved.revision, savedRevision: saved.savedRevision, receipt }); broadcast({ type: "saved", tabId, revision: saved.revision, savedRevision: saved.savedRevision, receipt });'],
    "guard-packc-r7-save-queue-per-tab": [saveFile, 'void serializeChatOperation(tabId, async () => {', 'void serializeChatOperation("all", async () => {'],
    "guard-topbar-close-warn-save-start-broadcast": [saveFile, 'savingTabs.set(tabId, 1); broadcast(stateMessage());', 'savingTabs.set(tabId, 1);'],
    "guard-topbar-close-warn-save-end-broadcast": [saveFile, 'savingTabs.delete(tabId); broadcast(stateMessage());', 'savingTabs.delete(tabId);'],
    "guard-pack2-r1-saved-after-history-entry": [saveFile, 'if (!retry) await recordLeaderSession(tabId, receipt.local.path!);', 'if (!retry) void recordLeaderSession(tabId, receipt.local.path!);'],
    "guard-pack2-r2-save-clear-during-history-write": [saveFile, '      assertCurrent(request);\n      const saved = chatStore.markSaved(tabId, revision);', '      const saved = chatStore.markSaved(tabId, revision);'],
  };
  if (row[0] === "audit-p5-create-publish") return [row[0], row[1],
    'const plan = admitNewPlan(raw);\n  if (rulesSnapshot !== undefined)', 'const plan = raw;\n  if (rulesSnapshot !== undefined)'];
  if (row[0] === "p29-first-run-save-order") return [row[0], row[1],
    'try { syncWorkspace(draft, () => { published = true; }); }', 'try { options.afterSave?.(); syncWorkspace(draft, () => { published = true; }); }'];
  if (repoints[row[0]]) return [row[0], ...repoints[row[0]]];
  if (["p31-save-clear-pruning", "p31-clear-warning"].includes(row[0])) return [row[0], row[1], row[2].replace('const snapshot = chatStore.clear(tabId);', 'const snapshot = chatStore.clear(tabId);\n  saveReceipts.delete(tabId);'), row[3].replace('const snapshot = chatStore.clear(tabId);', 'const snapshot = chatStore.clear(tabId);\n  saveReceipts.delete(tabId);')];
  if (["p31-save-undo-pruning", "p31-undo-warning"].includes(row[0])) return [row[0], row[1], row[2].replace('const restored = chatStore.restore(tabId, undo.snapshot);', 'const restored = chatStore.restore(tabId, undo.snapshot);\n  saveReceipts.delete(tabId);'), row[3].replace('const restored = chatStore.restore(tabId, undo.snapshot);', 'const restored = chatStore.restore(tabId, undo.snapshot);\n  saveReceipts.delete(tabId);')];
  if (row[0] === "guard-pack12-steer-appended-twice") return [row[0], row[1], row[2].replace('requestId, files)', 'requestId, files, names)'), row[3].replaceAll('requestId, files)', 'requestId, files, names)')];
  if (["guard-pack11-attachments-listed", "guard-pack11-r1-data-lines-json"].includes(row[0])) return [row[0], "server/main/leader-context.ts", row[2].replace('{ attached }', '{ attached, ...attachmentNames(message, message.images ?? [], message.files ?? []) }'), row[3]];
  if (["p29-folder-validation", "audit-p3-admit-first-run"].includes(row[0])) return [row[0], row[1], 'const folder = validateFirstRunFolder(message.folder);', row[3]];
  if (row[0] === "guard-packc-r4-success-saves-permission-mode") return [row[0], row[1], 'this.state.permissionModes[tabId] = permissionMode;\n        return permissionMode;', 'void permissionMode;\n        return permissionMode;'];
  if (row[0] === "fc-preferred-choice") return [row[0], row[1],
    ': [seat.preferred.model, ...defaults];', ': [...defaults];'];
  if (row[0] === "fc-model-default-order") return [row[0], row[1],
    '[...new Set([...ordered, ...sameTier])]', '[...new Set([...ordered, ...sameTier])].reverse()'];
  if (row[0] === "ccpa-fix6-task-output") return [row[0], row[1], row[2].replace('if (JSON.stringify(full).length < 38_000) return full;', 'if (JSON.stringify(initialView).length < 38_000) return initialView;'), row[3].replaceAll('JSON.stringify(full)', 'JSON.stringify(initialView)').replace('return full;', 'return initialView;')];
  if (row[0] === "fct-evidence-gate") return [row[0], row[1], row[2].replaceAll('next.triage[findingId]?.outcome !== "FIX"', '(next.triage[findingId]?.outcome !== "FIX" && !ownerSelectedFix(next, findingId))'), row[3]];
  // Round 12: the Finish refusal for a never-approved plan now takes its sentence from LEADER_DISCARD_GUIDANCE.
  if (row[0] === "p26r4-finish-runtime") {
    const old = 'Only the owner can end it: tell them to press \\"Discard this plan\\" on the plan card. You cannot discard it.");', now = '" + LEADER_DISCARD_GUIDANCE + " You cannot discard it.");';
    return [row[0], row[1], row[2].replace(old, now), row[3].replace(old, now)];
  }
  if (row[0] === "fcs-prompt-core") return [row[0], row[1],
    'return [core, guidance, workRulesPrompt(rulesSnapshot, slot as FixedSlot, taskRunning, liveRules), memoryText, extras, brief].filter(Boolean).join("\\n\\n");',
    'return [workRulesPrompt(rulesSnapshot, slot as FixedSlot, taskRunning, liveRules), memoryText, extras, brief].filter(Boolean).join("\\n\\n");'];
  if (row[0] !== "ccpa3-approval-bind") return row;
  return [row[0], row[1],
    'task.planDigest = digest({ plan: task.plan, seats: task.seats, ...rulesDigestFields(task.rulesSnapshot) });',
    'task.planDigest = digest({ plan: { ...task.plan, shipping: [], shippingDestination: undefined }, seats: task.seats, ...rulesDigestFields(task.rulesSnapshot) });'];
}
