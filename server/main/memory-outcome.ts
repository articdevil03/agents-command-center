import type { ChangeResult, CopyOutcome, RetryResult } from "../memory/handovers.ts";
import type { MemoryApplied } from "../memory/proposals.ts";

// What an approved memory change really did, in three words the page and the Leader can trust:
// applied = every requested copy is done and recorded; partial = something changed and something did not; refused = nothing changed.
// This file is the ONE place that decides it: the Leader's tool and every page reply (handover edit, delete, retry, resolve) use it, the page never re-derives it.
export type Outcome = "applied" | "partial" | "refused";
export type MemoryEffect = { result: Outcome; reason: string | null };

const part = (name: string, copy: CopyOutcome): string =>
  copy.status === "saved" || copy.status === "deleted" ? `${name}: done.` : copy.status === "failed" ? `${name}: not done (${copy.reason ?? "it failed"}).` : `${name}: not changed${copy.reason ? ` (${copy.reason})` : ""}.`;

/** A handover edit or delete: applied when ok; otherwise partial when a copy changed or the revision moved, else refused (nothing changed). */
export function copyEffect(handover: ChangeResult, requestedRevision: number): Outcome {
  if (handover.ok) return "applied";
  const copyChanged = [handover.project, handover.vault].some((copy) => copy.status === "saved" || copy.status === "deleted");
  return copyChanged || handover.revision !== requestedRevision ? "partial" : "refused";
}
/** A retry of the pending copies: applied when none failed and the record was saved; partial when something was done or the revision moved; else refused. */
export function retryEffect(retry: RetryResult, requestedRevision: number): Outcome {
  if (retry.results.every((item) => item.status !== "failed") && retry.recorded.ok) return "applied";
  return retry.results.some((item) => item.status === "done") || retry.revision !== requestedRevision ? "partial" : "refused";
}

export function memoryEffect(applied: MemoryApplied, requestedRevision: number): MemoryEffect {
  const handover = applied.handover;
  if (!handover) return { result: "applied", reason: null };
  const result = copyEffect({ ...handover, revision: applied.revision }, requestedRevision);
  if (result === "applied") return { result, reason: null };
  const detail = [part("Project copy", handover.project), part("Vault copy", handover.vault), ...(handover.recorded.ok ? [] : [`The record of the copies was not saved (${handover.recorded.reason ?? "it failed"}).`])].join(" ");
  if (result === "refused") return { result, reason: handover.project.reason ?? handover.recorded.reason ?? "Nothing was changed." };
  return { result, reason: `Saved only in part. ${detail}` };
}
