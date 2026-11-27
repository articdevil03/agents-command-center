// The one place an error becomes words the owner or the Leader may be told about a WRITE or DELETE of a handover copy.
// A system error names a path and a parser error quotes text, so those become short plain sentences. Our own plain refusals (limits, stale,
// changed outside the app, stopped) pass through unchanged. The log line carries the kind of error only.
const BY_CODE: Record<string, string> = {
  EACCES: "Permission to write the file was denied.",
  EPERM: "Permission to write the file was denied.",
  EBUSY: "The file is locked or in use by another program.",
  ENOSPC: "The disk is full.",
  EROFS: "The disk is read only.",
  ENOENT: "The file or folder was not found.",
};
export const GENERIC_WRITE_REASON = "The file could not be written.";

/**
 * A pending reason an earlier build stored as raw system text (it names a private path). Shown, summarised and written back as the plain sentence.
 * Quiet on purpose: it runs on every read of a memory file. Our own plain reasons pass through unchanged.
 */
export function storedReason(reason: string): string {
  if (!/[\\/]|\b[A-Za-z]:|^E[A-Z0-9_]{2,}\b/.test(reason)) return reason;
  const code = /^(E[A-Z0-9_]{2,})\b/.exec(reason)?.[1];
  return (code && BY_CODE[code]) || GENERIC_WRITE_REASON;
}

export function plainReason(error: unknown): string {
  const e = error as { code?: unknown; name?: unknown; message?: unknown } | null, message = typeof e?.message === "string" ? e.message : "";
  const kind = typeof e?.code === "string" ? e.code : typeof e?.name === "string" ? e.name : "error";
  if (typeof e?.code === "string") { console.warn(`handover copy failed: ${kind}`); return BY_CODE[e.code] ?? GENERIC_WRITE_REASON; }
  if (e instanceof SyntaxError || !message || /[\\/]|\b[A-Za-z]:/.test(message)) { console.warn(`handover copy failed: ${kind}`); return GENERIC_WRITE_REASON; }
  return message;
}
