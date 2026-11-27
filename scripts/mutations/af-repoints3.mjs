// Old rows whose `from` text moved in review round 2 (item 9). Same pattern as af-repoints2.mjs: name and meaning unchanged. Chain after afRepoint2.
const R = {
  // The commit line now tests an explicit null first; a failed lookup ("unavailable") falls through to the unavailable text.
  // Meaning kept: without that text a failed lookup would say "No commit recorded".
  "af2-panel-says-unavailable": {
    from: 'changes.lastCommit?.hash ?? "Last commit unavailable right now"', to: 'changes.lastCommit?.hash ?? "No commit recorded"' },
  // The installer now passes the loaded private list to the config scan (item 6). Meaning kept: the config scan call is skipped.
  "audit-p9-config-guard-call": { from: "  assertConfigClean(app, patterns);" },
};
export function afRepoint3(row) {
  const fix = R[row[0]];
  if (!fix) return row;
  const next = [...row];
  next[2] = fix.from;
  if (fix.to !== undefined) next[3] = fix.to;
  return next;
}
