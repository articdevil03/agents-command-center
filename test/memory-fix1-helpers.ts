// Shared setup for the fix-round-1 memory tests: a temp data root, project folder and fake vault (never the live ones), and a server fixture with a fake Leader.
import { readFileSync } from "node:fs";
import { scratchDir } from "./temp-root.ts";
import { handoverPath } from "../server/changes.ts";
import { vaultHandoverPath, vaultHandoverText } from "../server/vault.ts";
import { memoryStoreFor } from "../server/memory/store.ts";
import { publishFile } from "../server/memory/publish.ts";
import { editHandover, deleteHandover, readHandover, recordSaveReceipt, type HandoverContext, type HandoverRead } from "../server/memory/handovers.ts";
import { loadFixed, connect, tick, waitFor } from "./round2-helpers.ts";

type Present = Extract<HandoverRead, { state: "present" }>;
export const file = (path: string) => readFileSync(path, "utf8");
export function setup(connected = true) {
  const dataRoot = scratchDir("cc-mm-data-"), folder = scratchDir("cc-mm-proj-"), vault = scratchDir("cc-mm-vault-");
  const ctx: HandoverContext = { dataRoot, tabId: "alpha-dev", folder, projectId: "alpha", projectName: "Alpha", tabName: "Dev", vaultRoot: connected ? vault : null };
  const own = handoverPath(folder, ctx.tabId), vaultPath = vaultHandoverPath(vault, "Alpha", "Dev"), store = memoryStoreFor(dataRoot);
  const vaultText = (content: string, tabId = "alpha-dev") => vaultHandoverText(content, "accept", "Alpha", "Dev", new Date().toISOString(), { projectId: "alpha", tabId })!;
  async function saveLike(content: string, withVault = true) {
    await publishFile(own, content, () => {});
    const text = withVault ? vaultText(content) : null;
    if (text) await publishFile(vaultPath, text, () => {});
    return recordSaveReceipt(ctx, { projectPath: own, projectContent: content, vaultPath: withVault ? vaultPath : null, vaultText: text });
  }
  const read = () => readHandover(ctx) as Present;
  const memory = (): any => (store.read(ctx.tabId) as any).memory;
  const edit = (content: string, c = ctx) => editHandover(c, { expectedRevision: memory().revision, sourceHash: read().hash, content });
  const remove = (c = ctx) => deleteHandover(c, { expectedRevision: memory().revision, sourceHash: read().hash });
  return { ctx, own, vaultPath, vault, store, saveLike, read, memory, edit, remove, vaultText };
}

export const TAB = "alpha-dev";
let seq = 0;
// A server with a fake Leader (the same one memory-context.test.ts uses) and the owner's Settings messages.
export async function leaderFixture(t: any, options: Record<string, unknown> = {}) {
  const f = await loadFixed({ skipHealth: true, ...options }), ws = connect(f), store = memoryStoreFor(f.testRoot);
  t.after(async () => { for (const id of [...f.leaders.keys()]) f.stopLeaderSession(id, true); await f.getQueue(); });
  ws.message({ type: "selectTab", tabId: TAB }); await tick(5);
  const folder = f.stateMessage().projects[0].tabs[0].folder, own = handoverPath(folder, TAB);
  const say = async (text = "hello") => {
    const before = f.chats.length;
    ws.message({ type: "chat", tabId: TAB, text }); await waitFor(() => f.chats.length > before, "the Leader received the message");
    await waitFor(() => !f.activeLeaderTurns.has(TAB), "the reply to end"); return f.chats.at(-1).text as string;
  };
  const owner = async (type: string, extra: Record<string, unknown> = {}) => {
    const requestId = `fx${++seq}`; ws.message({ type, requestId, tabId: TAB, ...extra }); await tick(8);
    const reply = ws.messages.findLast((m: any) => m.requestId === requestId); return reply;
  };
  const revision = () => (store.read(TAB) as any).memory.revision as number;
  const spec = (name: string) => f.fixedLeaderSpecs(TAB, f.leaderInstances.get(TAB)).find((s: any) => s.name === name);
  return { f, ws, store, folder, own, say, owner, revision, spec };
}
