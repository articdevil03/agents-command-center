import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { publishConfigFile } from "../config-files.ts";
import { optionalArchiveBytes } from "../fixed-crew/task-archive-files.ts";
import { refuseLinks } from "../fixed-crew/task-revision.ts";
import { id, integer } from "../fixed-crew/task-values.ts";
import { defaultWorkRules } from "./defaults.ts";
import { validateRuleInput, validateRules, validateRulesSettings, type WorkRule, type RulesSnapshot, type RulesSettings } from "./schema.ts";

export type RulesRead = { available: true; settings: RulesSettings; snapshot: RulesSnapshot; inherited: boolean }
  | { available: false; reason: string };
export function createWorkRulesStore(dataRoot: string) {
  const file = join(resolve(dataRoot), "config", "work-rules.json");
  function read(tabId?: string): RulesRead {
    if (tabId !== undefined) id(tabId);
    try {
      refuseLinks(file, dataRoot);
      let bytes = optionalArchiveBytes(file);
      if (bytes === null) {
        const initial: RulesSettings = { version: 1, revision: 1, seeded: true, global: defaultWorkRules(), tabs: {} };
        publishConfigFile(JSON.stringify(initial, null, 2) + "\n", file);
        bytes = optionalArchiveBytes(file);
      }
      const settings = validateRulesSettings(JSON.parse(bytes!.toString("utf8")));
      const rules = tabId !== undefined && Object.hasOwn(settings.tabs, tabId) ? settings.tabs[tabId] : settings.global;
      return { available: true, settings, snapshot: { revision: settings.revision, rules: structuredClone(rules) },
        inherited: tabId !== undefined && !Object.hasOwn(settings.tabs, tabId) };
    } catch (error) { return { available: false, reason: `Work rules unavailable: ${(error as Error).message}` }; }
  }
  function change(expectedRevision: number, tabId: string | undefined, update: (settings: RulesSettings) => void): RulesRead {
    integer(expectedRevision);
    const before = read(tabId);
    if (!before.available) throw new Error(before.reason);
    const settings = before.settings;
    if (settings.revision !== expectedRevision) throw new Error("Stale work rules revision");
    if (settings.revision === Number.MAX_SAFE_INTEGER) throw new Error("Work rules revision exhausted");
    update(settings);
    settings.revision++;
    validateRulesSettings(settings);
    const bytes = JSON.stringify(settings, null, 2) + "\n";
    if (Buffer.byteLength(bytes) > 4 * 1024 * 1024) throw new Error("Work rules exceed storage limit");
    refuseLinks(file, dataRoot); publishConfigFile(bytes, file, true);
    return read(tabId);
  }
  function updateList(expected: number, tab: string | undefined, update: (rules: WorkRule[]) => WorkRule[]): RulesRead {
    return change(expected, tab, (settings) => {
      const current = tab !== undefined && Object.hasOwn(settings.tabs, tab) ? settings.tabs[tab] : settings.global;
      const next = validateRules(update(structuredClone(current)));
      if (tab === undefined) settings.global = next;
      else Object.defineProperty(settings.tabs, tab, { value: next, enumerable: true, configurable: true, writable: true });
    });
  }
  return {
    read, list: read,
    requireSnapshot(tabId: string): RulesSnapshot {
      const result = read(tabId);
      if (!result.available) throw new Error(result.reason);
      return result.snapshot;
    },
    add(expected: number, input: unknown, tab?: string) {
      const rule = { id: randomUUID(), ...validateRuleInput(input) };
      return updateList(expected, tab, (rules) => [...rules, rule]);
    },
    edit(expected: number, ruleId: string, input: unknown, tab?: string) {
      const value = validateRuleInput(input);
      return updateList(expected, tab, (rules) => {
        const index = rules.findIndex((rule) => rule.id === ruleId);
        if (index < 0) throw new Error("Unknown work rule");
        rules[index] = { id: ruleId, ...value }; return rules;
      });
    },
    setEnabled(expected: number, ruleId: string, enabled: boolean, tab?: string) {
      if (typeof enabled !== "boolean") throw new Error("Invalid work rule enabled state");
      return updateList(expected, tab, (rules) => {
        const rule = rules.find((rule) => rule.id === ruleId);
        if (!rule) throw new Error("Unknown work rule"); rule.enabled = enabled; return rules;
      });
    },
    delete(expected: number, ruleId: string, tab?: string) {
      return updateList(expected, tab, (rules) => {
        if (!rules.some((rule) => rule.id === ruleId)) throw new Error("Unknown work rule");
        return rules.filter((rule) => rule.id !== ruleId);
      });
    },
    setTabOverride(expected: number, tab: string, rules: WorkRule[]) {
      id(tab);
      return change(expected, tab, (settings) => {
        const known = new Set([...settings.global, ...(Object.hasOwn(settings.tabs, tab) ? settings.tabs[tab] : [])].map((rule) => rule.id));
        const next = validateRules(rules);
        if (next.some((rule) => !known.has(rule.id))) throw new Error("Rule IDs must be generated by the app; use add");
        Object.defineProperty(settings.tabs, tab, { value: next, enumerable: true, configurable: true, writable: true });
      });
    },
    clearTabOverride(expected: number, tab: string) { id(tab); return change(expected, tab, (settings) => { delete settings.tabs[tab]; }); },
    reset(expected: number, tab?: string) {
      return change(expected, tab, (settings) => { if (tab === undefined) settings.global = defaultWorkRules(); else delete settings.tabs[tab]; });
    },
  };
}
