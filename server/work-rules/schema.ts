import { FIXED_CREW, type FixedSlot } from "../fixed-crew/roster.ts";
import { object, id, integer } from "../fixed-crew/task-values.ts";

export type WorkRule = { id: string; title: string; text: string; enabled: boolean; positions: FixedSlot[] };
export type RuleInput = Omit<WorkRule, "id">;
export type RulesSnapshot = { revision: number; rules: WorkRule[]; digestVersion?: 2 };
export type RulesSettings = { version: 1; revision: number; seeded: true; global: WorkRule[]; tabs: Record<string, WorkRule[]> };
function ruleText(value: unknown, maximum: number, bytes = false): asserts value is string {
  if (typeof value !== "string" || !value.trim() || /[\u0000-\u001f\u007f-\u009f]/.test(value)
    || (bytes ? Buffer.byteLength(value, "utf8") : value.length) > maximum
    || Buffer.from(value, "utf8").toString("utf8") !== value) throw new Error("Invalid work rule title or text");
}
export function validateRuleInput(raw: unknown): RuleInput {
  object(raw, ["title", "text", "enabled", "positions"]);
  ruleText(raw.title, 80); ruleText(raw.text, 2000, true);
  if (typeof raw.enabled !== "boolean" || !Array.isArray(raw.positions) || !raw.positions.length
    || new Set(raw.positions).size !== raw.positions.length
    || raw.positions.some((position: unknown) => !FIXED_CREW.some(({ slot }) => slot === position))) throw new Error("Invalid work rule positions or enabled state");
  return structuredClone(raw) as RuleInput;
}
export function validateRules(raw: unknown): WorkRule[] {
  if (!Array.isArray(raw) || raw.length > 40) throw new Error("Work rules limit is 40 items");
  for (const rule of raw) {
    object(rule, ["id", "title", "text", "enabled", "positions"]); id(rule.id);
    const { id: _, ...input } = rule; validateRuleInput(input);
  }
  if (new Set(raw.map((rule) => rule.id)).size !== raw.length) throw new Error("Duplicate work rule id");
  if (Buffer.byteLength(JSON.stringify(raw), "utf8") > 24000) throw new Error("Work rules list exceeds 24000 bytes");
  return structuredClone(raw);
}
export function validateRulesSnapshot(raw: unknown): RulesSnapshot {
  object(raw, ["revision", "rules", ...(raw && Object.hasOwn(raw as object, "digestVersion") ? ["digestVersion"] : [])]); integer(raw.revision);
  if (raw.digestVersion !== undefined && raw.digestVersion !== 2) throw new Error("Unsupported rules digest version");
  return { revision: raw.revision, rules: validateRules(raw.rules), ...(raw.digestVersion === 2 ? { digestVersion: 2 } : {}) };
}
export function rulesDigestFields(snapshot?: RulesSnapshot): { rulesSnapshot?: RulesSnapshot | { rules: WorkRule[]; digestVersion: 2 } } {
  if (snapshot?.digestVersion === 2) return { rulesSnapshot: { digestVersion: 2, rules: validateRulesSnapshot(snapshot).rules.filter((rule) => rule.enabled) } };
  return snapshot === undefined ? {} : { rulesSnapshot: validateRulesSnapshot(snapshot) };
}
export function validateRulesSettings(raw: unknown): RulesSettings {
  object(raw, ["version", "revision", "seeded", "global", "tabs"]);
  if (raw.version !== 1) throw new Error("Unsupported work rules version");
  integer(raw.revision);
  if (raw.seeded !== true || !raw.tabs || typeof raw.tabs !== "object" || Array.isArray(raw.tabs)) throw new Error("Invalid work rules settings");
  validateRules(raw.global);
  for (const [tab, rules] of Object.entries(raw.tabs)) { id(tab); validateRules(rules); }
  return structuredClone(raw) as RulesSettings;
}
