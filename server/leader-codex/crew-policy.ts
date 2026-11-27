import { resolve } from "node:path";
import type { PermissionMode } from "../settings.ts";
export type CodexPolicy = { approvalPolicy: string; sandbox: string; sandboxPolicy: Record<string, unknown> };
export function codexPolicy(mode: PermissionMode, folder: string, vaultPath: string | null = null): CodexPolicy {
  if (mode === "bypass") return { approvalPolicy: "never", sandbox: "danger-full-access", sandboxPolicy: { type: "dangerFullAccess" } };
  if (mode === "plan") return { approvalPolicy: "on-request", sandbox: "read-only", sandboxPolicy: { type: "readOnly", networkAccess: false } };
  const workspace = { type: "workspaceWrite", writableRoots: [...new Set([resolve(folder), ...(vaultPath ? [resolve(vaultPath)] : [])])], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  return { approvalPolicy: mode === "ask" ? "untrusted" : "on-request", sandbox: "workspace-write", sandboxPolicy: workspace };
}

