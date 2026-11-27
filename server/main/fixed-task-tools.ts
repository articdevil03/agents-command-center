import { workRuleTools } from "./work-rule-tools.ts";
import { memoryTools } from "./memory-tools.ts";
import { saveHandoverTools } from "./save-handover.ts";
import { bindScratchTask } from "../fixed-crew/task-scratch.ts";
import { retryScratchCleanup, scratchCleanupOutput } from "../fixed-crew/task-scratch-cleanup.ts";
import { taskShippingOffer } from "../fixed-crew/task-shipping.ts";
import { allocateTaskScratch } from "../fixed-crew/task-scratch.ts";
import { assertTaskComplete } from "../fixed-crew/task-completion.ts";
import { discardRefusal, LEADER_DISCARD_GUIDANCE } from "../fixed-crew/task-discard.ts";
import { taskToolOutput } from "./task-tool-output.ts";
import { gateOn } from "../workflow-gates/policy.ts";
import { createGateStore } from "../workflow-gates/store.ts";
import { fixedRunBindings } from "./state.ts";
import { settlePlannerReport } from "../fixed-crew/task-presentation.ts";
import { taskPolicyTools } from "./task-policy-tools.ts";
import { currentTask, reconcileTaskExecution, taskOnlyRuntimeBlocked, type Expected } from "./task-execution-recovery.ts";
export { reconcileTaskExecution };
import { acpClis, settingsService } from "./state.ts";
import { acpKindOf } from "../config-acp.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { LeaderToolSpec, ToolContent } from "../leader-tools.ts";
import { fixedCrewOf, isFixedTab } from "../fixed-crew/runtime.ts";
import { FIXED_CREW, type Assignment, type FixedSlot } from "../fixed-crew/roster.ts";
import { executionJournal, saveJournal, readJournalSnapshot } from "../fixed-crew/task-execution.ts";
import { readWorkerReport } from "../fixed-crew/task-reports.ts";
import { assertReportContext } from "../fixed-crew/report-schema.ts";
import { digest, fingerprint } from "../fixed-crew/task-revision.ts";
import { ownerApproved, type TaskAction } from "../fixed-crew/task-gates.ts";
import { type Task } from "../fixed-crew/task-types.ts";
import { isRunning } from "../runner.ts";
import { askApproval } from "./approvals.ts";
import { broadcast, stateMessage } from "./broadcast.ts";
import { launchWorker } from "./launch.ts";
import { announceFolderBusy } from "./launch-gates.ts";
import { executeFixedGit, fixedGitOperations } from "./fixed-task-actions.ts";
import { applyTaskEvent, fixedExecution, fixedArchiveRuntimeBlocked, waitForFixedArchiveRuntime, isCurrentFixedLeader, requireFixedAssignment, selectFixedExecution, assertHeavySlotFree, reserveFixedExecution, rejectFixedLaunch, validateFixedLaunch, type FixedLeaderActor } from "./fixed-task-launch.ts";
import { listTaskArchives, readTaskArchive, readExecutionArchive, readArchiveBytes } from "../fixed-crew/task-archive-files.ts";
import { basename, join } from "node:path";
import { completionExecutions } from "../fixed-crew/task-journal-archive.ts";
import { effectiveMode, tabLocation } from "./tabs.ts";
import { assertLeaderBriefIsCurrent } from "./memory-context.ts";
import { dataRoot, fixedTasks, leaders, runRecords } from "./state.ts";
import { assertTaskRecoveryReady, assertWorkspaceRecoveryReady } from "../fixed-crew/recovery.ts";

export async function launchFixedAction(actor: FixedLeaderActor, expected: Expected, action: TaskAction | "planning" | "triage", brief: string, slot?: FixedSlot, reservedExecutionId?: string) {
  // A Leader's brief is only as current as the notes it last saw; git steps carry no brief. Checked again after the approval wait below.
  const briefless = typeof action === "object" && ["checkpoint", "commit", "push", "publish"].includes(action.kind);
  if (!briefless) assertLeaderBriefIsCurrent(actor.tabId, actor.instance);
  const task = currentTask(actor, expected);
  if (typeof brief !== "string" || !brief.trim() || brief.length > 200_000) throw new Error("A bounded task brief is required.");
  if (slot !== undefined && !FIXED_CREW.some((seat) => seat.slot === slot)) throw new Error("Unknown crew position.");
  const before = JSON.stringify(fixedCrewOf(tabLocation(actor.tabId)!.tab));
  const leader = leaders.get(actor.tabId)!;
  const liveMode = () => {
    if (!isCurrentFixedLeader(actor) || leaders.get(actor.tabId) !== leader) throw new Error("The leader instance is no longer current.");
    return leader.getPermissionMode();
  };
  const planNow = () => effectiveMode(actor.tabId) === "plan" || liveMode() === "plan";
  if (planNow()) throw new Error("Switch out of Plan mode before starting fixed work.");
  const { selection } = selectFixedExecution(actor, action, slot, reservedExecutionId);
  const approvedSelection = JSON.stringify(selection);
  const kind = typeof action === "object" ? action.kind : action;
  const git = ["checkpoint", "commit", "push"].includes(kind);
  const outsideShippingScope = ["commit", "push"].includes(kind) && task && (!ownerApproved(task) || !task.plan.shipping.includes(kind as "commit" | "push") || kind === "push" && !task.plan.shippingDestination?.remote);
  const position = FIXED_CREW.find((seat) => seat.slot === selection.selectedSlot)!;
  if (["check", "visualCheck"].includes(kind) && selection.assignment.cli.startsWith("acp:")) throw new Error(
    `The ${position.role} position in ${tabLocation(actor.tabId)!.tab.name} cannot run checks with this CLI. Choose a Claude, OpenCode or Codex position for checks.`);
  const folderName = basename(tabLocation(actor.tabId)!.tab.folder.replace(/\\/g, "/"));
  const commandAccess = ["check", "visualCheck"].includes(kind)
    ? `\nThis position will run commands and may write files in ${folderName}.` : "";
  const summary = `Action: ${kind}\nPosition: ${position.role}\nExecution: ${git ? "server Git" : `${selection.assignment.cli} / ${selection.assignment.model} / ${selection.assignment.effort}`}\nFolder: ${folderName}${commandAccess}\n\nLeader brief:\n${brief}`;
  if (!outsideShippingScope && (effectiveMode(actor.tabId) === "ask" || liveMode() === "default"
    || ["check", "visualCheck"].includes(kind) && effectiveMode(actor.tabId) === "accept")) {
    const allow = await askApproval(actor.tabId, { kind: "leader", instance: actor.instance }, "fixed-action", { command: summary });
    if (!allow) throw new Error("The owner denied this action.");
  }
  const keyConnection = acpClis.find((cli) => acpKindOf(cli) === selection.assignment.cli);
  if (keyConnection) await settingsService.cliKeys.prepareConnection(keyConnection);
  if (action === "planning") assertHeavySlotFree();
  const offerFolder = tabLocation(actor.tabId)!.tab.folder;
  currentTask(actor, expected);
  if (planNow() || JSON.stringify(fixedCrewOf(tabLocation(actor.tabId)!.tab)) !== before) throw new Error(planNow()
    ? "The assignment or permission changed while approving. Plan only is on, so nothing was started. Switch the tab out of Plan only, then ask again."
    : "The assignment or permission changed while approving.");
  if (JSON.stringify(selectFixedExecution(actor, action, slot, reservedExecutionId).selection) !== approvedSelection) throw new Error("The selected position changed while approving.");
  if (!briefless) assertLeaderBriefIsCurrent(actor.tabId, actor.instance);
  if (typeof action === "object" && ["checkpoint", "commit", "push", "publish"].includes(action.kind)) {
    if (!task) throw new Error("A task plan is required.");
    const result = await executeFixedGit(actor, task, action, undefined, reservedExecutionId);
    broadcast(stateMessage()); return result;
  }
  const { execution, context } = reserveFixedExecution(actor, action, slot, reservedExecutionId, approvedSelection);
  let started = false;
  let launchedRunId: string;
  try {
    validateFixedLaunch(execution, offerFolder);
    const offer = action === "planning" ? await taskShippingOffer(actor.tabId, offerFolder, fixedGitOperations) : undefined;
    context.shippingOffer = offer;
    if (tabLocation(actor.tabId)?.tab.folder !== offerFolder) throw new Error("The project changed during shipping discovery.");
    context.scratch = await allocateTaskScratch(dataRoot, offerFolder, actor.tabId, execution.id, execution.taskId, fixedGitOperations);
    if (tabLocation(actor.tabId)?.tab.folder !== offerFolder) throw new Error("The project changed during scratch allocation.");
    // The owner may have changed the notes during shipping discovery or scratch allocation: the brief is checked once more at the last moment. launchWorker is
    // synchronous and builds the worker prompt inside this same turn, so nothing can change the notes between this check and the prompt it assembles.
    if (!briefless) assertLeaderBriefIsCurrent(actor.tabId, actor.instance);
    const result = launchWorker(actor.tabId, execution.role, brief, "leader", announceFolderBusy(actor.tabId), undefined, context);
    if (!result.ok) throw new Error(result.error);
    started = true;
    launchedRunId = result.runId;
    broadcast(stateMessage());
    return { runId: result.runId, selectedSlot: execution.selectedSlot, assignment: execution.assignment, reason: execution.selectionReason };
  } catch (error) {
    if (!started) { rejectFixedLaunch(actor.tabId, execution.id); throw error; }
    console.error("Fixed worker started, but its state broadcast failed:", error);
    return { runId: launchedRunId!, selectedSlot: execution.selectedSlot, assignment: execution.assignment, reason: execution.selectionReason };
  }
}
function boundReport(actor: FixedLeaderActor, runId: string, task?: Task) {
  const execution = fixedExecution(actor.tabId, runId);
  if (execution.consumed) throw new Error("This report was already accepted.");
  const record = runRecords.get(runId);
  if (!record || record.tabId !== actor.tabId || record.seatKey !== `${actor.tabId}.${execution.role}`) throw new Error("Missing server-bound run record.");
  try {
    const report = readWorkerReport(execution, record, dataRoot);
    return { execution, report };
  }
  catch (error) {
    const run = task?.executions.find((entry) => entry.id === runId);
    // Reconciliation accepts ended, unconsumed non-Git workers of the current task, including success before verification.
    if (run && execution.taskId === task!.id && execution.planVersion === task!.planVersion
      && execution.status === "done" && execution.processEnded && record.status === "done"
      && record.logPath && record.logPath === execution.logPath && !run.verified
      && (run.status === "running" || run.status === "success" && run.processEnd === "confirmed")
      && !["checkpoint", "commit", "push", "publish"].includes(execution.kind)) {
      throw new Error(`${(error as Error).message} The run's report was refused, not the run. If a corrected report is not possible, use reconcile_task_execution with a reason (it marks the run failed) and run the step again; no user action is needed.`);
    }
    throw error;
  }
}
function consume(actor: FixedLeaderActor, runId: string): void {
  const next = executionJournal(dataRoot, actor.tabId);
  next.executions.find((e) => e.id === runId)!.consumed = true;
  saveJournal(dataRoot, actor.tabId, next);
  broadcast(stateMessage());
}
// The Leader's decision on a Planner report ends the old plan card's hold: accepted or refused, the run stops counting as pending.
export function acceptPlannerReport(actor: FixedLeaderActor, expected: Expected, runId: string) {
  currentTask(actor, expected); // a stale identity is not a decision on the report
  try { return acceptPlannerReportInner(actor, expected, runId); }
  finally { settlePlannerReport(runId); }
}
function acceptPlannerReportInner(actor: FixedLeaderActor, expected: Expected, runId: string) {
  const task = currentTask(actor, expected);
  const retained = executionJournal(dataRoot, actor.tabId);
  const accepted = retained.executions.find((entry) => entry.id === runId);
  if (task?.coordinatorSessions.includes(runId) && accepted?.tabId === actor.tabId
    && accepted.role === "planner" && ["planning", "triage"].includes(accepted.kind)
    && (accepted.taskId === null && accepted.planVersion === 0 && accepted.kind === "planning"
      || accepted.taskId === task.id && accepted.planVersion >= 1 && accepted.planVersion <= task.planVersion)) {
    if (accepted.status !== "done" || !accepted.processEnded || taskOnlyRuntimeBlocked(actor.tabId, runId, dataRoot, false)
      || retained.activeExecutionId !== null || runRecords.get(runId)?.status === "working"
      || JSON.stringify(readJournalSnapshot(dataRoot, actor.tabId)) !== JSON.stringify(retained)
      || JSON.stringify(JSON.parse(readArchiveBytes(join(dataRoot, "tasks", `${actor.tabId}.json`)).toString("utf8"))) !== JSON.stringify(task)) {
      throw new Error("Accepted Planner report still has contradictory journal or live reservation facts.");
    }
    bindScratchTask(dataRoot, actor.tabId, runId, task.id);
    if (!accepted.consumed) consume(actor, runId);
    return task;
  }
  const { execution, report } = boundReport(actor, runId);
  if (execution.role !== "planner" || !["planning", "triage"].includes(execution.kind)) throw new Error("Only the identified Planner run may supply planning or triage.");
  if (execution.taskId !== (task?.id ?? null) || execution.planVersion !== (task?.planVersion ?? 0)) throw new Error("The Planner report is stale.");
  const binding = fixedRunBindings.get(runId);
  const policy = createGateStore(dataRoot).read(actor.tabId);
  if (!policy.available) throw new Error(policy.reason);
  if (!binding || binding.root !== dataRoot || binding.tabId !== actor.tabId || binding.instance !== actor.instance) throw new Error("The Planner run belongs to another Leader instance or tab.");
  // A task saved before policy snapshots existed has no revision to compare: it uses the same gate digest rule as a task-less run.
  if (task?.policySnapshot ? binding.policyRevision !== task.policySnapshot.revision : binding.policyGates !== digest(policy.policy.gates)) throw new Error("The Planner run has a stale policy revision. Request a new plan.");
  const planner = fixedTasks.actor("planner", execution.id);
  if (execution.kind === "triage") {
    if (!task || report.plan !== null || report.findings.length) throw new Error("Expected a Planner triage report. plan must be null and findings must be []; use decisions[].findingId for saved findings.");
    applyTaskEvent(actor.tabId, task, { type: "triage", decisions: report.decisions }, planner);
  } else {
    if (!report.plan || report.decisions.length) throw new Error("Expected a Planner plan report.");
    const seats = Object.fromEntries(FIXED_CREW.flatMap(({ slot }) => {
      const assignment = fixedCrewOf(tabLocation(actor.tabId)!.tab).preferences[slot].assignment;
      return assignment ? [[slot, assignment]] : [];
    })) as Partial<Record<FixedSlot, Assignment>>;
    // Historical executions still need their role snapshot after unassignment.
    // Live assignment checks continue to govern every future launch. A fallback run has no seat here: its assignment stays on the execution.
    for (const run of task?.executions ?? []) if (!seats[run.role] && task!.seats[run.role]) seats[run.role] = task!.seats[run.role];
    if (!task) fixedTasks.create(actor.tabId, report.plan, seats, planner, undefined, execution.rulesSnapshot);
    else {
      applyTaskEvent(actor.tabId, task, { type: "plan", plan: report.plan, seats, ...(execution.rulesSnapshot ? { rulesSnapshot: execution.rulesSnapshot } : {}) }, planner);
    }
  }
  bindScratchTask(dataRoot, actor.tabId, runId, fixedTasks.get(actor.tabId)!.id);
  consume(actor, runId);
  return fixedTasks.get(actor.tabId);
}
export function verifyFixedEvidence(actor: FixedLeaderActor, expected: Expected, runId: string, checkName: string | null, checkNames?: string[]) {
  let task = currentTask(actor, expected);
  if (!task) throw new Error("No task evidence is available.");
  const { execution, report } = boundReport(actor, runId, task);
  const run = task.executions.find((e) => e.id === runId);
  if (!run || execution.taskId !== task.id || execution.planVersion !== task.planVersion) throw new Error("Evidence belongs to another task version.");
  if (gateOn(task.policySnapshot, "current-evidence") && ["review", "final", "check"].includes(run.kind) && fingerprint(tabLocation(actor.tabId)!.tab.folder, task.plan).digest !== run.revision) throw new Error("Evidence is stale. The covered content changed.");
  if (report.plan !== null) throw new Error("Execution report plan must be null.");
  if (report.decisions.length) throw new Error("Execution report decisions must be []; only Planner triage may supply decisions.");
  if (!report.evidence.length) throw new Error("Execution report evidence must not be empty.");
  if (run.kind === "check" && checkNames === undefined && (checkName === null || !task.plan.checks.includes(checkName))) throw new Error(`Check verification requires checkName or checkNames from plan.checks; received checkName=${JSON.stringify(checkName)}.`);
  if (checkNames !== undefined) {
    if (run.kind !== "check" || checkName !== null || !checkNames.length || new Set(checkNames).size !== checkNames.length
      || checkNames.some((name) => !task!.plan.checks.includes(name))) throw new Error("Unique planned check names are required. checkNames must contain unique plan.checks names, checkName must be null, and the run kind must be check.");
    if (checkNames.some((name) => {
      const label = new RegExp(`(?:^|[^A-Za-z0-9_-])${RegExp.escape(name)}(?:$|[^A-Za-z0-9_-])`);
      return !report.evidence.some((evidence) => label.test(evidence));
    })) throw new Error(`A named check is missing from the bound report evidence. evidence must name every checkNames entry: ${checkNames.join(", ")}.`);
  }
  if (run.status === "running") {
    applyTaskEvent(actor.tabId, task, { type: "result", executionId: runId, taskId: task.id, planVersion: task.planVersion,
      role: run.role, success: true, processEnd: "confirmed", evidence: report.evidence }, fixedTasks.actor(run.role, run.sessionId));
    task = fixedTasks.get(actor.tabId)!;
  }
  assertReportContext(execution, report);
  applyTaskEvent(actor.tabId, task, { type: "verify", executionId: runId, checkName, ...(checkNames !== undefined ? { checkNames } : {}), findings: report.findings,
    resolved: report.resolved, baseFinal: report.baseFinal, unchanged: ["review", "final"].includes(run.kind) ? report.unchanged : [] }, fixedTasks.actor("leader", actor.sessionId));
  consume(actor, runId);
  return fixedTasks.get(actor.tabId);
}
export function fixedLeaderSpecs(tabId: string, instance: object): LeaderToolSpec[] {
  const expectedShape = z.object({ taskId: z.string(), planVersion: z.number().int().positive(), recordRevision: z.number().int().positive() }).nullable();
  const actor: FixedLeaderActor = Object.freeze({ tabId, instance, sessionId: randomUUID() });
  const archiveTabReady = () => {
    assertTaskRecoveryReady();
    const tab = tabLocation(tabId)?.tab;
    if (!tab || !isFixedTab(tab)) throw new Error("A current fixed crew tab is required.");
    fixedCrewOf(tab);
  };
  const tool = (name: string, description: string, shape: LeaderToolSpec["shape"], handler: (args: any) => unknown | Promise<unknown>): LeaderToolSpec => ({
    name, description, shape, handler: async (args): Promise<ToolContent> => {
      if (!isCurrentFixedLeader(actor)) throw new Error("Only the current leader may launch this action.");
      retryScratchCleanup(dataRoot, tabId);
      return { content: [{ type: "text", text: JSON.stringify(await handler(args)) }] };
    },
  });
  return [
    ...taskPolicyTools(actor, expectedShape, tool),
    ...workRuleTools(actor),
    ...memoryTools(actor),
    ...saveHandoverTools(actor),
    tool("finish_fixed_task", "Explicitly archive a finished reviewed task and start this tab empty. Unknown process end, pending approvals and incomplete shipping stay held.",
      { expected: expectedShape.unwrap(), reason: z.string().trim().min(1).max(8192) }, async ({ expected, reason }) => {
        assertWorkspaceRecoveryReady("task-completion");
        assertTaskRecoveryReady();
        const reasons = await waitForFixedArchiveRuntime(tabId);
        if (reasons.length) throw new Error(reasons.map(reason => `Finish was refused: ${reason.message}${reason.transient ? " Try again in a few seconds." : ""}`).join(" "));
        if (!isCurrentFixedLeader(actor)) throw new Error("The leader changed while Finish was waiting.");
        assertWorkspaceRecoveryReady("task-completion");
        assertTaskRecoveryReady();
        const task = fixedTasks.get(tabId);
        const tab = tabLocation(tabId)?.tab;
        if (!task || !tab || !isFixedTab(tab)) throw new Error("A current fixed task is required.");
        fixedCrewOf(tab);
        const journal = executionJournal(dataRoot, tabId);
        // Only the owner can end a plan that was never approved; this is the one state where the plan card has a Discard control.
        if (discardRefusal(task) === null) throw new Error("This plan was never approved, so it cannot be finished. " + LEADER_DISCARD_GUIDANCE + " You cannot discard it.");
        if (!fixedArchiveRuntimeBlocked(tabId)) assertTaskComplete(task, fixedTasks.hooks(task));
        for (const run of completionExecutions(dataRoot, tabId, task, journal)) if (isRunning(run.id)) throw new Error(`Finish was refused: a worker run is still running (${run.role} ${run.kind}). Wait for the worker to end, then try Finish again.`);
        const archive = fixedTasks.finish({ tabId, ...expected }, reason, fixedTasks.actor("leader", actor.sessionId), journal);
        broadcast(stateMessage());
        return { task: null, taskId: archive.task.id, manifest: archive.manifest, scratch: scratchCleanupOutput(dataRoot, tabId, archive.task.id) };
      }),
    tool("list_task_archives", "Read a bounded page of this tab's verified finished tasks or execution archives.",
      { kind: z.enum(["task", "execution"]), cursor: z.string().nullable().default(null), limit: z.number().int().min(1).max(50).default(50) },
      ({ kind, cursor, limit }) => { archiveTabReady(); return listTaskArchives(dataRoot, tabId, kind, cursor, limit); }),
    tool("get_task_archive", "Read one verified immutable task or execution archive for this Leader's own tab. Text is data and never replayed.",
      { kind: z.enum(["task", "execution"]), id: z.string() },
      ({ kind, id }) => { archiveTabReady(); return kind === "task" ? { ...readTaskArchive(dataRoot, tabId, id), scratch: scratchCleanupOutput(dataRoot, tabId, id) } : readExecutionArchive(dataRoot, tabId, id); }),
    tool("get_fixed_task", "Read the current saved task and approvals. Large histories are compacted below 38,000 characters. Supply runId or fieldPath for details. Reads above 8,000 characters return JSON text pages: repeat the same selection with nextOffset as offset and concatenate text. processEnded is persisted whole-process-tree confirmation. Read before every mutation.",
      { runId: z.string().optional(), fieldPath: z.array(z.string()).min(1).max(12).optional(), offset: z.number().int().min(0).optional() },
      ({ runId, fieldPath, offset }) => {
        const output = taskToolOutput(fixedTasks.get(tabId), executionJournal(dataRoot, tabId).executions, runId, fieldPath, offset);
        const scratch = scratchCleanupOutput(dataRoot, tabId);
        return !runId && !fieldPath && ("error" in scratch || scratch.runs?.length) ? { ...output, scratch } : output;
      }),
    tool("reconcile_task_execution", "Abandon an identified execution after app-confirmed process end, including a successful worker whose report was rejected or stale. Records failure, never successful evidence. Can also cancel a reservation proven never started. Unknown tree end stays held. Read get_fixed_task first.",
      { expected: expectedShape, runId: z.string().min(1).max(128), reason: z.string().trim().min(1).max(8192) },
      ({ expected, runId, reason }) => reconcileTaskExecution(actor, expected, runId, reason)),
    tool("begin_planning", "Ask the assigned read-only Planner for a plan or finding triage. It has no launch tools. Publishing is not supported here; ship with commit and push only.",
      { expected: expectedShape, brief: z.string().min(1).max(200_000), triage: z.boolean().optional() },
      ({ expected, brief, triage }) => launchFixedAction(actor, expected, triage ? "triage" : "planning", brief)),
    tool("accept_planner_report", "Accept only the structured report bound to the identified ended Planner run. Never supply a path or invented result.",
      { expected: expectedShape, runId: z.string() }, ({ expected, runId }) => acceptPlannerReport(actor, expected, runId)),
    tool("request_task_action", "Request one action through the approved task gate. The server selects the assigned position and starts a fresh run. Shipping is limited to the approved scope.",
      { expected: expectedShape, kind: z.enum(["assist", "rough", "build", "polish", "check", "visualCheck", "inspect", "review", "checkpoint", "fix", "final", "commit", "push"]),
        route: z.enum(["normal", "minimal", "postFinal"]).default("normal"), change: z.enum(["none", "minimal", "logic"]).default("none"), brief: z.string().min(1).max(200_000), reservedExecutionId: z.string().optional() },
      ({ expected, kind, route, change, brief, reservedExecutionId }) => launchFixedAction(actor, expected, { kind, route, change }, brief, undefined, reservedExecutionId)),
    tool("verify_task_evidence", "Record independent verification of an ended current run. A check run may cover several planned checks: use checkNames, each name present in that run's report evidence paths. Findings and coverage come from that report. Single checkName remains supported.",
      { expected: expectedShape, runId: z.string(), checkName: z.string().nullable().default(null), checkNames: z.array(z.string()).min(1).max(500).optional() },
      ({ expected, runId, checkName, checkNames }) => verifyFixedEvidence(actor, expected, runId, checkName, checkNames)),
  ];
}
