// Idempotent add: the page names each new-note draft once (draftId) and keeps that name across a dropped link, so a second send of the same draft
// finds the note the first send made instead of adding it again. Each draft also remembers the revision of the last save it made, so a retry can tell
// "nothing else changed since my save" from "another window edited the note". In memory only, the last 100 per tab: a server restart forgets them.
export const MAX_DRAFT_IDS = 100;
const DRAFT_ID = /^[A-Za-z0-9_-]{1,64}$/;
export function assertDraftId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !DRAFT_ID.test(value)) throw new Error("A draft id is 1 to 64 letters, numbers, dashes or underscores");
}

export function createDraftIds(limit = MAX_DRAFT_IDS) {
  const byTab = new Map<string, Map<string, { noteId: string; revision: number }>>();
  return {
    /** The note this draft made and the revision of its last successful save, or undefined when the draft is unknown (never sent, or forgotten). */
    find: (scope: string, draftId: string): { noteId: string; revision: number } | undefined => byTab.get(scope)?.get(draftId),
    /** Also called after each successful retry edit, to move the remembered revision. */
    remember(scope: string, draftId: string, noteId: string, revision: number): void {
      const known = byTab.get(scope) ?? new Map<string, { noteId: string; revision: number }>();
      byTab.set(scope, known);
      known.set(draftId, { noteId, revision });
      while (known.size > limit) known.delete(known.keys().next().value as string);
    },
  };
}
