export function object(value: unknown, keys: readonly string[]): asserts value is Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length
    || keys.some((key) => !Object.hasOwn(value, key))) throw new Error("Invalid task object keys");
}
export function text(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 8192 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw new Error("Invalid task text");
}
export function id(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
    || Object.hasOwn(Object.prototype, value)
    || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(value)) throw new Error("Invalid task identity");
}
export function path(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length > 512 || !value || value.split("/").some((part) => !part || part === "." || part === ".." || /[. ]$/.test(part)
    || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)) || /[\\:\x00-\x1f<>"|?*]/.test(value)) throw new Error("Unsafe task path");
}
export function array(value: unknown, validate: (item: any) => void, maximum = 500): asserts value is any[] {
  if (!Array.isArray(value) || value.length > maximum) throw new Error("Invalid task list");
  for (const item of value) validate(item);
}
export function unique(value: unknown, validate: (item: any) => void): asserts value is string[] {
  array(value, validate);
  if (new Set(value).size !== value.length) throw new Error("Duplicate task reference");
}
export function enumeration(value: unknown, allowed: readonly unknown[]): void {
  if (!allowed.includes(value)) throw new Error("Invalid task enum");
}
export function integer(value: unknown): void {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error("Invalid task version");
}
export function hash(value: unknown): void {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid task digest");
}
export function bool(value: unknown): void { enumeration(value, [true, false]); }
