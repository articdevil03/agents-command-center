import { lstatSync, opendirSync } from "node:fs";
import { join, relative } from "node:path";
import type { CliInventory, CliId, RunCli } from "./types.ts";
import { parseMcpList, parsePluginList } from "./parse.ts";

export type InventoryState = { status: "known" | "unknown" | "stale" | "not-applicable"; checkedAt: number | null; reason?: string };
export const INVENTORY_MAX_AGE_MS = 15 * 60 * 1000;
export function inventoryState(previous?: InventoryState, now = Date.now()): InventoryState {
  if (previous?.status === "not-applicable") return { ...previous };
  if (!previous) return { status: "unknown", checkedAt: null, reason: "Discovery has not run." };
  if (previous.checkedAt !== null && now - previous.checkedAt > INVENTORY_MAX_AGE_MS)
    return { ...previous, status: "stale", reason: previous.reason ?? "Discovery is older than 15 minutes." };
  return { ...previous };
}
export function discoverSkills(directory: string, limits = { depth: 5, entries: 4096 }): { skills: string[]; state: InventoryState } {
  const skills: string[] = [];
  let remaining = Math.max(0, Math.min(limits.entries, 4096)), incomplete = false;
  const walk = (folder: string, depth: number) => {
    const stat = lstatSync(folder);
    if (stat.isSymbolicLink() || !stat.isDirectory()) { incomplete = true; return; }
    const dir = opendirSync(folder);
    try {
      let entry;
      while ((entry = dir.readSync()) !== null) {
        if (remaining-- <= 0) { incomplete = true; break; }
        const target = join(folder, entry.name), info = lstatSync(target);
        if (info.isSymbolicLink()) continue;
        if (entry.name === "SKILL.md" && info.isFile()) skills.push(relative(directory, folder).replaceAll("\\", "/") || ".");
        else if (info.isDirectory() && entry.name !== ".trash") {
          if (depth < Math.min(limits.depth, 5)) walk(target, depth + 1); else incomplete = true;
        }
      }
    } finally { dir.closeSync(); }
  };
  try { lstatSync(directory); walk(directory, 0); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT" || skills.length > 0) incomplete = true; }
  return { skills: [...new Set(skills)].sort(), state: { status: incomplete ? "unknown" : "known", checkedAt: Date.now(),
    ...(incomplete ? { reason: "Skill discovery was incomplete or reached its traversal limit." } : {}) } };
}
export async function refreshInventories(cli: CliId, inventory: CliInventory, call: RunCli): Promise<void> {
  const refresh = async (kind: "mcp" | "plugins") => {
    const stateKey = kind === "mcp" ? "mcpState" : "pluginState";
    const previous = inventory[stateKey];
    let result;
    try { result = await call(cli, kind === "mcp" ? ["mcp", "list"] : ["plugin", "list"], { timeoutMs: 10_000 }); }
    catch { result = { code: -1, stdout: "", stderr: "" }; }
    if (result.code === 0) {
      if (kind === "mcp") inventory.mcpServers = parseMcpList(cli, result.stdout + "\n" + result.stderr);
      else inventory.plugins = parsePluginList(result.stdout + "\n" + result.stderr);
      inventory[stateKey] = { status: "known", checkedAt: Date.now() };
    } else {
      inventory[stateKey] = { status: previous?.checkedAt != null ? "stale" : "unknown",
        checkedAt: previous?.checkedAt ?? null, reason: kind === "mcp" ? "MCP list is unavailable" : "plugin list is unavailable" };
    }
  };
  if (cli === "gemini") {
    inventory.mcpState = { status: "unknown", checkedAt: null, reason: "MCP discovery is unavailable for this CLI." };
  } else await refresh("mcp");
  if (cli === "claude") await refresh("plugins");
  else inventory.pluginState = { status: "not-applicable", checkedAt: null, reason: "Plugin discovery is unavailable for this CLI." };
  const errors = [inventory.mcpState, inventory.pluginState].filter((s) => s?.status !== "known" && s?.status !== "not-applicable").map((s) => s?.reason);
  if (errors.length) inventory.inventoryError = errors.join("; "); else delete inventory.inventoryError;
}
