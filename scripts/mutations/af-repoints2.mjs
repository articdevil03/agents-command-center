// Old rows whose `from` text moved again in review round 1 (block M2). Same pattern as af-repoints.mjs: name and meaning unchanged, only the text
// follows the new source. Chain after afRepoint. A row not listed passes through unchanged.
const HIST = '"--root", "-m", "--no-relative", "--no-renames"';
const R = {
  "audit-p1-history-endpoint-diff": {
    from: `await run("diff-tree", ${HIST}, "--no-commit-id", "--name-only", "-r", "-z", hash)` },
  "audit-p1-history-skip-renames": {
    from: `${HIST}, "--no-commit-id"`, to: '"--root", "-m", "--no-relative", "--find-renames", "--diff-filter=AM", "--no-commit-id"' },
  "audit-p1-history-no-merge": { from: HIST, to: '"--root", "--no-relative", "--no-renames"' },
  "audit-p1-history-no-root": { from: HIST, to: '"-m", "--no-relative", "--no-renames"' },
  // The comparison moved into the settling helper: same compare by identity instead of by JSON.
  "guard-topbar-pg-looks-override-compare": {
    from: "const same = (v) => JSON.stringify(v) === JSON.stringify(actualPrefs?.[key]);", to: "const same = (v) => v === actualPrefs?.[key];" },
};
export function afRepoint2(row) {
  const fix = R[row[0]];
  if (!fix) return row;
  const next = [...row];
  next[2] = fix.from;
  if (fix.to !== undefined) next[3] = fix.to;
  return next;
}
