import type { AssignmentCatalogue } from "./assignment.ts";
import type { FixedSeat, FixedSlot } from "./roster.ts";

// CLI aliases are moving names. Match their supported canonical family, preserving
// the catalogue's spelling in argv and never rewriting a saved choice.
export const MODEL_ALIASES = [
  ["sonnet", "sonnet[1m]", "claude-sonnet-5-5", "claude-sonnet-5-5[1m]"],
  ["opus", "opus[1m]", "claude-opus-5-5", "claude-opus-5-5[1m]", "claude-opus-5", "claude-opus-5[1m]"],
  ["haiku", "claude-haiku-4-5", "claude-haiku-4-5-20251001"],
] as const;
export function modelAlias(model: string): string {
  const name = model.split("/").at(-1)!;
  return MODEL_ALIASES.find((group) => (group as readonly string[]).includes(name))?.[0] ?? model;
}
export function resolveModel(preferred: string, models: readonly string[]): string | undefined {
  const provider = (model: string) => model.includes("/") ? model.slice(0, model.lastIndexOf("/")) : "";
  const candidates = models.filter((model) => provider(model) === provider(preferred) && modelAlias(model) === modelAlias(preferred));
  const version = (model: string) => (model.split("/").at(-1)!.replace(/\[1m\]$/, "").match(/\d+/g) ?? []).map(Number);
  candidates.sort((a, b) => {
    const av = version(a), bv = version(b);
    for (let index = 0; index < Math.max(av.length, bv.length); index++) {
      const difference = (bv[index] ?? 0) - (av[index] ?? 0);
      if (difference) return difference;
    }
    return a === preferred ? -1 : b === preferred ? 1 : 0;
  });
  return candidates[0];
}
export function sameModelTier(model: string, preferred: string): boolean {
  const tier = (value: string) => {
    const name = modelAlias(value).split("/").at(-1)!;
    if (/^(?:claude-)?(?:3-5-|3-)?haiku(?:-|\[|$)/.test(name)) return "haiku";
    return /^(?:claude-)?(sonnet|opus|haiku)(?:-|\[|$)/.exec(name)?.[1]
      ?? (/^gpt-/.test(name) ? "gpt" : undefined);
  };
  const expected = tier(preferred);
  return expected !== undefined && tier(model) === expected;
}
export type ModelCapabilities = {
  toolcall?: boolean;
  input?: { text?: boolean };
  output?: { text?: boolean };
};
// Only retain bounded, typed fields emitted by OpenCode's verbose model schema.
export function modelCapabilities(raw: unknown): ModelCapabilities | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>, result: ModelCapabilities = {};
  if (typeof value.toolcall === "boolean") result.toolcall = value.toolcall;
  for (const key of ["input", "output"] as const) {
    const item = value[key];
    if (item && typeof item === "object" && !Array.isArray(item) && typeof (item as { text?: unknown }).text === "boolean")
      result[key] = { text: (item as { text: boolean }).text };
  }
  return Object.keys(result).length ? result : undefined;
}
export type ModelEligibility = { status: "eligible" | "known-incompatible" | "unknown"; reason: string };
export function modelEligibility(cli: string, model: string, _seat: FixedSlot | Readonly<FixedSeat>,
  catalogue: AssignmentCatalogue): ModelEligibility {
  const info = cli === "opencode" ? catalogue.opencodeModelInfo?.find((item) => item.value === model)
    : catalogue.clis.find((item) => item.id === cli)?.modelInfo?.find((item) => item.value === model);
  const caps = info?.capabilities;
  if (caps?.toolcall === false) return { status: "known-incompatible", reason: "This model does not support tool use required by crew positions." };
  if (caps?.input?.text === false || caps?.output?.text === false)
    return { status: "known-incompatible", reason: "This model does not support text input and output required by crew positions." };
  return caps?.toolcall === true && caps.input?.text === true && caps.output?.text === true
    ? { status: "eligible", reason: "Tool use and text input and output are reported." }
    : { status: "unknown", reason: "Model capabilities were not fully reported." };
}
export function assertModelEligible(cli: string, model: string, seat: FixedSlot, catalogue: AssignmentCatalogue): void {
  const result = modelEligibility(cli, model, seat, catalogue);
  if (result.status === "known-incompatible") throw new Error(result.reason);
}
// Recommendation quality is separate from capability: no size is inferred from
// arbitrary model names. Supported Claude family names identify the lightweight tier.
export function recommendationModel(model: string): boolean {
  return !sameModelTier(model, "haiku") && !/fable/i.test(model);
}
