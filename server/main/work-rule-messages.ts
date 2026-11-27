import { existsSync } from "node:fs";
import { join } from "node:path";
import { createWorkRulesStore } from "../work-rules/store.ts";
import { defaultWorkRules } from "../work-rules/defaults.ts";
import { applyRuleChange, type RuleChange } from "../work-rules/proposals.ts";
import { exactKeys } from "../fixed-crew/preferences.ts";
import { id } from "../fixed-crew/task-values.ts";
import { clients, dataRoot, selectedTabId } from "./state.ts";
import { tabLocation } from "./tabs.ts";
import { broadcast, stateMessage } from "./broadcast.ts";
import type { MessageHandler } from "./messages/types.ts";

export function workRulesState(tabId?: string) {
  if (!dataRoot) return { available: false, reason: "Work rules are not initialized" };
  if (!existsSync(join(dataRoot, "config", "work-rules.json"))) return { available: false, reason: "Work rules are unavailable" };
  const read = createWorkRulesStore(dataRoot).read(tabId);
  return read.available ? { available: true, revision: read.snapshot.revision, inherited: read.inherited,
    globalCount: read.settings.global.length, effectiveCount: read.snapshot.rules.length,
    enabledCount: read.snapshot.rules.filter((rule) => rule.enabled).length } : read;
}
export function workRuleMessages(): Array<[string, MessageHandler]> {
  const actions: Record<string, RuleChange["action"]> = { addWorkRule: "add", editWorkRule: "edit", setWorkRuleEnabled: "enabled",
    deleteWorkRule: "delete", resetWorkRules: "reset", setTabWorkRules: "setTab", clearTabWorkRules: "clearTab" };
  return ["getWorkRules", ...Object.keys(actions)].map((type) => [type, (ws, message) => {
    // clients contains only connections admitted by index.ts's host/origin/app-key checks.
    if (!clients.has(ws)) throw new Error("An authenticated owner page connection is required");
    id(message.requestId);
    if (message.tabId !== undefined) { id(message.tabId); if (!tabLocation(message.tabId)) throw new Error("Unknown tab"); }
    if (type === "getWorkRules") exactKeys(message, ["type", "requestId", ...(message.tabId === undefined ? [] : ["tabId"])]);
    else {
      if (message.tabId !== undefined && message.tabId !== selectedTabId) throw new Error("Select this tab before changing work rules");
      const action = actions[type], fields: Record<string, string[]> = { add: ["rule"], edit: ["ruleId", "rule"], enabled: ["ruleId", "enabled"], delete: ["ruleId"], reset: [], setTab: ["rules"], clearTab: [] };
      exactKeys(message, ["type", "requestId", ...(message.tabId === undefined ? [] : ["tabId"]), "scope", "revision", ...fields[action]]);
      const { type: _, requestId: __, tabId, ...input } = message;
      if (message.scope === "tab" && !tabId) throw new Error("A tab scope requires a current tab");
      applyRuleChange(dataRoot, tabId ?? "global", { action, ...input });
      broadcast(stateMessage());
    }
    const read = createWorkRulesStore(dataRoot).read(message.tabId);
    ws.send(JSON.stringify({ type: "workRules", requestId: message.requestId, tabId: message.tabId, ...read,
      ...(read.available ? { revision: read.snapshot.revision, global: read.settings.global, effective: read.snapshot.rules,
        changedFromIncluded: JSON.stringify(read.settings.global) !== JSON.stringify(defaultWorkRules()) } : {}) }));
  }]);
}
