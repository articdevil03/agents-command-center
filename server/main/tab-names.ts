type Named = { id: string; name: string };
const normalizeName = (name: string) => name.trim().replace(/\s+/gu, " ");
const nameKey = (name: string) => normalizeName(name).toLowerCase();

export function validateNewName(value: unknown, siblings: readonly Named[], label: "tab" | "project", exceptId?: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} name is required`);
  const name = normalizeName(value);
  if (!/[^\s\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(name)) throw new Error(`${label} name needs at least one visible character`);
  if (name.length > 100 || /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u.test(value.replace(/[\u200c\u200d\ufe0f]/gu, "")))
    throw new Error(`${label} name must be at most 100 characters without control or invisible formatting characters`);
  if (siblings.some((item) => item.id !== exceptId && nameKey(item.name) === nameKey(name)))
    throw new Error(`A ${label} with this name already exists. Choose a different name.`);
  return name;
}

// Display hints only. Never change or reject saved names during loading.
export function duplicateNameHint(item: Named, siblings: readonly Named[]): { duplicateName?: true } {
  return siblings.some((other) => other.id !== item.id && nameKey(other.name) === nameKey(item.name)) ? { duplicateName: true } : {};
}
