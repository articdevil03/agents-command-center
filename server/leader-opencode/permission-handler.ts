import { opencodePermissionVerdict, opencodeApprovalRequest } from "./rules.ts";
import type { PermissionMode } from "../settings.ts";
type Json = Record<string, any>;
export function createPermissionHandler(openPermissions: Set<string>, getMode: () => PermissionMode, vaultPath: () => string | null, approve: (tool: string, input: Json) => Promise<boolean>, api: (method: string, path: string, body: unknown) => Promise<any>, failed: (error: unknown) => void, crewOnly: () => boolean = () => true) {
  return async function onPermission(p: Json, subagent = false): Promise<void> {
    const id = String(p.id);
    openPermissions.add(id);
    const patterns = Array.isArray(p.patterns) ? p.patterns.map(String) : [];
    // Crew denial wins before Bypass or owner approval, for the main session and its subagents.
    const verdict = opencodePermissionVerdict(getMode(), subagent, String(p.permission), patterns, vaultPath(), crewOnly());
    const { tool, input } = opencodeApprovalRequest(String(p.permission), patterns, (p.metadata && typeof p.metadata === "object" ? p.metadata : {}) as Record<string, unknown>);
    const allow = verdict === "ask" ? await approve(tool, input) : verdict === "allow";
    if (!openPermissions.has(id)) return;
    // The id stays open until OpenCode acknowledged the reply: an unanswered permission would wait forever.
    try { await api("POST", `/permission/${id}/reply`, { reply: allow ? "once" : "reject" }); }
    catch (error) { if (openPermissions.has(id)) failed(error); return; }
    openPermissions.delete(id);
  };
}
