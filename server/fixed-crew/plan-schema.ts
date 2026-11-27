import type { ShippingDestination } from "./task-shipping.ts";
import { id, text, path, bool, hash } from "./task-values.ts";

export type Plan = {
  id: string; scope: string; criteria: string[];
  blocks: { id: string; scope: string; paths: string[] }[];
  risk: { level: "small" | "standard" | "high" | "unknown"; reason: string; paths: string[]; verification: string[] };
  visibleWork: boolean; large: boolean; integration: boolean; design: boolean;
  flagReasons?: Record<"visibleWork" | "large" | "integration" | "design", string>;
  paths: string[]; consumers: string[]; sharedInputs: string[]; checks: string[];
  shipping: ("commit" | "push" | "publish")[];
  shippingDestination?: ShippingDestination;
  reviewReason: string;
};

type Contract = {
  rule: string;
  example: unknown;
  check: (value: any, field: string) => void;
  fields?: Record<string, Contract>;
  item?: Contract;
};
function fail(field: string, reason: string): never { throw new Error(`${field}: ${reason}`); }
function scalar(rule: string, example: unknown, validate: (value: any) => void): Contract {
  return { rule, example, check(value, field) {
    try { validate(value); } catch (error) { fail(field, (error as Error).message); }
  } };
}
function record(fields: Record<string, Contract>): Contract {
  return { rule: "object, exact required keys only", fields,
    example: Object.fromEntries(Object.entries(fields).map(([key, contract]) => [key, contract.example])),
    check(value, field) {
      if (!value || typeof value !== "object" || Array.isArray(value)) fail(field, "expected object");
      for (const key of Object.keys(value)) if (!Object.hasOwn(fields, key)) fail(`${field}.${key}`, "unknown extra key");
      for (const [key, contract] of Object.entries(fields)) {
        if (!Object.hasOwn(value, key)) fail(`${field}.${key}`, "required field missing");
        contract.check(value[key], `${field}.${key}`);
      }
    } };
}
function list(item: Contract, minimum = 0, unique = true): Contract {
  return { rule: `array, ${minimum}..500 items${unique ? ", unique values" : ""}`, item,
    example: minimum ? [item.example] : [], check(value, field) {
      if (!Array.isArray(value) || value.length < minimum || value.length > 500) fail(field, `expected ${minimum}..500 items`);
      value.forEach((entry, index) => item.check(entry, `${field}[${index}]`));
      if (unique && new Set(value).size !== value.length) fail(field, "duplicate task reference");
    } };
}
function choice(values: readonly string[], example = values[0]): Contract {
  return scalar(`string enum ${JSON.stringify(values)}`, example, (value) => {
    if (!values.includes(value)) throw new Error("Invalid task enum");
  });
}
const identity = scalar("string, 1..128 characters, /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/; no Object.prototype own names or Windows device names (con, prn, aux, nul, com0..9, lpt0..9), case insensitive for devices", "plan1", id);
const prose = scalar("string, non-blank, at most 8192 characters; no controls U+0000..0008, U+000B..000C, U+000E..001F or U+007F", "Contained file change", text);
const relativePath = scalar("string, safe relative path, 1..512 characters; slash-separated nonempty components; no . or .. components, trailing dot/space, Windows device component (also before extension), backslash, colon, controls U+0000..001F, < > double quote | ? *", "src/example.ts", path);
const boolean = scalar("boolean (true or false)", false, bool);
const flags = ["visibleWork", "large", "integration", "design"] as const;
const flagReasons = record(Object.fromEntries(flags.map((flag) => [flag, prose])));
const contract = record({
  id: identity, scope: prose, criteria: list(prose, 1),
  blocks: list(record({ id: identity, scope: prose, paths: list(relativePath) }), 1, false),
  risk: record({ level: choice(["small", "standard", "high", "unknown"]), reason: prose,
    paths: list(relativePath), verification: list(prose) }),
  visibleWork: boolean, large: boolean, integration: boolean, design: boolean, flagReasons,
  paths: list(relativePath, 1), consumers: list(relativePath), sharedInputs: list(relativePath),
  checks: list(identity, 1), shipping: list(choice(["commit", "push", "publish"])), reviewReason: prose,
});

function references(plan: Plan): void {
  if (new Set(plan.blocks.map((block) => block.id)).size !== plan.blocks.length) fail("plan.blocks.id", "Task needs unique blocks");
  const approved = [...plan.paths, ...plan.consumers, ...plan.sharedInputs];
  const checkPaths = (paths: string[], field: string) => {
    for (const p of paths) if (!approved.includes(p)) fail(field, `Unapproved task path reference ${JSON.stringify(p)}; declare it in paths, consumers or sharedInputs`);
  };
  checkPaths(plan.risk.paths, "plan.risk.paths");
  plan.blocks.forEach((block, index) => checkPaths(block.paths, `plan.blocks[${index}].paths`));
}
// Saved plans keep their original shape and policy, including legacy publish scope.
export function validatePlan(raw: unknown): Plan {
  const fields = { ...contract.fields! };
  if (raw && typeof raw === "object") {
    if (!Object.hasOwn(raw, "flagReasons")) delete fields.flagReasons;
    if (Object.hasOwn(raw, "shippingDestination")) {
      const nullable = (value: Contract): Contract => ({ ...value, check(raw, field) { if (raw !== null) value.check(raw, field); } });
      fields.shippingDestination = record({ repository: scalar("sha256", "a".repeat(64), hash),
        localBranch: nullable(prose), remote: nullable(prose), destinationBranch: nullable(prose), displayUrl: nullable(prose),
        pushIdentity: nullable(scalar("sha256", "a".repeat(64), hash)) });
    }
  }
  record(fields).check(raw, "plan");
  const plan = raw as Plan;
  references(plan);
  return structuredClone(plan);
}
// Two distinct blocks overlap when one owns a path equal to, or an ancestor of, a path the other owns.
// Components compare case-insensitively (Windows): src/A.ts and SRC/a.ts are one file. src and src2 are not related.
function blocksOverlap(plan: Plan): boolean {
  const owned = plan.blocks.map((block) => block.paths.map((p) => p.split("/").map((part) => part.toLowerCase())));
  const related = (a: string[], b: string[]) => a.slice(0, b.length).join("/") === b.join("/") || b.slice(0, a.length).join("/") === a.join("/");
  return owned.some((mine, i) => owned.slice(i + 1).some((theirs) => mine.some((a) => theirs.some((b) => related(a, b)))));
}
const consistencyRules = [
  { field: "plan.integration", reason: "must be true when sharedInputs or consumers are declared",
    invalid: (plan: Plan) => !plan.integration && (plan.sharedInputs.length > 0 || plan.consumers.length > 0) },
  { field: "plan.integration", reason: "must be true when blocks own overlapping paths (equal or one inside the other, case-insensitive)",
    invalid: (plan: Plan) => !plan.integration && blocksOverlap(plan) },
  { field: "plan.integration", reason: "must be true for more than five distinct owned paths (plan.paths)",
    invalid: (plan: Plan) => !plan.integration && plan.paths.length > 5 },
  { field: "plan.risk.level", reason: "small cannot declare sharedInputs or consumers; reassess as standard, high or unknown",
    invalid: (plan: Plan) => plan.risk.level === "small" && (plan.sharedInputs.length > 0 || plan.consumers.length > 0) },
];
function rejectReviewChecks(raw: unknown): void {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as Plan).checks)) return;
  // Review-word heuristic: exact review/reviewer tokens separated by hyphens, underscores or spaces.
  // It cannot infer synonyms or compound words; preview-render and reviewable remain verification names.
  for (const name of (raw as Plan).checks) {
    if (typeof name === "string" && name.toLowerCase().split(/[-_\s]+/).some((word) => word === "review" || word === "reviewer")) {
      fail("plan.checks", `Reviews are not checks: ${JSON.stringify(name)}. Remove it and redo the plan; review policy and the review gate control reviews.`);
    }
  }
}
export function validateNewPlan(raw: unknown): Plan {
  rejectReviewChecks(raw);
  const input: unknown = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : raw;
  if (input && typeof input === "object") delete (input as Record<string, unknown>).shippingDestination;
  contract.check(input, "plan");
  const plan = validatePlan(input);
  for (const rule of consistencyRules) if (rule.invalid(plan)) fail(rule.field, rule.reason);
  return plan;
}
function describe(schema: Contract, field: string): string[] {
  return [`${field}: ${schema.rule}`, ...Object.entries(schema.fields ?? {}).flatMap(([key, value]) => describe(value, `${field}.${key}`)),
    ...(schema.item ? describe(schema.item, `${field}[]`) : [])];
}
export function planInstructions(): string {
  return ["Required Plan contract:", ...describe(contract, "plan"),
    "plan.blocks[].id: unique across blocks. plan.risk.paths and plan.blocks[].paths: each reference must be declared in plan.paths, plan.consumers or plan.sharedInputs.",
    ...consistencyRules.map((rule) => `${rule.field}: ${rule.reason}`),
    "Explain each flag in flagReasons, including false flags. Checks are ID-shaped names, not shell commands. Checks are runnable verification checks that run BEFORE review, such as tests, syntax, line cap or a browser check. Reviews and the final review are NOT checks; review policy and the review gate control them. Never list a review in checks. Admission supports commit and push only; publish is readable only for historical plans."] .join("\n");
}
export function examplePlan(): Plan { return validateNewPlan(structuredClone(contract.example)); }
