// `firstScope` is the scope text of the task's FIRST plan (plan version 1), saved once when the task is created.
// It names the work for the Finished title and the commit subject, and no later plan revision changes it.
// Older task files may carry the same text as `ownerRequest` (an earlier build); both names are read, only `firstScope` is written.
export const FIRST_SCOPE_LIMIT = 2000;

export function clampFirstScope(text: string): string {
  if (text.length <= FIRST_SCOPE_LIMIT) return text;
  const cut = text.slice(0, FIRST_SCOPE_LIMIT);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut; // Never end on half of a surrogate pair.
}
export function firstScopeOf(task: { firstScope?: string; ownerRequest?: string }): string | undefined {
  return task.firstScope?.trim() || task.ownerRequest?.trim() || undefined;
}
