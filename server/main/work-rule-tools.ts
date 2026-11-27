import { taskRulesNotice, savedSinceLine } from "../work-rules/prompt-context.ts";
import { z } from "zod";
import type { LeaderToolSpec } from "../leader-tools.ts";
import { prepareRuleProposal, applyApprovedProposal, readProposalRules } from "../work-rules/proposals.ts";
import { askLeaderApproval } from "./approvals.ts";
import { dataRoot, fixedTasks, leaderInstances, pendingApprovals } from "./state.ts";
import { tabLocation } from "./tabs.ts";
import { broadcast, stateMessage } from "./broadcast.ts";
import type { FixedLeaderActor } from "./fixed-task-launch.ts";

export function workRuleTools(actor: FixedLeaderActor): LeaderToolSpec[] {
  return [{ name: "propose_work_rule_change", description: "Read with change:null first for current revision and rule IDs. Propose {action:add|edit|enabled|delete|reset|setTab|clearTab, scope:global|tab, revision, ruleId?, rule?, enabled?, rules?}. A rule is {title,text,enabled,positions}. Actual changes always wait for the owner's Allow in every permission mode. Cannot change gates or permissions.",
    shape: { change: z.unknown().nullable().default(null) }, handler: async ({ change }) => {
      const tab = tabLocation(actor.tabId)?.tab, root = dataRoot;
      if (!tab || leaderInstances.get(actor.tabId) !== actor.instance) throw new Error("The Leader instance or tab changed");
      if (change === null) {
        const read = readProposalRules(root, actor.tabId);
        // With a running task, `global` and `effective` are the task's starting snapshot (a task keeps its rules); `globalAndEffectiveAre` says so by name,
        // and `savedSinceThisTaskStarted` lists what the owner saved after the task started, so the Leader never calls a saved rule "not in the list".
        const task = fixedTasks.get(actor.tabId), started = task?.rulesSnapshot;
        const standing = task ? started?.rules ?? [] : read.snapshot.rules;
        return { content: [{ type: "text", text: JSON.stringify({ revision: read.snapshot.revision,
          global: task ? standing : read.settings.global, effective: standing, inherited: read.inherited,
          ...(task ? { notice: started ? taskRulesNotice(started.revision) : "This historical task has no saved rule snapshot. Rule changes are saved and apply to new tasks.", taskRulesRevision: started?.revision ?? null,
            ...(started ? { globalAndEffectiveAre: `Rules this task started with (revision ${started.revision})`, savedSinceThisTaskStarted: savedSinceLine(started, read.snapshot) } : {}) } : {}) }) }] };
      }
      if ([...pendingApprovals.values()].some((item) => item.tabId === actor.tabId && item.tool === "work-rule-change")) throw new Error("Answer the open rule change first.");
      const folder = tab.folder;
      const proposal = prepareRuleProposal(root, actor.tabId, actor.instance, change);
      const allowed = await askLeaderApproval(actor.tabId, actor.instance, "work-rule-change", { command: proposal.summary });
      if (!tabLocation(actor.tabId) || tabLocation(actor.tabId)!.tab !== tab || tab.folder !== folder || root !== dataRoot) throw new Error("The tab scope changed while approving");
      const result = applyApprovedProposal(root, proposal, { tabId: actor.tabId, instance: leaderInstances.get(actor.tabId)! }, allowed);
      broadcast(stateMessage());
      return { content: [{ type: "text", text: JSON.stringify(result.available ? { revision: result.snapshot.revision, notice: "saved; applies to new tasks" } : result) }] };
    } }];
}
