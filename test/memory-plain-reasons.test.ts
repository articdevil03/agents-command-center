import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { scratchDir } from "./temp-root.ts";
import { readHandover } from "../server/memory/handovers.ts";
import { memoryStoreFor } from "../server/memory/store.ts";
import { setDataRoot } from "../server/main/state.ts";
import { memorySummary } from "../server/main/memory-messages.ts";
import { handoverPath } from "../server/changes.ts";

// B5-2: two places that still passed a raw error message to the page. A system error names a path (and a parser error quotes file text), so the
// owner is told one plain sentence; our own fixed refusals stay as they are. A real system error is made by patching one fs function for one path.
function failing(name: "openSync" | "lstatSync", match: (path: string) => boolean, make: (path: string) => Error): () => void {
  const real = (fs as any)[name];
  (fs as any)[name] = (path: any, ...rest: any[]) => { if (typeof path === "string" && match(path)) throw make(path); return real(path, ...rest); };
  syncBuiltinESMExports();
  return () => { (fs as any)[name] = real; syncBuiltinESMExports(); };
}
const system = (code: string) => (path: string) => Object.assign(new Error(`${code}: operation not permitted, open '${path}'`), { code });

test("MM plain: a handover that cannot be opened shows one plain sentence, never the system error or a path", () => {
  const dataRoot = scratchDir("cc-mmp-data-"), folder = scratchDir("cc-mmp-proj-");
  fs.mkdirSync(handoverPath(folder, "alpha-dev").replace(/[\\/]RESUME\.md$/, ""), { recursive: true });
  fs.writeFileSync(handoverPath(folder, "alpha-dev"), "saved text");
  const ctx = { dataRoot, tabId: "alpha-dev", folder, projectId: "alpha", projectName: "Alpha", tabName: "Dev", vaultRoot: null };
  assert.equal((readHandover(ctx) as any).state, "present", "control: the file reads before the failure is injected");
  const restore = failing("openSync", (path) => path.endsWith("RESUME.md"), system("EACCES"));
  try {
    const result = readHandover(ctx) as { state: string; reason: string };
    assert.equal(result.state, "unavailable");
    assert.equal(result.reason, "The handover cannot be read: the file could not be opened.");
    assert.doesNotMatch(result.reason, /EACCES|operation not permitted|RESUME|[\\/]/);
  } finally { restore(); }
});

test("MM plain: our own fixed refusal about a handover stays readable", () => {
  const dataRoot = scratchDir("cc-mmp-data-"), folder = scratchDir("cc-mmp-proj-");
  fs.mkdirSync(handoverPath(folder, "alpha-dev").replace(/[\\/]RESUME\.md$/, ""), { recursive: true });
  fs.writeFileSync(handoverPath(folder, "alpha-dev"), "x".repeat(100_001));
  const result = readHandover({ dataRoot, tabId: "alpha-dev", folder, projectId: "alpha", projectName: "Alpha", tabName: "Dev", vaultRoot: null }) as { state: string; reason: string };
  assert.equal(result.state, "unavailable");
  assert.match(result.reason, /^The handover cannot be read: This file is larger than 100000 bytes/);
});

test("MM plain: the summary of a tab whose data root cannot be opened gives one plain sentence, never the system error or a path", () => {
  const root = scratchDir("cc-mmp-root-");
  setDataRoot(root);
  const restore = failing("lstatSync", (path) => path.toLowerCase().startsWith(root.toLowerCase()), system("EPERM"));
  try {
    const summary = memorySummary("alpha-dev") as { available: boolean; reason: string };
    assert.equal(summary.available, false);
    assert.equal(summary.reason, "Saved notes unavailable: The saved notes file could not be read.");
    assert.doesNotMatch(summary.reason, /EPERM|operation not permitted|[\\/]/);
  } finally { restore(); }
  assert.equal(memoryStoreFor(root).read("alpha-dev").available, true, "control: after the failure is removed the same root reads normally");
  assert.equal((memorySummary("alpha-dev") as any).available, true);
});
