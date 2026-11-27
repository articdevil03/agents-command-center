import type { IncomingMessage, ServerResponse } from "node:http";
import { buildMemoryExport, type ExportTab } from "../memory/export.ts";
import { assertTabId } from "../memory/schema.ts";
import { memoryStoreFor } from "../memory/store.ts";
import { memoryHandoverContext } from "./memory-context.ts";
import { dataRoot, workspaces } from "./state.ts";

// POST /api/memory-export, reached only through the host, origin and app-key checks in http.ts. It reads and returns; it writes nothing.
// Body: {"tab": "<tab id>"} for one tab, or {"all": true} for every tab (a folder per tab, removed tabs' kept notes included).
type Parsed = { ok: true; tab: string | null } | { ok: false; reason: string };
async function readRequest(req: IncomingMessage): Promise<Parsed> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += (chunk as Buffer).length;
    if (bytes > 1024) return { ok: false, reason: "The export request is too large" };
    chunks.push(Buffer.from(chunk));
  }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return { ok: false, reason: "The export request is not valid JSON" }; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "The export request must be an object" };
  const keys = Object.keys(body);
  if (keys.length === 1 && keys[0] === "all" && (body as { all: unknown }).all === true) return { ok: true, tab: null };
  if (keys.length === 1 && keys[0] === "tab") {
    try { assertTabId((body as { tab: unknown }).tab); } catch { return { ok: false, reason: "Unknown tab for the export" }; }
    return { ok: true, tab: (body as { tab: string }).tab };
  }
  return { ok: false, reason: "Ask for one tab ({tab}) or all tabs ({all: true}), nothing else" };
}

const workspaceTabIds = (): string[] => workspaces.projects.flatMap((project) => project.tabs.map((tab) => tab.id));
const tabName = (tabId: string): string | undefined => workspaces.projects.flatMap((project) => project.tabs).find((tab) => tab.id === tabId)?.name;
// What the zip leaves out, as plain phrases for the page: URI-encoded JSON in one header, at most 10 phrases of 200 characters. Above ten,
// nine names and "and N more" (N = total minus nine), so the count the owner reads is the real one.
const MAX_LEFT_OUT = 10;
export const leftOutHeader = (leftOut: string[]): string => {
  const shown = leftOut.length > MAX_LEFT_OUT ? [...leftOut.slice(0, MAX_LEFT_OUT - 1), `and ${leftOut.length - (MAX_LEFT_OUT - 1)} more`] : leftOut;
  return encodeURIComponent(JSON.stringify(shown.map((line) => line.slice(0, 200))));
};
const fail = (res: ServerResponse, status: number, reason: string): void => {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ error: reason }));
};

export async function handleMemoryExport(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readRequest(req);
  if (!parsed.ok) { fail(res, 400, parsed.reason); return; }
  try {
    const store = memoryStoreFor(dataRoot), live = workspaceTabIds();
    // A retained tab (removed from the workspace, notes kept) has no handover folder, so only its notes are exported.
    const tabOf = (tabId: string): ExportTab => ({ tabId, label: tabName(tabId), ctx: live.includes(tabId) ? memoryHandoverContext(tabId) : null });
    let chosen: ExportTab[];
    if (parsed.tab !== null) {
      if (!live.includes(parsed.tab) && !store.exists(parsed.tab)) { fail(res, 404, "Unknown tab for the export"); return; }
      chosen = [tabOf(parsed.tab)];
    } else {
      chosen = [...new Set([...live, ...store.listTabs().map((summary) => summary.tabId)])].sort().map(tabOf);
    }
    const result = buildMemoryExport(dataRoot, chosen, parsed.tab === null, new Date());
    if (!result.ok) { fail(res, 422, result.reason); return; }
    res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": result.bytes.length, "Cache-Control": "no-store", "X-Memory-Export-Warnings": String(result.warnings.length), "X-Memory-Export-Left-Out": leftOutHeader(result.leftOut) });
    res.end(result.bytes);
  } catch (error) {
    // The owner gets one plain sentence; the log gets the kind of error only (no path, no file text).
    console.warn(`memory export failed: ${(error as { code?: unknown })?.code ?? (error as Error)?.name ?? "error"}`);
    if (!res.headersSent) fail(res, 500, "Could not read this tab's notes.");
  }
}
