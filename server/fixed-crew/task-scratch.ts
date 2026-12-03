import { noteOwnEntryWrite } from "../own-writes.ts";
import { DATA_FOLDERS } from "../data-layout.ts";
import { lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve, sep, relative, isAbsolute } from "node:path";
import { resolveOwnedRoot, assertOwnedPath } from "../owned-path.js";
import { publishConfigFile } from "../config-files.ts";
import { digest, refuseLinks } from "./task-revision.ts";
import { id } from "./task-values.ts";
import { ignoreTaskScratch, scratchGitOperations, type ScratchIgnore } from "./task-scratch-git.ts";

export const SCRATCH_FOLDERS = { evidence: "evidence", browser: "b", temp: "temp" } as const;

export type Identity = { dev: string; ino: string; born: string };
export const identity = (file: string): Identity => {
  const info = lstatSync(file, { bigint: true });
  if ((!info.isDirectory() && !info.isFile()) || info.isSymbolicLink()) throw new Error("Linked or invalid scratch path.");
  return { dev: String(info.dev), ino: String(info.ino), born: String(info.birthtimeNs) };
};
export type TaskScratch = {
  version: 1; project: string; projectIdentity: Identity; tabId: string; runId: string; taskId: string | null;
  root: string; evidence: string; browser: string; temp: string; evidencePrefix: string;
  createdPaths: { path: string; identity: Identity; kind?: "file" }[]; state: "allocating" | "ready"; ignore: ScratchIgnore; ignoreDetail?: string;
  cleanup?: ScratchCleanup;
};
export function ledgerPath(dataRoot: string, tabId: string, runId: string): string {
  id(tabId); id(runId);
  const file = join(resolve(dataRoot), DATA_FOLDERS.scratch, tabId, `${runId}.json`);
  refuseLinks(file, dataRoot); return file;
}
export function readTaskScratch(dataRoot: string, tabId: string, runId: string, physical = true): TaskScratch {
  const row = JSON.parse(readFileSync(ledgerPath(dataRoot, tabId, runId), "utf8")) as TaskScratch;
  if (row.version !== 1 || row.tabId !== tabId || row.runId !== runId) throw new Error(`Scratch ledger identity mismatch for ${row.root}. Its app ownership record is missing or mismatched. The app will not delete the folder. The owner can delete it by hand and retry.`);
  const boundary = physical ? resolveOwnedRoot(row.project) : { path: resolve(row.project) };
  if (physical && digest(identity(row.project)) !== digest(row.projectIdentity)) throw new Error("Scratch project was replaced.");
  if (row.root !== join(boundary.path, ".command-center-scratch", tabId, runId)) throw new Error("Scratch ledger path mismatch.");
  if (row.taskId !== null) id(row.taskId);
  if (!["allocating", "ready"].includes(row.state) || !["ignored", "not ignored", "not applicable", "Git unavailable"].includes(row.ignore)
    || !Array.isArray(row.createdPaths) || row.createdPaths.length > 10000) throw new Error("Invalid scratch ledger.");
  if (row.ignoreDetail !== undefined && (typeof row.ignoreDetail !== "string" || row.ignoreDetail.length > 8192)) throw new Error("Invalid scratch Git detail.");
  for (const name of ["evidence", "browser", "temp"] as const) if (row[name] !== join(row.root, name) && !(name === "browser" && row.browser === join(row.root, SCRATCH_FOLDERS.browser))) throw new Error("Scratch ledger path mismatch.");
  if (row.evidencePrefix !== `.command-center-scratch/${tabId}/${runId}/evidence/`) throw new Error("Scratch evidence prefix mismatch.");
  const allowed = [dirname(dirname(row.root)), dirname(row.root), row.root, row.evidence, row.browser, row.temp];
  const seen = new Set<string>();
  for (const entry of row.createdPaths) {
    const rel = relative(row.evidence, entry.path);
    const fileAllowed = !!rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
    if ((entry.kind === "file" ? !fileAllowed : !allowed.includes(entry.path)) || seen.has(entry.path)) throw new Error("Invalid scratch ownership path.");
    seen.add(entry.path);
    if (physical) assertOwnedPath(boundary, entry.path);
    if (physical && digest(identity(entry.path)) !== digest(entry.identity)) throw new Error("Scratch path was replaced.");
  }
  if (row.state === "ready" && [row.root, row.evidence, row.browser, row.temp].some((file) => !seen.has(file))) throw new Error("Incomplete scratch ownership.");
  return row;
}
export async function allocateTaskScratch(dataRoot: string, project: string, tabId: string, runId: string, taskId: string | null, operations = scratchGitOperations): Promise<TaskScratch> {
  id(tabId); id(runId); if (taskId !== null) id(taskId);
  const boundary = resolveOwnedRoot(project);
  const base = join(boundary.path, ".command-center-scratch"), tab = join(base, tabId), root = join(tab, runId);
  const file = ledgerPath(dataRoot, tabId, runId);
  const row: TaskScratch = { version: 1, project: boundary.path, projectIdentity: identity(boundary.path), tabId, runId, taskId,
    root, evidence: join(root, SCRATCH_FOLDERS.evidence), browser: join(root, SCRATCH_FOLDERS.browser), temp: join(root, SCRATCH_FOLDERS.temp),
    evidencePrefix: `.command-center-scratch/${tabId}/${runId}/evidence/`, createdPaths: [], state: "allocating", ignore: "not applicable" };
  if (!publishConfigFile(JSON.stringify(row, null, 2) + "\n", file)) throw new Error("Scratch run already reserved.");
  const save = () => { refuseLinks(file, dataRoot); publishConfigFile(JSON.stringify(row, null, 2) + "\n", file, true); };
  for (const directory of [base, tab, root, row.evidence, row.browser, row.temp]) {
    readTaskScratch(dataRoot, tabId, runId);
    assertOwnedPath(boundary, directory, { allowMissingLeaf: true });
    try { mkdirSync(directory); noteOwnEntryWrite(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || directory !== base && directory !== tab) throw error;
      // Shared parents are accepted only with a durable matching ownership row.
      const ledgerFolder = join(resolve(dataRoot), DATA_FOLDERS.scratch);
      let owned = false;
      for (const tabName of scratchLedgerTabs(ledgerFolder)) {
        id(tabName); const folder = join(ledgerFolder, tabName); refuseLinks(folder, dataRoot);
        for (const name of scratchLedgerRuns(folder)) {
          const candidate = join(folder, name); refuseLinks(candidate, dataRoot);
          if (JSON.parse(readFileSync(candidate, "utf8")).project !== row.project) continue;
          const previous = readTaskScratch(dataRoot, tabName, name.slice(0, -5), false);
          if (previous.project === row.project && previous.createdPaths.some((entry) => entry.path === directory
            && digest(entry.identity) === digest(identity(directory)))) owned = true;
        }
      }
      if (!owned) throw new Error(`Unowned scratch directory collision: ${directory}. This folder was not created by this app, or its record is missing. The app will not delete it. The owner can delete it by hand and retry.`);
      continue;
    }
    assertOwnedPath(boundary, directory);
    row.createdPaths.push({ path: directory, identity: identity(directory) }); save();
  }
  // An ignored run directory guarantees its descendants stay ignored. A probe
  // filename alone could miss a higher-priority rule reopening just PNG files.
  row.ignore = await ignoreTaskScratch(boundary.path, tabId, `.command-center-scratch/${tabId}/${runId}/`, operations, (detail) => { row.ignoreDetail = detail; });
  readTaskScratch(dataRoot, tabId, runId);
  assertOwnedPath(boundary, root);
  row.state = "ready"; save(); return row;
}
export const BROWSER_SCRATCH_INSTRUCTIONS = `Browser safety overrides any other instruction file: ALWAYS launch Chrome, Edge or Chromium with --headless=new; never open a visible window or a tab in the user's own browser. Never hand a URL to a running browser, use start <url>, Start-Process <url>, open, or the default browser. ALWAYS use an isolated --user-data-dir with a quoted ABSOLUTE path inside this run folder, plus --no-first-run --no-default-browser-check and --crash-dumps-dir with a quoted ABSOLUTE path. Keep browser output under the short ${SCRATCH_FOLDERS.browser} folder in this run. If the browser reports a path-too-long or cannot create the profile, stop, say so in your report and do not write a profile anywhere else. Any file written outside the project folder and the scratch folder is a defect to report in your worker report.`;
export const SCRATCH_LIFECYCLE = "After the task is finished and archived and its process tree has ended, the app removes files in this private run folder and empty directories. Links, replaced run folders and cleanup failures are retained and reported for attention.";
export function scratchInstructions(scratch: TaskScratch, writable = true): string {
  return `Managed scratch for THIS run: "${scratch.root}"\n${writable ? "Source permissions still apply; you may write only authorized project source and assigned scratch files." : "This role is read-only. Do not create files, including scratch files or screenshots. Do not run a browser."} ${BROWSER_SCRATCH_INSTRUCTIONS} ${writable ? `Browser example: --headless=new --user-data-dir="${scratch.browser}" --no-first-run --no-default-browser-check --crash-dumps-dir="${scratch.browser}". Screenshots and other generated files outside approved project source go ONLY in this run folder. Evidence files: "${scratch.evidence}". Browser profiles: "${scratch.browser}". Report screenshots using relative evidence prefix ${scratch.evidencePrefix} (for example ${scratch.evidencePrefix}rough.png).` : `If a browser check is needed, request an authorized check worker. Its isolated profile must use --user-data-dir="${scratch.browser}" and --crash-dumps-dir="${scratch.browser}". Evidence files: "${scratch.evidence}". Browser profiles: "${scratch.browser}". These paths do not grant this role write permission.`} Scratch copies and temporary files: "${scratch.temp}". The app launches in the project folder; it does not set cwd to scratch. Only TEMP, TMP and TMPDIR point at the scratch temp folder. Git ignore status: ${scratch.ignore}.${scratch.ignoreDetail ? ` Git ignore detail: ${scratch.ignoreDetail}.` : ""} ${scratch.ignore === "not ignored" ? "Scratch is NOT ignored; do not claim it is ignored or stage or commit its files." : ""} ${SCRATCH_LIFECYCLE}`;
}
export type ScratchCleanup = {
  reason: string; archiveTaskId: string | null; processEnded: boolean; pending: boolean;
  receipt: { removedFiles: number; removedDirectories: number; remaining: string[]; errors: string[] };
};
export function saveTaskScratch(dataRoot: string, row: TaskScratch): void {
  publishConfigFile(JSON.stringify(row, null, 2) + "\n", ledgerPath(dataRoot, row.tabId, row.runId), true);
}
// Upload files share scratch/. Only identity-named directories are ledger namespaces.
function scratchLedgerRuns(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).filter((entry) => {
    if (!entry.name.endsWith(".json")) return false;
    try { id(entry.name.slice(0, -5)); return true; } catch { return false; }
  }).map((entry) => entry.name);
}
function scratchLedgerTabs(base: string): string[] {
  return readdirSync(base, { withFileTypes: true }).filter((entry) => {
    if (!entry.isDirectory()) return false;
    try { id(entry.name); return true; } catch { return false; }
  }).map((entry) => entry.name);
}
export function scratchRows(dataRoot: string, tabId?: string): TaskScratch[] {
  const base = join(resolve(dataRoot), DATA_FOLDERS.scratch); refuseLinks(base, dataRoot);
  let tabs: string[];
  try { tabs = tabId ? [tabId] : scratchLedgerTabs(base); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const rows: TaskScratch[] = [];
  for (const tab of tabs) {
    id(tab); const folder = join(base, tab); refuseLinks(folder, dataRoot);
    let names: string[];
    try { names = scratchLedgerRuns(folder); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    for (const name of names) rows.push(readTaskScratch(dataRoot, tab, name.slice(0, -5), false));
  }
  return rows;
}
export function bindScratchTask(dataRoot: string, tabId: string, runId: string, taskId: string): void {
  id(taskId);
  let row: TaskScratch;
  try { row = readTaskScratch(dataRoot, tabId, runId); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  if (row.taskId !== null && row.taskId !== taskId) throw new Error("Scratch task association changed.");
  row.taskId = taskId; saveTaskScratch(dataRoot, row);
}
export function validateScratchEvidence(dataRoot: string, tabId: string, runId: string, evidence: string[]): void {
  for (const name of evidence) {
    if (!name.toLowerCase().startsWith(".command-center-scratch/")) continue;
    const prefix = `.command-center-scratch/${tabId}/${runId}/evidence/`;
    if (!name.startsWith(prefix)) throw new Error(`Evidence file ${name} belongs to another run or is outside its evidence directory.`);
    const row = readTaskScratch(dataRoot, tabId, runId);
    const file = join(row.project, ...name.split("/"));
    let info;
    try { info = lstatSync(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`Evidence file ${name} is missing.`); throw error; }
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Evidence file ${name} is not a regular file.`);
    try { assertOwnedPath(resolveOwnedRoot(row.root), file); }
    catch (error) { throw new Error(`Evidence file ${name} is outside the run directory or contains a link.`, { cause: error }); }
  }
}
