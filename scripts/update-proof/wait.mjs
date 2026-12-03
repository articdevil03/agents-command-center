import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// The budget runs on the monotonic clock, so a wall-clock step cannot end it early. A failure says how long it really waited on both clocks,
// and may append what is still wrong (explain), so a timeout names its cause instead of only its label.
export async function until(check, message, timeout = 15000, explain) {
  const wall = Date.now(), mono = performance.now();
  for (;;) {
    const passed = check();
    if (passed) return;
    if (performance.now() - mono >= timeout) break;
    await delay(50);
  }
  const detail = explain ? ` | ${explain()}` : "";
  assert.fail(`${message} (budget ${timeout} ms; waited ${Math.round(performance.now() - mono)} ms monotonic, ${Date.now() - wall} ms wall clock)${detail}`);
}

export const PROCESS_SETTLE_MS = 3000;
// Stabilize the observed race: NSIS can relaunch a temp copy, retained only on a
// later snapshot; partial report writes can also change the observed truth value.
// This is not a guarantee against arbitrarily delayed snapshots. Fresh valid
// reports must advance across the window; a stale report cannot establish exit.
export async function untilSettled(report, message, timeout = 60000, explain, settleMs = PROCESS_SETTLE_MS, pollMs = 50) {
  const wall = Date.now(), mono = performance.now();
  let since = null, sequence = null, open = false;
  for (;;) {
    const snapshot = report(), now = performance.now();
    const valid = snapshot && Number.isSafeInteger(snapshot.sequence) && snapshot.sequence > 0
      && Array.isArray(snapshot.rows) && snapshot.rows.length > 0
      && snapshot.rows.every((row) => typeof row.ended === "boolean" && Number.isSafeInteger(row.windows) && row.windows >= 0);
    open = Boolean(valid && snapshot.rows.some((row) => !row.ended || row.windows !== 0));
    if (!valid || open || snapshot.sequence < sequence) { since = null; sequence = null; }
    else if (snapshot.sequence !== sequence) {
      if (since === null) since = now;
      sequence = snapshot.sequence;
      if (now - since >= settleMs && now - mono <= timeout) return;
    }
    if (now - mono >= timeout) break;
    await delay(Math.min(pollMs, Math.max(0, timeout - (now - mono))));
  }
  const branch = open ? "budget exhausted while rows were still open" : "never settled";
  const detail = explain ? ` | ${explain()}` : "";
  assert.fail(`${message}: ${branch} (budget ${timeout} ms; waited ${Math.round(performance.now() - mono)} ms monotonic, ${Date.now() - wall} ms wall clock)${detail}`);
}

// The retained rows that are not ended or still own a window, each named with everything the monitor knows,
// and whether it started during the current case (since caseStart) or in an earlier one.
export function describeNotEnded(rows, caseStart = 0, now = Date.now()) {
  const open = rows.filter((row) => !row.ended || row.windows !== 0);
  if (open.length === 0) return `all ${rows.length} retained rows ended and window-free`;
  const named = open.map((row) => {
    const started = typeof row.start === "number" ? `${new Date(row.start).toISOString()} (${Math.round((now - row.start) / 1000)} s ago)` : "unknown";
    const belongs = typeof row.start !== "number" ? "case unknown" : row.start >= caseStart ? "this case" : "EARLIER case";
    return `pid ${row.pid} ${row.ended ? "ended" : "ALIVE"} windows=${row.windows} handles=[${(row.handles ?? []).join(",")}] start=${started} parent=${row.parent ?? "unknown"} image=${row.path || row.name || "unknown"} (${belongs})`;
  });
  return `${open.length} of ${rows.length} retained rows not finished: ${named.join("; ")}`;
}

// The uninstall in three measured stages, each with its own budget and message: the launcher exits, the folder disappears,
// every process the uninstall started has ended. Once the folder is gone there is no installation (markGone), so a later
// failure of the process wait is reported on its own and never as "a proof installation left behind".
export async function uninstallStages({ launch, folderGone, ended, markGone, explainFolder, explainProcesses, label, settleMs = PROCESS_SETTLE_MS, budgets = { folder: 180000, processes: 60000 } }) {
  const t0 = Date.now();
  await launch();
  const t1 = Date.now();
  await until(folderGone, `${label}: install folder still present ${budgets.folder} ms after the uninstaller launcher exited 0`, budgets.folder, explainFolder);
  markGone();
  const t2 = Date.now();
  await untilSettled(ended, `${label}: uninstall processes or windows still alive ${budgets.processes} ms after the folder was removed`, budgets.processes, explainProcesses, settleMs);
  return { launcher: t1 - t0, folder: t2 - t1, processes: Date.now() - t2 };
}
