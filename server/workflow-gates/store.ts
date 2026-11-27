import { join, resolve } from "node:path";
import { publishConfigFile } from "../config-files.ts";
import { refuseLinks } from "../fixed-crew/task-revision.ts";
import { optionalArchiveBytes } from "../fixed-crew/task-archive-files.ts";
import { object, id, integer, text } from "../fixed-crew/task-values.ts";
import { GATE_CATALOG, catalogHash, type GateId } from "./catalog.ts";
import { defaultPolicy, type GatePolicy } from "./policy.ts";

export type OffConfirmation = { confirmed: true; consequence: string; ownerNote?: string };
export type OffChoice = { gate: GateId; scope: "global" | "tab"; tabId?: string; at: string; ownerNote?: string };
export type GateSettings = { version: 1; revision: number; defaults: Partial<Record<GateId, boolean>>;
  tabs: Record<string, Partial<Record<GateId, boolean>>>; offChoices: OffChoice[] };
export type PolicyRead = { available: boolean; reason?: string; warnings: string[]; policy: GatePolicy; settings: GateSettings | null };

export function confirmOff(gate: GateId, confirmation?: OffConfirmation): void {
  const entry = GATE_CATALOG.find(({ id }) => id === gate);
  if (!entry) throw new Error("Unknown gate id");
  if (!confirmation || confirmation.confirmed !== true || confirmation.consequence !== entry.offConsequence) throw new Error("Confirm the displayed OFF consequence before changing gates.");
  object(confirmation, ["confirmed", "consequence", ...(Object.hasOwn(confirmation, "ownerNote") ? ["ownerNote"] : [])]);
  if (confirmation.ownerNote !== undefined) text(confirmation.ownerNote);
}
export function validateOffChoice(value: unknown): asserts value is OffChoice {
  object(value, ["gate", "scope", "at", ...(Object.hasOwn(value as object, "tabId") ? ["tabId"] : []), ...(Object.hasOwn(value as object, "ownerNote") ? ["ownerNote"] : [])]);
  if (!GATE_CATALOG.some(({ id }) => id === value.gate) || !["global", "tab"].includes(value.scope)) throw new Error("Invalid OFF choice");
  if (value.scope === "tab") id(value.tabId);
  else if (value.tabId !== undefined) throw new Error("Global choice cannot name a tab");
  if (typeof value.at !== "string" || value.at.length > 64 || !Number.isFinite(Date.parse(value.at))) throw new Error("Invalid OFF choice time");
  if (value.ownerNote !== undefined) text(value.ownerNote);
}
function dictionary(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid gate settings map");
}
// Entries the reader refuses (a future gate, a non-boolean control, an unknown OFF choice) are refused for policy but kept for the file,
// so one good change never deletes what a newer version or the owner wrote.
type Held = { defaults: Record<string, unknown>; tabs: Record<string, Record<string, unknown>>; offChoices: unknown[] };
const noHeld = (): Held => ({ defaults: {}, tabs: {}, offChoices: [] });
function controls(value: unknown, warnings: string[], held: Record<string, unknown>): Partial<Record<GateId, boolean>> {
  dictionary(value);
  const result: Partial<Record<GateId, boolean>> = {};
  for (const [key, enabled] of Object.entries(value)) {
    if (!GATE_CATALOG.some(({ id }) => id === key) || typeof enabled !== "boolean") { warnings.push(`Ignored invalid control: ${key}`); held[key] = enabled; }
    else result[key as GateId] = enabled;
  }
  return result;
}
function parseSettings(value: unknown, warnings: string[], held: Held = noHeld()): GateSettings {
  object(value, ["version", "revision", "defaults", "tabs", "offChoices"]);
  if (value.version !== 1) throw new Error("Unsupported workflow gates settings version");
  integer(value.revision); dictionary(value.tabs);
  const defaults = controls(value.defaults, warnings, held.defaults), tabs: GateSettings["tabs"] = {};
  for (const [tab, overrides] of Object.entries(value.tabs)) { id(tab); held.tabs[tab] = {}; tabs[tab] = controls(overrides, warnings, held.tabs[tab]); }
  if (!Array.isArray(value.offChoices) || value.offChoices.length > 10000) throw new Error("Invalid OFF choices");
  const offChoices: OffChoice[] = [];
  for (const choice of value.offChoices) {
    if (choice && typeof choice === "object" && !GATE_CATALOG.some(({ id }) => id === choice.gate)) { warnings.push("Ignored unknown OFF choice gate"); held.offChoices.push(choice); continue; }
    validateOffChoice(choice); offChoices.push(choice);
  }
  return { version: 1, revision: value.revision, defaults, tabs, offChoices };
}
function effective(settings: GateSettings, tabId?: string): GatePolicy {
  return { revision: settings.revision, catalogHash: catalogHash(), gates: {
    ...defaultPolicy().gates, ...settings.defaults, ...(tabId ? settings.tabs[tabId] : {}),
  } };
}
export function createGateStore(dataRoot: string) {
  const file = join(resolve(dataRoot), "config", "workflow-gates.json");
  function load(tabId?: string): { result: PolicyRead; held: Held } {
    if (tabId !== undefined) id(tabId);
    const warnings: string[] = [], held = noHeld();
    try {
      refuseLinks(file, dataRoot);
      const bytes = optionalArchiveBytes(file);
      const settings = bytes === null ? { version: 1 as const, revision: 1, defaults: {}, tabs: {}, offChoices: [] } : parseSettings(JSON.parse(bytes.toString("utf8")), warnings, held);
      return { result: { available: true, warnings, settings, policy: effective(settings, tabId) }, held };
    } catch (error) {
      return { result: { available: false, reason: `Workflow gates unavailable: ${(error as Error).message}`, warnings,
        settings: null, policy: { ...defaultPolicy(), catalogHash: catalogHash() } }, held };
    }
  }
  const read = (tabId?: string): PolicyRead => load(tabId).result;
  function change(tabId: string | undefined, gate: GateId, enabled: boolean | null, confirmation?: OffConfirmation, expectedRevision?: number): PolicyRead {
    if (!GATE_CATALOG.some(({ id }) => id === gate) || (typeof enabled !== "boolean" && !(enabled === null && tabId !== undefined))) throw new Error("Unknown gate id or non-boolean gate");
    if (enabled === false) confirmOff(gate, confirmation);
    const { result: before, held } = load(tabId);
    if (!before.available) throw new Error(before.reason);
    const settings = before.settings!;
    if (expectedRevision !== undefined && settings.revision !== expectedRevision) throw new Error("Stale gate settings revision");
    if (settings.revision === Number.MAX_SAFE_INTEGER) throw new Error("Gate settings revision exhausted");
    if (enabled === null) delete settings.tabs[tabId!]?.[gate];
    else if (tabId === undefined) settings.defaults[gate] = enabled;
    else { settings.tabs[tabId] ??= {}; settings.tabs[tabId][gate] = enabled; }
    if (enabled === false) settings.offChoices.push({ gate, scope: tabId === undefined ? "global" : "tab", ...(tabId ? { tabId } : {}),
      at: new Date().toISOString(), ...(confirmation?.ownerNote ? { ownerNote: confirmation.ownerNote } : {}) });
    settings.revision++;
    // The file keeps every entry the reader refused; a gate this change just set or reset replaces its own held (invalid) value.
    const scope = tabId === undefined ? held.defaults : held.tabs[tabId];
    if (scope) delete scope[gate];
    const stored = { ...settings, defaults: { ...held.defaults, ...settings.defaults },
      tabs: Object.fromEntries([...new Set([...Object.keys(held.tabs), ...Object.keys(settings.tabs)])].map((tab) => [tab, { ...held.tabs[tab], ...settings.tabs[tab] }])),
      offChoices: [...held.offChoices, ...settings.offChoices] };
    // Validate before publishing so size/history errors cannot create an unreadable store.
    parseSettings(stored, []);
    const bytes = JSON.stringify(stored, null, 2) + "\n";
    if (Buffer.byteLength(bytes) > 4 * 1024 * 1024) throw new Error("Gate settings exceed storage limit");
    refuseLinks(file, dataRoot); publishConfigFile(bytes, file, true);
    return { available: true, warnings: before.warnings, settings, policy: effective(settings, tabId) };
  }
  return { read, setGlobalDefault: (gate: GateId, enabled: boolean, confirmation?: OffConfirmation, expectedRevision?: number) => change(undefined, gate, enabled, confirmation, expectedRevision),
    setTabOverride: (tabId: string, gate: GateId, enabled: boolean | null, confirmation?: OffConfirmation, expectedRevision?: number) => change(tabId, gate, enabled, confirmation, expectedRevision) };
}
