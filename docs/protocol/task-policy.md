# Task policy and gates

Each workflow gate in `server/workflow-gates/catalog.ts` has an ON/OFF switch. All default ON. Settings > Gates shows Global and This tab settings, marks OFF visibly and explains the consequence before asking for confirmation. This controls workflow requirements. It does not disable identity, input validation or app connection checks.

Global defaults apply where a tab has no override. A task saves its own `policySnapshot`; later global edits do not silently change that task. A task gate change records owner policy history and clears both plan and rough approvals. The owner must approve them again. An incomplete policy publication holds work until Retry succeeds. `crew-only` is the live exception: enforcement reads the tab's current settings at each decision. See `server/workflow-gates/policy.ts` and `server/fixed-crew/task-policy-events.ts`.

OFF permits skipping that requirement, never invents successful evidence. Actual skips record the gate, operation, task/content/policy revisions and time. Finishing with skips is marked in the task. Unknown process end and missing assignments can still require explicit owner release or fallback records. Shipping outside approved scope and push without an owner-bound destination still ask for consent.

## Crew-only

With Crew-only ON, the Leader uses the app's crew tools for workers. Claude blocks general shell, edit/write, subagent and unknown tools while allowing the listed read and planning tools and registered crew tools. Claude WebFetch and WebSearch stay allowed under Crew-only; its tool boundary blocks shell, file edits, subagents and unknown tools, not web research. The Claude SDK may still request the normal owner approval for web tools; Crew-only does not pre-approve them or override Plan/Ask permission checks. OpenCode applies deny rules to shell, edit/write and subagent permissions. Codex and ACP cannot lead with this gate ON because their adapters have no proven restriction. Choose Claude or OpenCode, or explicitly switch the gate OFF. See `server/leader/crew-policy.ts` and `server/leader-opencode/rules.ts`.

This is a tool boundary, not an operating-system sandbox. Shell redirects through an allowed command can write files. Arbitrary scripts and external MCP side effects are not proven prevented. Approved command-capable crew checks can write even when their position is called read-only. With Crew-only OFF, the Leader may run workers directly and those workers may be untracked.

When Plan required is OFF, `create_task_from_owner_scope` can save a bounded Leader work record using the Plan contract and current policy revision. It does not invent a Planner report. Other enabled gates still apply.

## Owner PASS audit

The `pass-audit` gate asks the owner about real findings the Planner marked PASS. The owner may keep each passed item or select it for a fix. Selected fixes must be resolved by fresh review. Shipping and Finish check this gate. With it OFF, the skip is recorded. Historical tasks without this gate are not retroactively required to answer it.

The page reads `getPassAudit`. `submitPassAudit` carries the selected task identity, record revision, list `digest` and `fixIds`. Only the authenticated selected owner page can answer. A changed list or stale task refuses the answer. The receipt saves the exact finding/reason list, digest, keep/fix decisions, owner session and time, retaining earlier receipts in history. Finish preserves the audit state, receipt and skips. See `server/main/task-pass-audit-messages.ts` and `server/fixed-crew/task-pass-audit.ts`.
