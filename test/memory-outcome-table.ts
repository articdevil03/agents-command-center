import "./pack-b-isolation.ts";
// One list of every handover-change result the page can be told about, shared by the server test and the page test, so the page's words and the Leader's
// memoryEffect are checked against the SAME rows. Statuses are exactly the four a copy can have (saved or deleted, failed, skipped). Two skipped states are kept apart,
// as the server keeps them: "none" (no vault copy on record: no path, the "No vault copy" reason) and "gone" (a RECORDED copy that is missing: it keeps its path and says "The vault copy is no longer there").
import { VAULT_GONE, vaultLeft, type ChangeResult, type CopyOutcome } from "../server/memory/handovers.ts";
import * as classifier from "../server/main/memory-outcome.ts"; // a namespace, so a missing export fails the one call that needs it
import type { Outcome } from "../server/main/memory-outcome.ts";

export type Row = { kind: "edit" | "delete"; project: CopyOutcome["status"]; vault: CopyOutcome["status"] | "none" | "gone"; recorded: boolean; moved: boolean };
const copy = (status: CopyOutcome["status"], path: string | null, reason: string | null): CopyOutcome => ({ status, path, reason });
export const REQUESTED = 7;
export function rows(): Row[] {
  const list: Row[] = [];
  for (const kind of ["edit", "delete"] as const)
    for (const project of kind === "edit" ? (["saved", "failed", "skipped"] as const) : (["deleted", "failed", "skipped"] as const))
      for (const vault of [kind === "edit" ? "saved" : "deleted", "failed", "skipped", "none", "gone"] as const)
        for (const recorded of [true, false]) for (const moved of [false, true]) list.push({ kind, project, vault, recorded, moved });
  return list;
}
/** The vault copy as the server reports each state (handovers.ts: validatedVaultCopy, editHandover, deleteHandover). */
export function vaultOf(row: Row): CopyOutcome {
  if (row.vault === "none") return copy("skipped", null, "No vault copy of this handover is on record");
  if (row.vault === "gone") return copy("skipped", "C:/vault/x.md", VAULT_GONE);
  return copy(row.vault, "C:/vault/x.md", row.vault === "failed" ? "The file is locked or in use by another program." : row.vault === "skipped" ? "The vault copy was changed outside the app, left in place" : null);
}
export function resultOf(row: Row): ChangeResult {
  const project = copy(row.project, "C:/work/RESUME.md", row.project === "failed" ? "The disk is full." : row.project === "skipped" ? "Nothing was deleted." : null);
  const vault = vaultOf(row);
  const recorded = row.recorded ? { ok: true, reason: null } : { ok: false, reason: "The disk is full." };
  // The server's own rule (vaultLeft), not a copy of it: a recorded copy left in place is not done, except a delete finding its copy already gone.
  const ok = project.status !== "failed" && vault.status !== "failed" && !vaultLeft(vault, row.kind === "delete") && recorded.ok;
  return { ok, project, vault, revision: row.moved ? REQUESTED + 1 : REQUESTED, recorded };
}
/** The Leader's word for the same result (the one classifier, applied the way the approved-proposal path applies it). */
export const leaderWord = (row: Row): Outcome => classifier.memoryEffect({ action: row.kind === "edit" ? "editHandover" : "deleteHandover", revision: resultOf(row).revision, handover: resultOf(row) }, REQUESTED).result;
/** The word the server puts on the page reply. */
export const replyWord = (row: Row): Outcome => classifier.copyEffect(resultOf(row), REQUESTED);
/** The word by hand, from the plain meaning: ok means applied; else a changed copy or a moved revision means partial; else nothing changed, refused. Independent of the classifier. */
export function expected(row: Row): Outcome {
  const r = resultOf(row);
  if (r.ok) return "applied";
  const changed = ["saved", "deleted"].includes(r.project.status) || ["saved", "deleted"].includes(r.vault.status) || r.revision !== REQUESTED;
  return changed ? "partial" : "refused";
}
