import { z } from "zod";
import type { LeaderToolSpec } from "../leader-tools.ts";
import { prepareMemoryProposal, applyApprovedMemoryChange } from "../memory/proposals.ts";
import { askLeaderApproval } from "./approvals.ts";
import { broadcast, stateMessage } from "./broadcast.ts";
import { SCOPE_TAB, memoryExclusive, memoryHandoverContext, memoryLeaderReread, memoryNow, memoryRunningNote, memoryScope, memoryScopeLoss } from "./memory-context.ts";
import { memoryChangedMessage } from "./memory-messages.ts";
import { memoryEffect } from "./memory-outcome.ts";
import { plainReason } from "../memory/plain-reason.ts";
import { leaderInstances, pendingApprovals } from "./state.ts";
import { tabLocation } from "./tabs.ts";

// The Leader's two memory tools. Reading respects the owner's switch and is bounded like a message's copy. A change is only ever a proposal:
// the server builds the Before and After the owner sees, and nothing is written until the owner's Allow, in every permission mode.
type MemoryOutcome = { type: "memoryProposalOutcome"; tabId: string; proposalId: string | null; result: "applied" | "partial" | "refused" | "denied" | "stopped" | "stale"; reason: string | null; revision: number | null };
const asText = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
function memoryActorCheck(actor: { tabId: string; instance: object }) {
  const tab = tabLocation(actor.tabId)?.tab;
  if (!tab || leaderInstances.get(actor.tabId) !== actor.instance) throw new Error("The Leader instance or tab changed");
  return tab;
}

// The whole body of both tools, preparation and opening the store included, runs inside one plain-reason boundary: a system error (it names a private
// path) never reaches the Leader. Our own plain refusals pass through unchanged. The tools' inner handlers add the proposal outcome on top of this.
const plainTool = <A>(run: (args: A) => Promise<ReturnType<typeof asText>>) => async (args: A) => {
  try { return await run(args); } catch (error) { const reason = plainReason(error); throw error instanceof Error && error.message === reason ? error : new Error(reason); }
};

export function memoryTools(actor: { tabId: string; instance: object }): LeaderToolSpec[] {
  return [{ name: "read_memory", description: "Read this tab's saved notes and latest saved handover as background data, with the revision, the handover hash and the note ids a proposal needs. When the owner has switched saved notes off you get one line saying so and no note text. Read-only.",
    shape: {}, handler: plainTool(async function readMemoryTool() { // named: the OFF mutation row for this tool (ccmm-m25a) points at this exact function
      memoryActorCheck(actor);
      const memory = memoryNow(actor.tabId);
      // The Leader read the current notes: its next Save binds to this revision (its session is still retired at the next message if they differ from what it was sent).
      memoryLeaderReread(actor.tabId, actor.instance, memory.revision, memory.key);
      return asText({ state: memory.mode, revision: memory.revision, handoverHash: memory.handoverHash,
        memory: memory.text || "This tab has no saved notes and no saved handover." });
    }) },
  { name: "propose_memory_change", description: "Propose a change to this tab's saved notes. Read first with read_memory for the revision, note ids and handover hash. Send {action:addNote|editNote|deleteNote|editHandover|deleteHandover|setEnabled, revision, note?:{title,body}, noteId?, sourceHash?, content?, enabled?}. Never send ids for a new note, paths or another tab. The owner sees the complete Before and After and must Allow, in every permission mode. Cannot change gates, permissions or rules.",
    shape: { change: z.unknown() }, handler: plainTool(async ({ change }: { change: unknown }) => {
      memoryActorCheck(actor);
      if (change === null || change === undefined) throw new Error("Send a change. Use read_memory first for the current revision, note ids and handover hash.");
      if ([...pendingApprovals.values()].some((item) => item.tabId === actor.tabId && item.tool === "memory-change")) throw new Error("Answer the open memory change first.");
      const ctx = memoryHandoverContext(actor.tabId)!;
      const proposal = prepareMemoryProposal(ctx, actor.instance, change);
      const asked = askLeaderApproval(actor.tabId, actor.instance, "memory-change", { command: proposal.summary });
      // The request exists the moment askLeaderApproval returns its promise: its id is the proposal id the pages hear about.
      const proposalId = [...pendingApprovals.values()].find((item) => item.tabId === actor.tabId && item.tool === "memory-change")?.approvalId ?? null;
      const outcome = (result: MemoryOutcome["result"], reason: string | null = null, revision: number | null = null) =>
        broadcast({ type: "memoryProposalOutcome", tabId: actor.tabId, proposalId, result, reason, revision } satisfies MemoryOutcome);
      // Current for the whole write, including every wait inside it: the same Leader, the same tab ID and folder, the same notes vault and data root (by value).
      const isCurrent = memoryScope(actor.tabId, actor.instance), lost = memoryScopeLoss(actor.tabId, actor.instance);
      try {
        const allowed = await asked;
        if (!allowed) {
          // A changed notes vault alone does not make a Deny "stopped": nothing was going to be written and the Leader and the tab are both still here.
          const loss = lost(), stopped = loss !== null && loss.cause !== "vault";
          outcome(stopped ? "stopped" : "denied", stopped ? loss.reason : null);
          throw new Error("The user denied this action");
        }
        if (!isCurrent()) throw new Error(lost()?.reason ?? SCOPE_TAB);
        const result = await memoryExclusive(actor.tabId, () => {
          const live = memoryHandoverContext(actor.tabId);
          if (!live || !isCurrent()) throw new Error(lost()?.reason ?? SCOPE_TAB);
          return applyApprovedMemoryChange({ ...live, isCurrent, lost: () => lost()?.reason ?? null }, proposal, { tabId: actor.tabId, instance: actor.instance }, allowed);
        });
        // Said as it happened: applied only when every requested copy is done; partly done says what was and was not; nothing changed is a refusal.
        const effect = memoryEffect(result, proposal.change.revision);
        if (effect.result === "refused") throw new Error(effect.reason!);
        broadcast(memoryChangedMessage(actor.tabId)); broadcast(stateMessage());
        outcome(effect.result, effect.reason, result.revision);
        return asText({ ...result, notice: `${effect.result === "partial" ? `${effect.reason} Tell the owner. ` : "Saved. "}${memoryRunningNote(actor.tabId) ?? "The next message uses it."}` });
      } catch (error) {
        // When the scope is gone the server says which cause it was (Leader, tab or vault); every other reason is the plain one from the failure itself.
        const plain = plainReason(error), denied = plain === "The user denied this action"; // a Deny already sent its own outcome above
        const loss = denied || isCurrent() ? null : lost(), reason = loss?.reason ?? plain;
        if (!denied) outcome(loss ? "stopped" : /\bchanged (since|while)\b/.test(reason) ? "stale" : "refused", reason);
        throw error instanceof Error && error.message === reason ? error : new Error(reason);
      }
    }) }];
}
