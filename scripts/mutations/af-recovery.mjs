// Final-audit fix A (findings 1, 5, c1): recovery finds proved descendants, persists the root spawn time, keeps unprovable records unknown.
const receipts = "server/leader-common/process-receipts.ts", tree = "server/leader-common/process-tree.ts", orphans = "server/leader-common/orphans.ts";
export const afRecoveryMutations = [
  ["af-descendant-walk", receipts,
    "if (child.created >= parent.created && !seen.has(child.pid)) adopt(child);", "if (false) adopt(child);"],
  ["af-descendant-setter", receipts,
    "tree.known.push([proc.pid, proc.created]);", "void proc;"],
  ["af-gone-root-children", receipts,
    "if (!rootAlive && !unprovable) orphansOf(", "if (false) orphansOf("],
  ["af-reuse-bound", receipts,
    "Math.min(upper, reused ? reused.created : Infinity)", "upper"],
  ["af-unbounded-unknown", receipts,
    "if (bound === Infinity) unprovable = true; else adopt(child);", "if (bound === Infinity) void 0; else adopt(child);"],
  ["af-legacy-unknown", receipts,
    "let unprovable = couldBelong && tree.rootCreated === null && (tree.startedAt === undefined || tree.rootExitedAt === undefined);", "let unprovable = false;"],
  // Reintroduces the audited bug (R1): a live process at an unidentified root pid inside the spawn window is adopted as the root.
  ["af-spawn-window-adopt", receipts,
    "const at = byPid.get(tree.pid);", "const at = byPid.get(tree.pid); if (tree.rootCreated === null && at && tree.startedAt !== undefined && tree.rootExitedAt === undefined && at.created >= tree.startedAt - BEFORE_SPAWN_MS && at.created <= tree.startedAt + AFTER_SPAWN_MS) tree.rootCreated = at.created;"],
  ["af-recheck-before-kill", receipts,
    "if (now.live.some(([livePid, liveCreated]) => livePid === pid && liveCreated === created) && !await deps.kill(pid)) return null;", "if (!await deps.kill(pid)) return null;"],
  ["af-final-list", receipts,
    'return ended.state === "ended" ? ended.tree : null;', "return decided.tree;"],
  ["af-spawn-registry-setter", tree,
    "rootCreated: root.rootCreated, ...spawnTime(root), known: [...root.known], ...(root.endedAt === null ? {} : { rootExitedAt: root.endedAt }), ...(root.run ? { run: root.run } : {}) })) };", "rootCreated: root.rootCreated, known: [...root.known], ...(root.endedAt === null ? {} : { rootExitedAt: root.endedAt }), ...(root.run ? { run: root.run } : {}) })) };"],
  ["af-spawn-receipt-setter", tree,
    "publishEndReceipt(dir, { pid: root.pid, rootCreated: root.rootCreated, ...spawnTime(root), known:", "publishEndReceipt(dir, { pid: root.pid, rootCreated: root.rootCreated, known:"],
  ["af-malformed-kept", orphans,
    'return wellFormed ? { kind: "body", body } : { kind: "malformed" };', 'return wellFormed ? { kind: "body", body } : { kind: "damaged" };'],
];
// Explicit catching test for every row (a row that no test catches is a defect).
export const afRecoveryCatchMap = {
  "af-descendant-walk": "test/af-recovery.test.ts",
  "af-descendant-setter": "test/af-recovery.test.ts",
  "af-gone-root-children": "test/af-recovery.test.ts",
  "af-reuse-bound": "test/af-recovery.test.ts",
  "af-unbounded-unknown": "test/af-recovery.test.ts",
  "af-legacy-unknown": "test/af-recovery.test.ts",
  "af-spawn-window-adopt": "test/af-recovery.test.ts",
  "af-recheck-before-kill": "test/af-recovery.test.ts",
  "af-final-list": "test/af-recovery.test.ts",
  "af-spawn-registry-setter": "test/af-recovery.test.ts",
  "af-spawn-receipt-setter": "test/af-recovery.test.ts",
  "af-malformed-kept": "test/af-recovery.test.ts",
};
