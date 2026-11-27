export const packA3Mutations = [
  ["ccpa3-card", "public/fixed-crew/task-view.js",
    'el.append(shippingControls(f, editable ? shipping : null));', 'el.append(document.createTextNode(""));'],
  ["ccpa3-click-selection", "public/fixed-crew/task-events.js",
    'shipping: shipping.selected, offerDigest: shipping.offer.digest', 'shipping: shipping.offer.defaults, offerDigest: shipping.offer.digest'],
  ["ccpa3-offer-stale", "server/fixed-crew/task-shipping.ts",
    'offer.tabId !== task.tabId || offer.digest !== offerDigest', 'offer.tabId !== task.tabId'],
  ["ccpa3-target-drift", "server/fixed-crew/task-shipping.ts",
    'if (changed) throw new Error(', 'if (false) throw new Error('],
  ["ccpa3-consent", "server/main/fixed-task-actions.ts",
    'if (outsideScope) {', 'if (false) {'],
  ["ccpa3-offer-setter", "server/main/fixed-task-tools.ts",
    'context.shippingOffer = offer;', 'context.shippingOffer = undefined;'],
  ["ccpa3-no-git", "server/fixed-crew/task-shipping.ts",
    'let commit = false, push = false;', 'let commit = true, push = false;'],
  ["ccpa3-no-remote", "server/fixed-crew/task-shipping.ts",
    'let remote = "", target = "";', 'let remote = "", target = ""; push = true;'],
  ["ccpa3-virgin-only", "server/fixed-crew/task-shipping.ts",
    'if (!virgin) throw new Error(', 'if (false) throw new Error('],
  ["ccpa3-approval-bind", "server/fixed-crew/task-shipping.ts",
    'task.planDigest = digest({ plan: task.plan, seats: task.seats });',
    'task.planDigest = digest({ plan: { ...task.plan, shipping: [], shippingDestination: undefined }, seats: task.seats });'],
  ["ccpa3-scratch-setter","server/main/fixed-task-tools.ts","context.scratch = await allocateTaskScratch(dataRoot, offerFolder, actor.tabId, execution.id, execution.taskId, fixedGitOperations);","context.scratch = undefined;"],
  ["ccpa3-worker-path","server/main/fixed-task-launch.ts","if (scratch) brief += `\\n\\n${scratchInstructions(scratch, !!FIXED_CREW.find((seat) => seat.slot === execution.role)?.canWrite || [\"check\", \"visualCheck\"].includes(execution.kind))}`;","if (false && scratch) brief += `\\n\\n${scratchInstructions(scratch, !!FIXED_CREW.find((seat) => seat.slot === execution.role)?.canWrite || [\"check\", \"visualCheck\"].includes(execution.kind))}`;"],
  ["ccpa3-temp-env","server/runner/command.ts","...(run.scratchTemp ? { TEMP: run.scratchTemp, TMP: run.scratchTemp, TMPDIR: run.scratchTemp } : {}),",""],
  ["ccpa3-exclude","server/fixed-crew/task-scratch-git.ts","const checked = await run(\"--no-literal-pathspecs\", \"check-ignore\", \"-q\", \"--\", probe);","const checked = { code: 0 };"],
  ["ccpa3-worktree","server/fixed-crew/task-scratch-git.ts","if (lstatSync(dotGit).isFile()) {","if (false) {"],
  ["ccpa3-readonly-sandbox","server/runner/command.ts","run.canWrite || run.executionCapability === \"run-commands\" ?","run.canWrite || run.executionCapability === \"run-commands\" || run.scratchTemp ?"],
  ["ccpa3-evidence-boundary","server/fixed-crew/task-reports.ts","validateScratchEvidence(scratchDataRoot, execution.tabId, execution.id, report.evidence);","void scratchDataRoot;"],
  ["ccpa3-cleanup-call","server/fixed-crew/task-archive.ts","try { retryScratchCleanup(root, tx.tabId); }","try { void tx.tabId; }"],
  ["ccpa3-abandon-cleanup", "server/main/task-execution-recovery.ts", "safelyQueueRunScratchCleanup(dataRoot, actor.tabId, runId, execution.processEnded === true, \"reconciled run\", broadcast);", "void runId;"],
  ["ccpa3-tree-end","server/fixed-crew/task-scratch-cleanup.ts","if (!confirmedEnd(root, row)) {","if (false) {"],
  ["ccpa3-owned-only","server/fixed-crew/task-scratch-cleanup.ts","if (info.isSymbolicLink() || !info.isDirectory() || digest(identity(row.root)) !== digest(runEntry.identity))","if (false)"],
  ["ccpa3-cleanup-retry","server/fixed-crew/task-scratch-cleanup.ts","if (row.cleanup?.pending) {","if (false) {"],
  ["ccpa3-cleanup-error","server/fixed-crew/task-scratch-cleanup.ts","intent.pending = receipt.remaining.length > 0 || receipt.errors.length > 0;","intent.pending = false;"],
  ["ccpa3-cleanup-link", "server/fixed-crew/task-scratch-cleanup.ts", "if (info.isSymbolicLink() || redirected(file)) {", "if (false) {"],
  ["ccpa3-git-soft", "server/fixed-crew/task-scratch-git.ts", "console.error(`Scratch Git ignore unavailable: ${(error as Error).message}`);\n    return \"not ignored\";", "throw error;"],
  ["ccpa3-drift-push-recheck", "server/main/fixed-task-actions.ts", "      if (approvedDestination) {\n        const now = await shippingOffer(actor.tabId, folder, fixedGitOperations);\n        assertShippingDestination(approvedDestination, now);\n        if (now.destination!.remote !== remote || `refs/heads/${now.destination!.destinationBranch}` !== target) throw new Error(\"The push destination changed during discovery. The owner must approve a new plan revision.\");\n      }", ""],
  ["ccpa3-unbound-consent", "server/main/fixed-task-actions.ts", " || action.kind === \"push\" && !task.plan.shippingDestination?.remote", ""],
  ["ccpa3-consent-unapproved", "server/main/fixed-task-actions.ts", "!ownerApproved(task) || ", ""],
  ["ccpa3-planner-destination", "server/fixed-crew/plan-schema.ts", "const plan = validatePlan(input);", "const plan = validatePlan(raw);"],
  ["ccpa3-recovery-guard", "server/fixed-crew/task-scratch-cleanup.ts", "  try { queueRunScratchCleanup(root, tabId, runId, confirmed, reason); }\n  catch (error) {\n    const message = `Scratch cleanup queue failed: ${(error as Error).message}`;\n    console.error(message);\n    report({ type: \"error\", message });\n  }", "  queueRunScratchCleanup(root, tabId, runId, confirmed, reason);"],
  ["ccpa3-offer-soft", "server/fixed-crew/task-shipping.ts", "    const facts = { tabId, project: digest(folder), repository: null, branch: null, commit: false, push: false,\n      destination: null, defaults: [] };\n    return { ...facts, digest: digest(facts), unavailable: `Shipping choices unavailable: ${(error as Error).message}. Keep local is still possible.` };", "    throw error;"],
  ["ccpa3-evidence-file", "server/fixed-crew/task-scratch.ts", "    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Evidence file ${name} is not a regular file.`);\n    try { assertOwnedPath(resolveOwnedRoot(row.root), file); }\n    catch (error) { throw new Error(`Evidence file ${name} is outside the run directory or contains a link.`, { cause: error }); }", ""],
  ["ccpa3-cleanup-parent", "server/fixed-crew/task-scratch-cleanup.ts", "        if (!entry) continue;\n        if (info.isSymbolicLink() || redirected(file) || !info.isDirectory() || digest(identity(file)) !== digest(entry.identity)) throw new Error(\"Scratch parent was replaced or linked.\");\n        if (!readdirSync(file).length) { if (redirected(file)) throw new Error(`${file}: left: link`); rmdirSync(file); receipt.removedDirectories++; }", "        if (redirected(file)) throw new Error(`${file}: left: link`); rmdirSync(file); receipt.removedDirectories++;"],
  ["ccpa3-cleanup-project", "server/fixed-crew/task-scratch-cleanup.ts", "if (digest(identity(row.project)) !== digest(row.projectIdentity)) throw new Error(\"Scratch project was replaced; all files retained.\");", ""],
  ["ccpa3-project-gone", "server/fixed-crew/task-scratch-cleanup.ts", "      intent.pending = false;\n      receipt.errors.push(\"project folder no longer exists; nothing to remove\");", "      intent.pending = true;\n      receipt.errors.push(\"project folder no longer exists; nothing to remove\");"],

];

// Keep older mutation meanings aligned with the changed call signatures and optional server record.
export function packA3Repoint(row) {
  const [name, file, from, to] = row;
  if (name === "p26r4-finish-runtime") return [name, file,
    "        const reasons = await waitForFixedArchiveRuntime(tabId);\n        if (reasons.length) throw new Error(reasons.map(reason => `Finish was refused: ${reason.message}${reason.transient ? \" Try again in a few seconds.\" : \"\"}`).join(\" \"));\n        if (!isCurrentFixedLeader(actor)) throw new Error(\"The leader changed while Finish was waiting.\");\n        assertWorkspaceRecoveryReady(\"task-completion\");\n        assertTaskRecoveryReady();\n        const task = fixedTasks.get(tabId);\n        const tab = tabLocation(tabId)?.tab;\n        if (!task || !tab || !isFixedTab(tab)) throw new Error(\"A current fixed task is required.\");\n        fixedCrewOf(tab);\n        const journal = executionJournal(dataRoot, tabId);\n        // Only the owner can end a plan that was never approved; this is the one state where the plan card has a Discard control.\n        if (discardRefusal(task) === null) throw new Error(\"This plan was never approved, so it cannot be finished. Only the owner can end it: tell them to press \\\"Discard this plan\\\" on the plan card. You cannot discard it.\");\n        if (!fixedArchiveRuntimeBlocked(tabId)) assertTaskComplete(task, fixedTasks.hooks(task));\n        for (const run of completionExecutions(dataRoot, tabId, task, journal)) if (isRunning(run.id)) throw new Error(`Finish was refused: a worker run is still running (${run.role} ${run.kind}). Wait for the worker to end, then try Finish again.`);",
    "        const reasons = await waitForFixedArchiveRuntime(tabId);\n        void reasons;\n        if (!isCurrentFixedLeader(actor)) throw new Error(\"The leader changed while Finish was waiting.\");\n        assertWorkspaceRecoveryReady(\"task-completion\");\n        assertTaskRecoveryReady();\n        const task = fixedTasks.get(tabId);\n        const tab = tabLocation(tabId)?.tab;\n        if (!task || !tab || !isFixedTab(tab)) throw new Error(\"A current fixed task is required.\");\n        fixedCrewOf(tab);\n        const journal = executionJournal(dataRoot, tabId);\n        // Only the owner can end a plan that was never approved; this is the one state where the plan card has a Discard control.\n        if (discardRefusal(task) === null) throw new Error(\"This plan was never approved, so it cannot be finished. Only the owner can end it: tell them to press \\\"Discard this plan\\\" on the plan card. You cannot discard it.\");\n        if (!fixedArchiveRuntimeBlocked(tabId)) assertTaskComplete(task, fixedTasks.hooks(task));\n        completionExecutions(dataRoot, tabId, task, journal);"];
  if (name === "guard-packc-r7-launch-ask-gate") return [name, file,
    '  if (!outsideShippingScope && (effectiveMode(actor.tabId) === "ask" || liveMode() === "default"\n    || ["check", "visualCheck"].includes(kind) && effectiveMode(actor.tabId) === "accept")) {', to];
  if (name === "ccpa-schema-admission") return [name, file,
    '  contract.check(input, "plan");', '  validatePlan(input);'];
  if (["ccpa-crew-personal-roster", "ccpa-crew-missing-assignments"].includes(name)) {
    const update = (text) => text.replace('side effects.`;', 'side effects. ${SHIPPING_GUIDANCE}`;').replace("For visible rough work with leader-inspection ON: verify visualCheck, then inspect, then ask for owner rough approval.", "For visible rough work with leader-inspection ON: verify visualCheck, then inspect, then ask for owner rough approval. Each fixed worker is assigned its own .command-center-scratch/<tabId>/<runId>/ inside the project. Tell visual-check workers to use their assigned evidence/ for screenshots, browser/ for browser profiles and temp/ for scratch copies, and report the assigned project-relative evidence prefix. Never invent a screenshot directory in app data or user Temp.");
    return [name, file, update(from), update(to)];
  }
  if (name === "fcx-role-prompt-call") return [name, file,
    'let workerPrompt = fixedWorkerPrompt(tabId, run.runId, prompt, launchContext?.shippingOffer, launchContext?.scratch);',
    'let workerPrompt = fixedWorkerPrompt(tabId, run.runId, "", launchContext?.shippingOffer, launchContext?.scratch);'];
  if (name === "fcx-report-acceptance-call") return [name, file, from.replace("readWorkerReport(execution, record)", "readWorkerReport(execution, record, dataRoot)"), to];
  return row;
}

export const packA3Round2Mutations = [
  [
    "ccpa3-queue-visible",
    "server/fixed-crew/task-scratch-cleanup.ts",
    "    report({ type: \"error\", message });",
    ""
  ],
  [
    "ccpa3-drift-remote-target",
    "server/main/fixed-task-actions.ts",
    "now.destination!.remote !== remote || `refs/heads/${now.destination!.destinationBranch}` !== target",
    "false"
  ],
  [
    "ccpa3-unbound-tools-term",
    "server/main/fixed-task-tools.ts",
    " || kind === \"push\" && !task.plan.shippingDestination?.remote",
    ""
  ],
  [
    "ccpa3-consent-tools-unapproved",
    "server/main/fixed-task-tools.ts",
    "!ownerApproved(task) || ",
    ""
  ]
];

export const packA3FinalFixMutations = [
  [
    "ccpa3-launch-started",
    "server/main/fixed-task-tools.ts",
    "if (!started) { rejectFixedLaunch(actor.tabId, execution.id); throw error; }",
    "{ rejectFixedLaunch(actor.tabId, execution.id); throw error; }"
  ],
  [
    "ccpa3-alloc-fail-parents",
    "server/fixed-crew/task-scratch-cleanup.ts",
    "    if (runEntry) {",
    "    if (!runEntry) throw new Error(\"Scratch run ownership is missing.\");\n    if (runEntry) {"
  ],
  [
    "ccpa3-consent-stale",
    "server/main/fixed-task-actions.ts",
    "    if (fixedTasks !== store || dataRoot !== root || tabLocation(actor.tabId)?.tab !== tab || tab.folder !== folder\n      || store.get(actor.tabId)?.recordRevision !== task.recordRevision || effectiveMode(actor.tabId) !== savedMode\n      || leader.getPermissionMode() !== liveMode || JSON.stringify(fixedCrewOf(tab)) !== assignments) throw new Error(\"The task or permission changed while approving shipping.\");\n",
    ""
  ],
  [
    "ccpa3-commit-recheck",
    "server/main/fixed-task-actions.ts",
    "    if (action.kind === \"commit\") {\n      const now = await shippingOffer(actor.tabId, folder, fixedGitOperations);\n      if (now.destination?.repository !== consentOffer!.destination?.repository || now.branch !== consentOffer!.branch) throw new Error(\"The repository or commit branch changed. Ask the owner to approve again.\");\n    }\n",
    ""
  ]
];

export const packA3QaMutations = [
  ["ccpa3-guidance-truth", "server/fixed-crew/task-shipping.ts",
    "Empty plan.shipping before first approval does not determine the card selection.",
    "Empty plan.shipping means: Keep the work local. No commit or push."],
  ["ccpa3-finish-named", "server/main/fixed-task-tools.ts",
    'if (reasons.length) throw new Error(reasons.map(reason => `Finish was refused: ${reason.message}${reason.transient ? " Try again in a few seconds." : ""}`).join(" "));',
    'if (reasons.length) throw new Error("Runtime runner, Git, cleanup, saving or owner approval is still pending.");'],
  ["ccpa3-finish-worker-now", "server/main/fixed-task-launch.ts",
    'cause: "running", id: context.run.runId, role: context.slot, transient: false',
    'cause: "running", id: context.run.runId, role: context.slot, transient: true'],
  ["ccpa3-finish-wait", "server/main/fixed-task-launch.ts",
    "if (!reasons.length || reasons.some(reason =>",
    "if (true || !reasons.length || reasons.some(reason =>"],
];
