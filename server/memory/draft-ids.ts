// Idempotent add: the page names each new-note draft once (draftId) and keeps that name across a dropped link, so a second send of the same draft
// finds the note the first send made instead of adding it again. In memory only, the last 100 per tab: a server restart forgets them.
export const MAX_DRAFT_IDS = 100;
const DRAFT_ID = /^[A-Za-z0-9_-]{1,64}$/;
export function assertDraftId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !DRAFT_ID.test(value)) throw new Error("A draft id is 1 to 64 letters, numbers, dashes or underscores");
}

export function createDraftIds(limit = MAX_DRAFT_IDS) {
  const byTab = new Map<string, Map<string, string>>();
  return {
    /** The note this draft made, or undefined when the draft is unknown (never sent, or forgotten). */
    find: (scope: string, draftId: string): string | undefined => byTab.get(scope)?.get(draftId),
    remember(scope: string, draftId: string, noteId: string): void {
      const known = byTab.get(scope) ?? new Map<string, string>();
      byTab.set(scope, known);
      known.set(draftId, noteId);
      while (known.size > limit) known.delete(known.keys().next().value as string);
    },
  };
}
