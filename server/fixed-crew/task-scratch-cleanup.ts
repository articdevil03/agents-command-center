import { noteOwnEntryWrite } from "../own-writes.ts";
import { lstatSync, realpathSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { resolveOwnedRoot, assertOwnedPath } from "../owned-path.js";
import { digest } from "./task-revision.ts";
import { readTaskArchive } from "./task-archive-files.ts";
import { readJournalSnapshot } from "./task-execution.ts";
import { identity, readTaskScratch, saveTaskScratch, scratchRows, type TaskScratch } from "./task-scratch.ts";

export function queueScratchCleanup(root: string, row: TaskScratch, reason: string, processEnded: boolean, archiveTaskId: string | null = null): void {
  if (row.cleanup) return;
  row.cleanup = { reason, archiveTaskId, processEnded, pending: true,
    receipt: { removedFiles: 0, removedDirectories: 0, remaining: [], errors: [] } };
  saveTaskScratch(root, row);
}
export function prepareTaskScratchCleanup(root: string, tabId: string, taskId: string): void {
  for (const row of scratchRows(root, tabId).filter((row) => row.taskId === taskId)) {
    queueScratchCleanup(root, row, "finished task", false, taskId);
  }
}
export function queueRunScratchCleanup(root: string, tabId: string, runId: string, confirmed: boolean, reason: string): void {
  let row: TaskScratch;
  try { row = readTaskScratch(root, tabId, runId, false); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  queueScratchCleanup(root, row, reason, confirmed);
  retryScratchCleanup(root, tabId);
}
export function safelyQueueRunScratchCleanup(root: string, tabId: string, runId: string, confirmed: boolean, reason: string, report: (message: { type: "error"; message: string }) => void): void {
  try { queueRunScratchCleanup(root, tabId, runId, confirmed, reason); }
  catch (error) {
    const message = `Scratch cleanup queue failed: ${(error as Error).message}`;
    console.error(message);
    report({ type: "error", message });
  }
}
export function queueTabScratchCleanup(root: string, tabId: string): void {
  for (const row of scratchRows(root, tabId)) queueScratchCleanup(root, row, "removed tab", false);
  retryScratchCleanup(root, tabId);
}
function confirmedEnd(root: string, row: TaskScratch): boolean {
  const intent = row.cleanup!;
  if (intent.archiveTaskId) {
    const archive = readTaskArchive(root, row.tabId, intent.archiveTaskId);
    return archive.executions.some((run) => run.id === row.runId && run.processEnded === true);
  }
  if (intent.processEnded) return true;
  const journal = readJournalSnapshot(root, row.tabId);
  return journal.executions.some((run) => run.id === row.runId && run.processEnded === true);
}
function cleanupOne(root: string, row: TaskScratch): void {
  const intent = row.cleanup!, receipt = intent.receipt;
  receipt.remaining = []; receipt.errors = [];
  try {
    if (!confirmedEnd(root, row)) {
      receipt.remaining.push(row.root); receipt.errors.push("Whole process tree end is unknown; scratch retained.");
      saveTaskScratch(root, row); return;
    }
    try { identity(row.project); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      receipt.errors = []; receipt.remaining = [];
      intent.pending = false;
      receipt.errors.push("project folder no longer exists; nothing to remove");
      saveTaskScratch(root, row); return;
    }
    const boundary = resolveOwnedRoot(row.project);
    if (digest(identity(row.project)) !== digest(row.projectIdentity)) throw new Error("Scratch project was replaced; all files retained.");
    const runEntry = row.createdPaths.find((entry) => entry.path === row.root && !entry.kind);
    let ancestor = row.root, canonicalAncestor: string;
    for (;;) {
      try { canonicalAncestor = realpathSync.native(ancestor); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(ancestor) === ancestor) throw error;
        ancestor = dirname(ancestor);
      }
    }
    const canonicalRun = join(canonicalAncestor, relative(ancestor, row.root));
    const redirected = (file: string) => {
      if (lstatSync(file).isSymbolicLink()) return true;
      const actual = realpathSync.native(file), expected = join(canonicalRun, relative(row.root, file));
      const normalize = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
      return normalize(actual) !== normalize(expected);
    };
    if (runEntry) {
      const verifyRun = () => {
        try {
          const info = lstatSync(row.root);
          if (info.isSymbolicLink() || !info.isDirectory() || digest(identity(row.root)) !== digest(runEntry.identity)) throw new Error(info.isSymbolicLink() ? "Scratch run retained: left: link" : "Scratch run directory was replaced or linked.");
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        assertOwnedPath(boundary, row.root, { allowMissingLeaf: true });
      };
      for (const file of [row.root, join(row.root, ".."), join(row.root, "..", "..")]) {
        try { if (redirected(file)) throw new Error(`${file}: left: link`); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
      verifyRun();
      const runBoundary = resolveOwnedRoot(row.root);
      // Ownership is the exclusively app-created, identity-verified private run
      // directory after confirmed process-tree end. Enumerating it owns worker
      // output without trusting reports or adopting files outside that boundary.
      const visit = (file: string): void => {
        try {
          verifyRun();
          const info = lstatSync(file);
          if (info.isSymbolicLink() || redirected(file)) {
            receipt.remaining.push(file); receipt.errors.push(`${file}: left: link`); return;
          }
          assertOwnedPath(runBoundary, file);
          const before = identity(file);
          if (info.isDirectory()) {
            for (const name of readdirSync(file)) visit(join(file, name));
            verifyRun(); assertOwnedPath(runBoundary, file);
            if (digest(identity(file)) !== digest(before)) throw new Error("Scratch directory changed during cleanup.");
            if (readdirSync(file).length) { receipt.remaining.push(file); return; }
            if (redirected(file)) throw new Error(`${file}: left: link`);
            rmdirSync(file); noteOwnEntryWrite(file); receipt.removedDirectories++;
          } else if (info.isFile()) {
            verifyRun(); assertOwnedPath(runBoundary, file);
            if (!lstatSync(file).isFile() || digest(identity(file)) !== digest(before)) throw new Error("Scratch file changed during cleanup.");
            if (redirected(file)) throw new Error(`${file}: left: link`);
            unlinkSync(file); noteOwnEntryWrite(file); receipt.removedFiles++;
          } else {
            receipt.remaining.push(file); receipt.errors.push(`${file}: left: not a regular file or directory`);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
          receipt.remaining.push(file); receipt.errors.push(`${file}: ${(error as Error).message}`);
        }
      };
      try { lstatSync(row.root); visit(row.root); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    // Shared parents require their own ledger creation identity and emptiness.
    for (const file of [join(row.root, ".."), join(row.root, "..", "..")]) {
      try {
        assertOwnedPath(boundary, file, { allowMissingLeaf: true });
        const info = lstatSync(file);
        const entry = scratchRows(root).filter((owner) => owner.project === row.project
          && digest(owner.projectIdentity) === digest(row.projectIdentity))
          .flatMap((owner) => owner.createdPaths).find((entry) => entry.path === file && !entry.kind
            && digest(entry.identity) === digest(identity(file)));
        if (!entry) continue;
        if (info.isSymbolicLink() || redirected(file) || !info.isDirectory() || digest(identity(file)) !== digest(entry.identity)) throw new Error("Scratch parent was replaced or linked.");
        if (!readdirSync(file).length) { if (redirected(file)) throw new Error(`${file}: left: link`); rmdirSync(file); noteOwnEntryWrite(file); receipt.removedDirectories++; }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        receipt.remaining.push(file); receipt.errors.push(`${file}: ${(error as Error).message}`);
      }
    }
  } catch (error) {
    receipt.remaining.push(row.root); receipt.errors.push((error as Error).message);
  }
  receipt.remaining = [...new Set(receipt.remaining)].slice(0, 100);
  intent.pending = receipt.remaining.length > 0 || receipt.errors.length > 0;
  if (intent.pending && !receipt.errors.length) receipt.errors.push("Scratch files or directories remain; scratch cleanup is pending.");
  if (!row.createdPaths.some((entry) => entry.path === row.root && !entry.kind) && !intent.pending) receipt.errors.push("no run directory was created");
  saveTaskScratch(root, row);
}
// Missing intents are recoverable only from an ended, terminal journal record.
export function retryScratchCleanup(root: string, tabId?: string): void {
  let rows: TaskScratch[];
  try { rows = scratchRows(root, tabId); }
  catch (error) { console.error(`Scratch cleanup inventory unavailable: ${(error as Error).message}`); return; }
  for (const row of rows) {
    if (!row.cleanup) {
      try {
        const journal = readJournalSnapshot(root, row.tabId);
        const run = journal.executions.find((run) => run.id === row.runId && run.taskId === row.taskId);
        if (journal.activeExecutionId !== row.runId && run?.processEnded === true
          && (["done", "failed"].includes(run.status) || run.status === "interrupted" && run.consumed)) {
          // A successful worker may still supply evidence to the active task.
          // Its screenshot lifetime ends at the durable archive, not process exit.
          if (run.status === "done") {
            if (!row.taskId || !readTaskArchive(root, row.tabId, row.taskId).executions.some((entry) => entry.id === row.runId && entry.processEnded)) continue;
          }
          queueScratchCleanup(root, row, "recovered ended run cleanup", true, run.status === "done" ? row.taskId : null);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`Scratch cleanup recovery unavailable for ${row.runId}: ${(error as Error).message}`);
      }
    }
    if (row.cleanup?.pending) {
      try { cleanupOne(root, row); }
      catch (error) { console.error(`Scratch cleanup pending for ${row.runId}: ${(error as Error).message}`); }
    }
  }
}
export function scratchCleanupOutput(root: string, tabId: string, taskId?: string) {
  try {
    return { screenshotPixels: "temporary", runs: scratchRows(root, tabId).filter((row) => !taskId || row.taskId === taskId)
      .map((row) => ({ runId: row.runId, taskId: row.taskId, cleanup: row.cleanup ?? null })) };
  } catch (error) { return { screenshotPixels: "temporary", error: (error as Error).message }; }
}
