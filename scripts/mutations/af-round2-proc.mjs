// Round 1 fix M1 (process recovery): never adopt an unidentified root, leader roots held to the run-root standard, identity rechecked before each kill.
const receipts = "server/leader-common/process-receipts.ts", tree = "server/leader-common/process-tree.ts", orphans = "server/leader-common/orphans.ts";
const test = "test/af-recovery.test.ts";
export const afRound2ProcMutations = [
  ["af2-could-belong", receipts,
    "const couldBelong = list.some((proc) => recordedPids.has(proc.pid) || recordedPids.has(proc.ppid));", "const couldBelong = true;"],
  ["af2-kill-order-depth", receipts,
    "return live.map((id, i) => ({ id, i, d: depth(id[0]) })).sort((a, b) => b.d - a.d || a.i - b.i).map((x) => x.id);", "return live;"],
  ["af2-fresh-identity-before-kill", receipts,
    "results.push(now === undefined || now.created !== created ? true : await deps.kill(pid));", "results.push(await deps.kill(pid));"],
  ["af2-leader-unknown-kept", orphans,
    'if (decided.state === "unknown") { result.unchecked = true; return; }', "void 0;"],
  ["af2-leader-final-absence", orphans,
    'if (!after || inspectTree(decided.tree, after).state !== "ended") { result.unchecked = true; return; }', "if (!after) { result.unchecked = true; return; }"],
  ["af2-leader-kill-order", orphans,
    "killEach(killOrder(decided.live, now), counted)", "killEach(decided.live, counted)"],
  ["af2-tracker-kill-order", tree,
    "const ordered = killOrder(identities, list), targets", "const ordered = identities, targets"],
  ["af2-tracker-fresh-identity", tree,
    "const results = await killEach(ordered, deps);", "const results = await Promise.all(ordered.map(([target]) => deps.kill(target)));"],
];
export const afRound2ProcCatches = Object.fromEntries(afRound2ProcMutations.map((row) => [row[0], test]));
