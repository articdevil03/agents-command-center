import { join } from "node:path";
import { readdirSync } from "node:fs";
import { executionJournal, readJournalSnapshot, saveJournal, type FixedExecution } from "./task-execution.ts";
import { listProcesses, killPid } from "../leader-common/process-tree.ts";
import {
  processRecords, publishEndReceipt, readEndReceipt, inspectTree, stopRecordedTree, sameRun,
  publishOwnerRelease, readOwnerRelease, type EndReceipt, type RunIdentity, type RecoveryDeps,
} from "../leader-common/process-receipts.ts";

export type RecoveryResult = { state: "confirmed-ended"; receipt: EndReceipt }
  | { state: "running" | "unknown"; reason: string };
export const runIdentity = (run: FixedExecution): RunIdentity => ({ runId: run.id, tabId: run.tabId, taskId: run.taskId });

// This service owns journal facts only. A4 must apply a task reconciliation event
// only if the active task's id, plan version AND execution id still match.
export function createTaskProcessRecovery(root: string, deps: RecoveryDeps = { list: listProcesses, kill: killPid }) {
  const dir = join(root, "logs");
  function current(run: FixedExecution): FixedExecution {
    const saved = readJournalSnapshot(root, run.tabId).executions.find((entry) => entry.id === run.id);
    if (!saved || !sameRun(runIdentity(saved), runIdentity(run)) || saved.planVersion !== run.planVersion) throw new Error("The recovery run was replaced or is missing.");
    return saved;
  }
  async function recheck(run: FixedExecution): Promise<RecoveryResult> {
    current(run);
    const identity = runIdentity(run), receipt = readEndReceipt(dir, identity);
    if (receipt) return { state: "confirmed-ended", receipt };
    try {
      const records = processRecords(dir, identity);
      if (records.length !== 1) return { state: "unknown", reason: "No unique run-bound process record is available." };
      const list = await deps.list();
      if (!list) return { state: "unknown", reason: "The live process list could not be read." };
      const { state, tree } = inspectTree(records[0], list);
      if (state === "ended") return { state: "confirmed-ended", receipt: publishEndReceipt(dir, tree) };
      return { state, reason: state === "running" ? "Tracked processes are still running." : "Process ownership could not be confirmed." };
    } catch (error) { return { state: "unknown", reason: (error as Error).message }; }
  }
  async function stop(run: FixedExecution): Promise<RecoveryResult> {
    current(run);
    const receipt = readEndReceipt(dir, runIdentity(run));
    if (receipt) return { state: "confirmed-ended", receipt };
    try {
      const records = processRecords(dir, runIdentity(run));
      const ended = records.length === 1 ? await stopRecordedTree(records[0], deps) : null;
      if (!ended) return { state: "unknown", reason: "The tracked process tree has not been confirmed ended." };
      return { state: "confirmed-ended", receipt: publishEndReceipt(dir, ended) };
    } catch (error) { return { state: "unknown", reason: (error as Error).message }; }
  }
  function reconcileConfirmedEnded(run: FixedExecution): FixedExecution {
    current(run);
    if (!readEndReceipt(dir, runIdentity(run))) throw new Error("A matching durable tree-end receipt is required.");
    const next = executionJournal(root, run.tabId);
    const saved = next.executions.find((entry) => entry.id === run.id)!;
    if (saved.consumed) throw new Error("Accepted execution evidence cannot be abandoned through process recovery.");
    saved.processEnded = true;
    saved.status = "failed";
    if (next.activeExecutionId === run.id) next.activeExecutionId = null;
    saveJournal(root, run.tabId, next);
    return structuredClone(saved);
  }
  function releaseUnknown(run: FixedExecution, owner: { role: "owner"; sessionId: string }, reason: string, policyRevision?: number) {
    const saved = current(run);
    if (owner.role !== "owner") throw new Error("Only the owner can release unknown work.");
    if (saved.processEnded || saved.consumed) throw new Error("Only an unsettled run can be released as unknown.");
    // Separate from the journal and task: works for an archived task and the
    // first Planner, and never invents a process end or accepted evidence.
    return publishOwnerRelease(dir, runIdentity(run), owner.sessionId, reason, policyRevision);
  }
  return { recheck, stop, reconcileConfirmedEnded, releaseUnknown,
    ownerRelease: (run: FixedExecution) => readOwnerRelease(dir, runIdentity(run)) };
}

// A4 calls after the startup sweep AND its late promise. Counts never enter
// reconciliation. Only receipts published by a confirmed tree sweep can do so.
export function reconcileStartupReceipts(root: string): FixedExecution[] {
  const recovered: FixedExecution[] = [];
  let names: string[];
  try { names = readdirSync(join(root, "executions")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const recovery = createTaskProcessRecovery(root);
  for (const name of names.filter((name) => /^[A-Za-z0-9._-]+\.json$/.test(name))) {
    const tabId = name.slice(0, -5);
    try {
      for (const run of readJournalSnapshot(root, tabId).executions) {
        try {
          if (run.consumed || run.processEnded || !readEndReceipt(join(root, "logs"), runIdentity(run))) continue;
          recovered.push(recovery.reconcileConfirmedEnded(run));
        } catch (error) { console.warn("[Recovery] unchecked run", tabId, run.id, (error as Error).message); }
      }
    } catch (error) { console.warn("[Recovery] unchecked journal", tabId, (error as Error).message); }
  }
  return recovered;
}
