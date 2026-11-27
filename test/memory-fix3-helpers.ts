// Shared setup for the fix-round-2 memory tests: the real server with a fake Leader (leaderFixture), a temp data root, a temp project folder and an optional temp
// fake vault (never the live ones), the Leader's tools as the CLI reaches them, and a hook on the two file writes a publication makes, so a test can change
// the world (stop the Leader, disconnect the vault, clone the workspace) at the moment a write is waiting.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { scratchDir } from "./temp-root.ts";
import { handoverPath } from "../server/changes.ts";
import { publishFile } from "../server/memory/publish.ts";
import { recordSaveReceipt } from "../server/memory/handovers.ts";
import { resolvedVault, vaultHandoverPath, vaultHandoverText } from "../server/vault.ts";
import { TAB, leaderFixture } from "./memory-fix1-helpers.ts";
import { tick, waitFor } from "./round2-helpers.ts";

const realWrite = fs.writeFileSync, realRename = fs.renameSync; // taken before any hook is set: an import binding would follow the hook
export { TAB };
export const OLD = "OLD-HANDOVER", NEW = "NEW-HANDOVER";
export type Rig = Awaited<ReturnType<typeof rig>>;
let seq = 0;

/** A fake-Leader server whose tab has a saved handover (and, with `vault`, a connected temp vault holding the app's copy of it, with a receipt). */
export async function rig(t: any, options: { vault?: boolean } = {}) {
  const x = await leaderFixture(t);
  await x.say("hello");
  const loc = x.f.tabLocation(TAB), projectName = loc.project.name as string, tabName = loc.tab.name as string, projectId = loc.project.id as string;
  await publishFile(x.own, OLD, () => {});
  let vaultPath: string | null = null;
  if (options.vault) {
    const dir = scratchDir("cc-mm3-vault-");
    x.f.settingsService.state.vault.path = dir;
    const root = resolvedVault(dir)!;
    vaultPath = vaultHandoverPath(root, projectName, tabName);
    const text = vaultHandoverText(OLD, "accept", projectName, tabName, new Date().toISOString(), { projectId, tabId: TAB })!;
    await publishFile(vaultPath, text, () => {});
    recordSaveReceipt({ dataRoot: x.f.testRoot, tabId: TAB, folder: x.folder, projectId, projectName, tabName, vaultRoot: root }, { projectPath: x.own, projectContent: OLD, vaultPath, vaultText: text });
  }
  const card = async () => { await waitFor(() => [...x.f.pendingApprovals.values()].some((item: any) => item.tool === "memory-change"), "the memory card"); return [...x.f.pendingApprovals.values()].find((item: any) => item.tool === "memory-change") as any; };
  const answer = async (allow: boolean) => { const item = await card(); x.ws.message({ type: "answerApproval", requestId: `fx3-${++seq}`, tabId: TAB, approvalId: item.approvalId, allow }); await tick(5); };
  const read = async () => JSON.parse((await x.spec("read_memory").handler({})).content[0].text);
  const propose = (change: unknown) => x.spec("propose_memory_change").handler({ change });
  const outcomes = () => x.ws.messages.filter((m: any) => m.type === "memoryProposalOutcome");
  /** Propose editing the handover to NEW, Allow it, and return what the tool said (or the error it threw). */
  async function editNow(content = NEW) {
    const seen = await read();
    const run = propose({ action: "editHandover", revision: seen.revision, sourceHash: seen.handoverHash, content }).then((value: any) => ({ value: JSON.parse(value.content[0].text) }), (error: Error) => ({ error: error.message }));
    await answer(true);
    return run as Promise<{ value?: any; error?: string }>;
  }
  async function deleteNow() {
    const seen = await read();
    const run = propose({ action: "deleteHandover", revision: seen.revision, sourceHash: seen.handoverHash }).then((value: any) => ({ value: JSON.parse(value.content[0].text) }), (error: Error) => ({ error: error.message }));
    await answer(true);
    return run as Promise<{ value?: any; error?: string }>;
  }
  return { ...x, vaultPath, projectName, tabName, projectId, card, answer, read, propose, outcomes, editNow, deleteNow };
}

/** While set, every text write to a file descriptor (a publication's temp file) calls `on` with the text, just before it is written. A hook that throws fails that write. */
export function hookWrites(on: (content: string) => void): () => void {
  const original = fs.writeFileSync;
  fs.writeFileSync = ((target: unknown, data: unknown, ...rest: unknown[]) => {
    if (typeof target === "number" && typeof data === "string") { on(data); }
    return (realWrite as any)(target, data, ...rest);
  }) as typeof fs.writeFileSync;
  syncBuiltinESMExports();
  return () => { fs.writeFileSync = original; syncBuiltinESMExports(); };
}
/** While set, renaming a file whose name satisfies `match` fails with `code` (a code the replace helper does not retry). */
export function failRename(match: (to: string) => boolean, code = "ENOSPC"): () => void {
  const original = fs.renameSync;
  fs.renameSync = ((from: string, to: string) => {
    if (match(String(to))) throw Object.assign(new Error(`${code}: no space left on device, rename 'C:\\private\\x.tmp' -> '${String(to)}'`), { code });
    return (realRename as any)(from, to);
  }) as typeof fs.renameSync;
  syncBuiltinESMExports();
  return () => { fs.renameSync = original; syncBuiltinESMExports(); };
}
export const isVaultText = (content: string) => content.startsWith("---\ntype: command-center-handover");
export { handoverPath };
