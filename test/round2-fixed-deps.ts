import "./pack-b-isolation.ts";
import { DATA_FOLDERS } from "../server/data-layout.ts";
import * as ruleProposals from "../server/work-rules/proposals.ts";
import * as passAudits from "../server/fixed-crew/task-pass-audit.ts";
import { createWorkRulesStore } from "../server/work-rules/store.ts";
import { buildCommand } from "../server/runner/command.ts";
import * as scratchCleanup from "../server/fixed-crew/task-scratch-cleanup.ts";
import * as taskScratch from "../server/fixed-crew/task-scratch.ts";
import { allocateTaskScratch, scratchInstructions } from "../server/fixed-crew/task-scratch.ts";
import { shippingOffer, taskShippingOffer, validateShippingSelection, assertShippingDestination } from "../server/fixed-crew/task-shipping.ts";
import * as workflowPolicy from "../server/workflow-gates/policy.ts";
import { planRefusesTool } from "../server/leader-common/plan-tools.ts";
import { processReleaseAllowed } from "../server/workflow-gates/runtime.ts";
import { assertTaskComplete } from "../server/fixed-crew/task-completion.ts";
import * as leaderCrewPolicy from "../server/leader/crew-policy.ts";
import { createGateStore } from "../server/workflow-gates/store.ts";
import { GATE_CATALOG } from "../server/workflow-gates/catalog.ts";
import * as processRecovery from "../server/fixed-crew/task-process-recovery.ts";
import { readEndReceipt, readOwnerRelease } from "../server/leader-common/process-receipts.ts";
import { admitNewPlan } from "../server/fixed-crew/task-plan.ts";
import * as taskRequestProof from "../server/fixed-crew/task-request-proof.ts";
import { memoryStoreFor, plainReadReason } from "../server/memory/store.ts";
import { assertDraftId, createDraftIds } from "../server/memory/draft-ids.ts";
import { assertVaultOwner, publishFile, vaultDestination } from "../server/memory/publish.ts";
import { assertSaveBinding, recordSaveReceipt, readHandover, editHandover, deleteHandover, retryPending, resolvePending } from "../server/memory/handovers.ts";
import { assertRevision, assertTabId, validateNoteInput } from "../server/memory/schema.ts";
import { buildMemoryContext, MEMORY_UNAVAILABLE_LINE } from "../server/memory/prompt-context.ts";
import { prepareMemoryProposal, applyApprovedMemoryChange } from "../server/memory/proposals.ts";
import { plainReason } from "../server/memory/plain-reason.ts";
import assert from "node:assert/strict";
import { z } from "zod";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import * as assignment from "../server/fixed-crew/assignment.ts";
import * as modelEligibility from "../server/fixed-crew/model-eligibility.ts";
import * as preferences from "../server/fixed-crew/preferences.ts";
import * as prompts from "../server/fixed-crew/role-prompts.ts";
import * as gates from "../server/fixed-crew/task-gates.ts";
import * as journal from "../server/fixed-crew/task-execution.ts";
import * as reports from "../server/fixed-crew/task-reports.ts";
import { assertReportContext } from "../server/fixed-crew/report-schema.ts";
import * as revisions from "../server/fixed-crew/task-revision.ts";
import { ACTIONS, enumeration, id, integer, text } from "../server/fixed-crew/task-types.ts";
import { fixedTab, type FixedChoices } from "./fixed-server-fixture.ts";
import { FIXED_CREW } from "../server/fixed-crew/roster.ts";
import { createGitOperations } from "../server/fixed-crew/git-operations.ts";
import { runGitCommand, setGitProcessBoundaryForTests } from "../server/fixed-crew/git-process.ts";
import { safeGitText } from "../server/fixed-crew/git-log.ts";
import { assignmentsDigest } from "../server/fixed-crew/bulk-assignment.ts";
import * as archives from "../server/fixed-crew/task-archive-files.ts";
import { admitJournalExecution, completionExecutions } from "../server/fixed-crew/task-journal-archive.ts";

// This VM has synthetic worker PIDs. Git metadata commands still execute as
// native processes; only their OS observation port is injected in the sandbox.
const previousFake = process.env.CC_TEST_FAKE_CLI;
process.env.CC_TEST_FAKE_CLI = "1";
setGitProcessBoundaryForTests({ spawn, watch: () => ({ sweep: async () => 0, failed: 0 }) as any });
if (previousFake === undefined) delete process.env.CC_TEST_FAKE_CLI; else process.env.CC_TEST_FAKE_CLI = previousFake;

// The joined server owns current-leader identity, reservations and launch callbacks.
// Only its external imports are injected here, using their production implementations.
export const fixedDependencies = { DATA_FOLDERS, ...ruleProposals, ...passAudits, createWorkRulesStore, buildCommand, ...scratchCleanup, ...taskScratch, allocateTaskScratch, scratchInstructions, shippingOffer, taskShippingOffer, validateShippingSelection, assertShippingDestination, planRefusesTool, ...leaderCrewPolicy, ...workflowPolicy, ...processRecovery, processReleaseAllowed, assertTaskComplete, createGateStore, GATE_CATALOG, readEndReceipt, readOwnerRelease, admitNewPlan, z, execFileSync, ...assignment, ...preferences, ...prompts,
  ...modelEligibility, ...gates, ...journal, ...taskRequestProof, ...reports, assertReportContext, ...revisions, ACTIONS, enumeration, id, integer, text, createGitOperations, runGitCommand,
  memoryStoreFor, assertVaultOwner, publishFile, vaultDestination, assertSaveBinding, recordSaveReceipt,
  readHandover, editHandover, deleteHandover, retryPending, resolvePending, assertRevision, assertTabId, buildMemoryContext, MEMORY_UNAVAILABLE_LINE, prepareMemoryProposal, applyApprovedMemoryChange, plainReason, plainReadReason, validateNoteInput, assertDraftId, createDraftIds,
  appendFileSync, mkdirSync, writeFileSync, safeGitText, assignmentsDigest, ...archives, admitJournalExecution, completionExecutions };

export function round2FixedTab(id: string, folder: string, name: string) {
  const choices: FixedChoices = Object.fromEntries(FIXED_CREW.map(({ slot }) => [slot,
    slot === "leader" ? { cli: "claude", model: "claude-sonnet-5-5[1m]", effort: "medium" }
      : { cli: "codex", model: "gpt-6.1-sol", effort: "low" }]));
  return fixedTab(id, folder, choices, name);
}

async function until(check: () => boolean, what: string, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) assert.fail(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export const ASSIST = { kind: "assist", route: "normal", change: "none" };
// A real fixed worker launch (the read-only Helper by default) through the current leader, the one path a worker starts on.
export async function startHelper(server: any, tabId = "alpha-dev", slot = "helper", brief = "work") {
  if (!server.leaderInstances.has(tabId)) server.createTabLeader(tabId);
  return server.launchFixedAction(server.currentActor(tabId), null, ASSIST, brief, slot);
}
// Closes a run and waits until its process tree is confirmed ended, so the next heavy execution may reserve.
export async function endRun(server: any, runId: string, tabId = "alpha-dev", code = 0) {
  server.closeRun(runId, code);
  await until(() => server.executionJournal(server.testRoot, tabId).activeExecutionId === null, "the run's process tree to be confirmed ended");
}
// Whole-assignment save through the real message; returns the answer once the action finished.
export async function setAssignment(ws: any, tabId: string, slot: string, assignment: any, requestId = `set_${slot}_${Math.random().toString(36).slice(2, 8)}`) {
  ws.message({ type: "setCrewAssignment", requestId, tabId, slot, assignment });
  const answered = () => ws.messages.some((message: any) => message.requestId === requestId && (message.type === "actionResult" || message.type === "error"));
  await until(answered, `${slot} assignment answer`);
  return ws.messages.find((message: any) => message.requestId === requestId && (message.type === "actionResult" || message.type === "error"));
}
// The fixed creation form of addTab / addProject: a version, the owner's own choices and a request id.
export function fixedCreation(extra: Record<string, unknown> = {}) {
  return { requestId: `create_${Math.random().toString(36).slice(2, 8)}`, fixedCrewVersion: 1, autoAssign: false,
    name: "New tab",
    crewChoices: { leader: { cli: "claude", model: "claude-sonnet-5-5[1m]", effort: "medium" }, helper: { cli: "codex", model: "gpt-6.1-sol", effort: "low" } }, ...extra };
}
