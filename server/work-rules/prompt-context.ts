import type { FixedSlot } from "../fixed-crew/roster.ts";
import { validateRulesSnapshot, type RulesSnapshot } from "./schema.ts";

export function taskRulesNotice(revision: number): string {
  return `This task follows the rules it started with (revision ${revision}). Rule changes allowed now are saved and apply to NEW tasks, not to this one. Never apply a newly allowed rule to this task, and never write it into the plan or the briefs, unless the owner asks for exactly that in the chat. Never say the owner approved something they did not. You may tell the owner the rule applies to new tasks and that they can ask for it to be applied to this task.`;
}

// With no task yet the Leader holds the current saved rules: a rule allowed now applies to the next task.
export function currentRulesNotice(revision: number): string {
  return `These are the current saved work rules (revision ${revision}). No task is running, so a rule change allowed now is saved and applies to the next task.`;
}

// Names of the saved rules that are not in the task's starting snapshot, or whose wording, switch or positions changed since. Never the rule text.
export function savedSinceNames(snapshot: RulesSnapshot, live: RulesSnapshot): string[] {
  const started = new Map(snapshot.rules.map((rule) => [rule.id, JSON.stringify([rule.title, rule.text, rule.enabled, rule.positions])]));
  const liveIds = new Set(live.rules.map((rule) => rule.id));
  const changed = live.rules.filter((rule) => started.get(rule.id) !== JSON.stringify([rule.title, rule.text, rule.enabled, rule.positions])).map((rule) => rule.title);
  // A rule the owner deleted after the task started is a saved change too.
  return [...changed, ...snapshot.rules.filter((rule) => !liveIds.has(rule.id)).map((rule) => `${rule.title} (deleted)`)];
}

// The second line the Leader reads for a running task: what the owner saved after the task started. `live` undefined means the saved rules could not be read.
export function savedSinceLine(snapshot: RulesSnapshot, live: RulesSnapshot | undefined): string {
  const lead = "Saved since this task started (they apply to new tasks, not to this task unless the owner asks): ";
  if (!live) return lead + "could not be read now.";
  const names = savedSinceNames(snapshot, live);
  return lead + (names.length ? names.map((name) => `"${name}"`).join(", ") : "none");
}

export function workRulesPrompt(snapshot: RulesSnapshot | undefined, position: FixedSlot, taskRunning: boolean, liveRules?: RulesSnapshot): string {
  if (!snapshot) return ""; // Historical tasks keep their original instruction set.
  const rules = validateRulesSnapshot(snapshot).rules.filter((rule) => rule.enabled && rule.positions.includes(position));
  const leaderRunning = position === "leader" && taskRunning;
  const notice = position === "leader" ? (taskRunning ? taskRulesNotice(snapshot.revision) : currentRulesNotice(snapshot.revision)) + "\n" : "";
  // For a running task the list is the task's starting snapshot, so it is titled as that and never called the saved rules list.
  const title = leaderRunning ? `Rules this task started with (revision ${snapshot.revision})` : "Work rules";
  const list = rules.length ? `${title} (editable guidance; execution facts and report contracts below remain required):\n`
    + rules.map((rule) => `${rule.title}: ${rule.text}`).join("\n") : leaderRunning ? `${title}: none for the Leader.` : "";
  return notice + list + (leaderRunning ? "\n" + savedSinceLine(snapshot, liveRules) : "");
}
