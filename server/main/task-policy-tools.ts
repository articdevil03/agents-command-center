import { z } from "zod";
import type { LeaderToolSpec } from "../leader-tools.ts";
import { admitNewPlan } from "../fixed-crew/task-plan.ts";
import { gateOn } from "../workflow-gates/policy.ts";
import { createGateStore } from "../workflow-gates/store.ts";
import { FIXED_CREW } from "../fixed-crew/roster.ts";
import { fixedCrewOf } from "../fixed-crew/runtime.ts";
import { dataRoot, fixedTasks } from "./state.ts";
import { tabLocation } from "./tabs.ts";
import { currentTask } from "./task-execution-recovery.ts";
import { assertHeavySlotFree, type FixedLeaderActor } from "./fixed-task-launch.ts";
import { broadcast, stateMessage } from "./broadcast.ts";

type ToolFactory = (name: string, description: string, shape: LeaderToolSpec["shape"], handler: (args: any) => unknown) => LeaderToolSpec;
export function taskPolicyTools(actor: FixedLeaderActor, expectedShape: z.ZodType, tool: ToolFactory): LeaderToolSpec[] {
  return [tool("create_task_from_owner_scope", "Create a bounded Leader-supplied work record only when Plan required is OFF. Uses the exact Plan contract. Scope approval still applies. No Planner report is invented.",
    { expected: expectedShape, plan: z.unknown(), policyRevision: z.number().int().positive() }, ({ expected, plan: raw, policyRevision }) => {
      const current = currentTask(actor, expected);
      const gates = createGateStore(dataRoot).read(actor.tabId);
      if (!gates.available) throw new Error(gates.reason);
      if (gateOn(gates.policy, "plan-required")) throw new Error("Plan required is ON. Ask the Planner for a plan.");
      if (gates.policy.revision !== policyRevision) throw new Error("Stale policy revision. Read the current gates first.");
      if (current) throw new Error("A task already exists. Use the current task tools.");
      assertHeavySlotFree();
      const plan = admitNewPlan(raw), tab = tabLocation(actor.tabId)!.tab;
      const fixed = fixedCrewOf(tab);
      const seats = Object.fromEntries(FIXED_CREW.flatMap(({ slot }) => fixed.preferences[slot].assignment ? [[slot, fixed.preferences[slot].assignment]] : []));
      const saved = fixedTasks.createFromOwnerScope(actor.tabId, plan, seats, fixedTasks.actor("leader", actor.sessionId), policyRevision);
      broadcast(stateMessage());
      return { source: "leader-supplied", task: saved };
    })];
}
