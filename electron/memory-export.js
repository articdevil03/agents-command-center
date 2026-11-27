import { isAbsolute } from "node:path";

// "Save memory export": the page asks, this process does everything. Only the app's own main frame may ask; the zip bytes come from THIS
// run's own local server (never a URL the page names); the owner picks the file in the native Save As dialog; the file is created
// exclusively, so an existing file is never overwritten. Nothing is written until the bytes are in hand and the owner chose a place,
// no temp folder is ever made, and what goes back to the page is a true/false, a plain reason and the file's NAME only.
// Every outside thing (dialog, fetch, file open) is passed in, so the whole flow runs in tests with fakes and no native window.

const MAX_EXPORT_BYTES = 16 * 1024 * 1024;
const TAB_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// The frame that called must be the MAIN frame of the main window, showing this run's own server origin (not a sub-frame, a spoofed
// sender, or a page on another origin).
export function senderIsAppMainFrame(event, win, appOrigin) {
  if (!win || win.isDestroyed?.() || typeof appOrigin !== "string" || !appOrigin) return false;
  const contents = win.webContents;
  if (!event || event.sender !== contents) return false;
  const frame = event.senderFrame, main = contents.mainFrame;
  if (!frame || !main) return false;
  // Same frame object, or the same frame in the tree (Electron may hand back a fresh object for the main frame after a reload).
  if (frame !== main && (frame.frameTreeNodeId === undefined || frame.frameTreeNodeId !== main.frameTreeNodeId)) return false;
  try { const url = new URL(frame.url); return url.protocol === "http:" && url.origin === appOrigin; } catch { return false; }
}

// Exactly {tab: "<id>"} or {all: true}; anything else (an extra key such as a url) is refused.
export function parseExportRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request)) return null;
  const keys = Object.keys(request);
  if (keys.length === 1 && keys[0] === "all" && request.all === true) return { body: { all: true }, label: "all" };
  if (keys.length === 1 && keys[0] === "tab" && typeof request.tab === "string" && request.tab.length <= 128 && TAB_ID.test(request.tab)) return { body: { tab: request.tab }, label: request.tab };
  return null;
}

const pad = (value) => String(value).padStart(2, "0");
export const exportFileName = (label, now) => `memory-${label}-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.zip`;
const fileNameOf = (path) => path.split(/[\\/]/).pop();
const refuse = (reason, extra = {}) => ({ ok: false, reason, ...extra });
// What went wrong, in plain words and never as a system code or a path (the owner reads this line on the page).
const CAUSES = { EACCES: "permission was denied", EPERM: "permission was denied", ENOSPC: "the disk is full", EBUSY: "the file is in use", ENOENT: "the folder was not found" };
const plainCause = (error) => { const cause = CAUSES[error?.code]; return cause ? `: ${cause}` : ""; };

// The server's plain list of what the zip leaves out (a header of URI-encoded JSON). A missing or odd header means nothing is claimed.
function leftOutOf(response) {
  try {
    const raw = response.headers?.get?.("x-memory-export-left-out");
    const list = raw ? JSON.parse(decodeURIComponent(raw)) : [];
    return Array.isArray(list) ? list.filter((line) => typeof line === "string" && line).slice(0, 10).map((line) => line.slice(0, 200)) : [];
  } catch { return []; }
}

async function fetchZip(deps, body) {
  let response;
  try {
    response = await deps.fetch(`${deps.appOrigin}/api/memory-export`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-App-Key": deps.appKey, Origin: deps.appOrigin }, body: JSON.stringify(body),
    });
  } catch { return refuse("The app's own server could not be reached for the export."); }
  if (!response.ok) {
    let reason = "The export was refused.";
    try { const answer = await response.json(); if (typeof answer?.error === "string") reason = answer.error.slice(0, 300); } catch { /* the plain line above stays */ }
    return refuse(reason);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 22 || bytes.length > MAX_EXPORT_BYTES || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return refuse("The server's export was not a valid zip file, so nothing was saved.");
  return { ok: true, bytes, leftOut: leftOutOf(response) };
}

// What names a file: the device, the index and the creation time. Taken from the open handle (fstat) when it can, else from the path at
// the instant after creation. A path that later points at something with a different identity is not the file this flow made.
const sameFile = (a, b) => Boolean(a && b) && a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;
const identityOf = (info) => ({ dev: info.dev, ino: info.ino, birthtimeMs: info.birthtimeMs });
async function createdIdentity(deps, handle, path) {
  try { if (typeof handle.stat === "function") return identityOf(await handle.stat()); } catch { /* the path is asked next */ }
  try { return identityOf(await deps.lstat(path)); } catch { return null; }
}

// Exclusive creation (flag "wx"): a file that is already there is refused, never overwritten. A failure removes exactly the file this
// call created (same identity as at creation, never whatever the path points at now), and nothing else. Success is reported only after
// the bytes are fully written and the file is closed.
async function writeNewFile(deps, path, bytes, leftOut) {
  let handle = null, created = false, identity = null;
  try {
    handle = await deps.open(path, "wx");
    created = true;
    identity = await createdIdentity(deps, handle, path);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    return { ok: true, name: fileNameOf(path), ...(leftOut.length ? { leftOut } : {}) };
  } catch (error) {
    if (!created && error?.code === "EEXIST") return refuse("A file with that name already exists. Nothing was overwritten: choose a new name.");
    const code = plainCause(error);
    if (!created) { await closeQuietly(handle); return refuse(`The export could not be saved${code}. No file was left behind.`); }
    // The handle stays open until the file is removed (Node opens files with delete sharing on Windows), so what the path points at is checked against what is held.
    try { return await removeOwnPartial(deps, path, handle, identity, code); } finally { await closeQuietly(handle); }
  }
}

async function closeQuietly(handle) { if (handle) { try { await handle.close(); } catch { /* nothing more can be done with it */ } } }

// What is at the path right now: gone, could not be looked at, or its identity.
async function lookAt(deps, path) {
  try { return { identity: identityOf(await deps.lstat(path)) }; } catch (lookup) { return { gone: lookup?.code === "ENOENT", unchecked: lookup?.code !== "ENOENT" }; }
}

// Remove the partial file only while it is provably the one this call created. CEILING: Node can only unlink by path, so a file swapped in during the
// few microseconds between the last check below and the unlink call itself cannot be detected; this narrows that window, it does not close it.
async function removeOwnPartial(deps, path, handle, identity, code) {
  const failed = `The export could not be saved${code}.`, name = fileNameOf(path);
  const first = await lookAt(deps, path);
  if (first.gone) return refuse(`${failed} No file was left behind.`);
  // The file could not be looked at (permission denied, or its identity was never taken): it is left alone, and that is said as it is, not as a change by someone else.
  if (first.unchecked || !identity) return refuse(`${failed} The file could not be checked, so a partial file named ${name} may remain.`);
  // Immediately before the unlink: the path again, against what the open handle holds (or, with no handle stat, what was taken at creation).
  const last = await lookAt(deps, path);
  if (last.gone) return refuse(`${failed} No file was left behind.`);
  if (last.unchecked) return refuse(`${failed} The file could not be checked, so a partial file named ${name} may remain.`);
  let held = identity;
  try { if (typeof handle?.stat === "function") held = identityOf(await handle.stat()); } catch { /* the identity taken at creation stands */ }
  if (!sameFile(held, last.identity)) return refuse(`${failed} The file at that path was changed by something else, so it was left alone.`);
  try { await deps.unlink(path); return refuse(`${failed} No file was left behind.`); }
  catch { return refuse(`The export could not be saved${code}, and a partial file named ${name} may remain.`); }
}

/** One flow per app: a second request while one is running (fetching, dialog open or writing) is ignored. */
export function createMemoryExportFlow(getDeps) {
  let active = false;
  return async function saveMemoryExport(event, request) {
    const deps = getDeps();
    if (!senderIsAppMainFrame(event, deps.window, deps.appOrigin)) return refuse("The export was refused: it did not come from the app's own page.");
    const parsed = parseExportRequest(request);
    if (!parsed) return refuse("Ask for one tab or all tabs, nothing else.");
    if (active) return refuse("An export is already open.", { alreadyOpen: true });
    active = true;
    try {
      if (typeof deps.appKey !== "string" || !deps.appKey) return refuse("The app is not ready to export yet.");
      const zip = await fetchZip(deps, parsed.body);
      if (!zip.ok) return zip;
      if (deps.window.isDestroyed()) return refuse("The window was closed, so nothing was saved.");
      const chosen = await deps.dialog.showSaveDialog(deps.window, {
        title: "Save memory export", defaultPath: exportFileName(parsed.label, deps.now()), filters: [{ name: "Zip archive", extensions: ["zip"] }],
      });
      const path = chosen?.filePath;
      if (!chosen || chosen.canceled || typeof path !== "string" || !path) return refuse("Export cancelled. Nothing was saved.", { canceled: true });
      if (!isAbsolute(path) || path.includes("\0")) return refuse("That location cannot be used. Nothing was saved.");
      return await writeNewFile(deps, path, zip.bytes, zip.leftOut);
    } catch { return refuse("The export could not be saved. No file was left behind."); }
    finally { active = false; }
  };
}

// The one place main.js wires this in: `handle` already limits the call to the main window's own page. The thunk is only run when the
// owner actually exports, so nothing here runs at startup.
export function registerMemoryExport(handle, getDeps) {
  handle("cc:save-memory-export", createMemoryExportFlow(getDeps));
}
