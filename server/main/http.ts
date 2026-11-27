import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, extname, resolve, basename } from "node:path";
import { IMAGE_EXT_TO_MIME, IMAGE_MIME_TO_EXT, isSafeSeatId } from "../config.ts";
import { logsDir } from "../runner.ts";
import { isAllowedOrigin, isAllowedHost, isWithinDir, hasValidAppKey } from "../security.ts";
import { listSeatRuns, readTail, parseOutcome, HISTORY_FULL_MAX_BYTES, type HistoryEntry, type Outcome } from "../history.ts";
import { isSafeRequestId } from "../chat-store.ts";
import {
  FILE_EXTENSIONS, FILE_MAX_BYTES, IMAGE_MAX_BYTES, avatarDir, describeError, leaderBridge, publicDir, settingsService,
} from "./state.ts";
import { inAvatars, inScratch, uploadScratchFolder } from "./uploads.ts";
import { attachmentName, imageSignatureMatches } from "./attachment-metadata.ts";
import { handleMemoryExport } from "./memory-export.ts";

const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ...IMAGE_EXT_TO_MIME, ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2" };
const OUTCOME_PEEK_BYTES = 512;
type HistoryEntryWithOutcome = HistoryEntry & { outcome: Outcome | null };
type HistoryRun = { brief: string | null; output: string; truncated: boolean; totalBytes: number; outcome: Outcome | null };
const HISTORY_LIST_MAX = 200;
export async function listHistory(seatKey: unknown): Promise<HistoryEntryWithOutcome[]> {
  if (typeof seatKey !== "string" || !isSafeSeatId(seatKey)) throw new Error("invalid seat key");
  // The page asks after every run: only this seat's own files are listed and stat-ed, never every log of every seat.
  const files = (await readdir(logsDir)).filter((name) => name.startsWith(`${seatKey}-`));
  const stats = new Map<string, { size: number; mtimeMs: number }>();
  await Promise.all(files.filter((name) => name.endsWith(".log")).map(async (name) => {
    try { const info = await stat(join(logsDir, name)); stats.set(name, { size: info.size, mtimeMs: info.mtimeMs }); } catch { /* file was removed during listing */ }
  }));
  const entries = listSeatRuns(seatKey, files, stats).slice(0, HISTORY_LIST_MAX);
  return Promise.all(entries.map(async (entry) => {
    try { const tail = await readTail(join(logsDir, entry.logFile), OUTCOME_PEEK_BYTES); return { ...entry, outcome: parseOutcome(tail.text) }; }
    catch { return { ...entry, outcome: null }; }
  }));
}
export async function loadHistoryRun(seatKey: unknown, timestamp: unknown, full: boolean): Promise<HistoryRun> {
  if (typeof seatKey !== "string" || !isSafeSeatId(seatKey) || !Number.isSafeInteger(timestamp) || (timestamp as number) < 0) throw new Error("invalid history run");
  const logPath = resolve(logsDir, `${seatKey}-${timestamp}.log`);
  if (!isWithinDir(logPath, resolve(logsDir))) throw new Error("history path escaped logs directory");
  const maxBytes = full ? HISTORY_FULL_MAX_BYTES : undefined;
  const tail = await readTail(logPath, maxBytes);
  let brief: string | null = null;
  try {
    const path = resolve(logsDir, `${seatKey}-${timestamp}.brief.txt`);
    if (!isWithinDir(path, resolve(logsDir))) throw new Error("brief path escaped logs directory");
    brief = await readFile(path, "utf8");
  } catch { /* old logs may not have a sibling brief */ }
  return { brief, output: tail.text, truncated: tail.truncated, totalBytes: tail.totalBytes, outcome: parseOutcome(tail.text) };
}
// A loop from the end: a regex on a long run of dots or spaces can take quadratic time.
function trimDotsAndSpaces(part: string): string {
  let end = part.length;
  while (end > 0 && (part[end - 1] === "." || part[end - 1] === " ")) end--;
  return part.slice(0, end);
}
async function serveStatic(requestPath: string): Promise<{ status: number; body: Buffer | string; type?: string }> {
  let decoded: string;
  try { decoded = decodeURIComponent(requestPath); } catch { return { status: 400, body: "bad path" }; }
  // task-types.ts uses the same device-name rule. HTTP also accepts decoded
  // separators and Windows trailing-dot/space aliases, so check every segment.
  if (decoded.split(/[\\/]/).some((part) => /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(trimDotsAndSpaces(part).split(".")[0].trimEnd()))) {
    return { status: 403, body: "forbidden" };
  }
  if (decoded.includes(":")) return { status: 403, body: "forbidden" };
  const safePath = decoded === "/" ? "/index.html" : decoded;
  const file = resolve(publicDir, `.${safePath}`);
  if (!isWithinDir(file, resolve(publicDir))) return { status: 403, body: "forbidden" };
  try { return { status: 200, body: await readFile(file), type: MIME[extname(file).toLowerCase()] ?? "application/octet-stream" }; }
  catch { return { status: 404, body: "not found" }; }
}
async function readBody(req: import("node:http").IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > limit) throw new Error("request body too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}
export async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try { await dispatchHttpRequest(req, res); }
  catch (error) {
    console.error("HTTP request failed:", describeError(error)
      .replace(/(?:[a-z]:[\\/]+|file:\/\/\/|\/)(?:Users|home)[\\/]+[^\\/\r\n<>"]+/gi, "[user folder]")
      .replace(/\b(?:sk|ghp|github_pat|AIza)[-_]?[a-z0-9_-]{12,}\b|\b[a-f0-9]{32,}\b/gi, "[redacted]")
      .replace(/\bBearer\s+[a-z0-9._~+\/-]+=*/gi, "Bearer [redacted]")
      .replace(/((?:key|token|secret|password|authorization)["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;<>]+)/gi, "$1[redacted]"));
    // Keep a request failure local. An async Node request listener otherwise
    // becomes an unhandled rejection and leaves its response open.
    if (res.destroyed || res.writableEnded) return;
    try {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Request could not be completed.");
    } catch { res.destroy(); }
  }
}
async function dispatchHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // A website must not frame the app (clickjacking on Allow / Bypass), and uploads must never be sniffed into something else.
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const headerRequestId = req.headers["x-request-id"];
  const uploadRequestId = typeof headerRequestId === "string" && isSafeRequestId(headerRequestId) ? headerRequestId : null;
  const uploadPath = (req.url ?? "/").split("?", 1)[0];
  const isUploadRoute = req.method === "POST" && ["/api/paste-image", "/api/paste-file"].includes(uploadPath);
  const refuseUpload = (status: number, message: string): void => {
    // A refused host or origin is not a real upload: it must not write status into state.
    if (isUploadRoute && uploadRequestId) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: message, requestId: uploadRequestId }));
    } else { res.writeHead(status); res.end(message); }
  };
  if (!isAllowedHost(req.headers.host)) { refuseUpload(403, "forbidden host"); return; }
  const bridgeTab = /^\/api\/leader-mcp\/([^/]+)$/.exec(uploadPath)?.[1];
  if (bridgeTab !== undefined) {
    let tabId: string;
    try { tabId = decodeURIComponent(bridgeTab); } catch { res.writeHead(400); res.end("bad tab id"); return; }
    await leaderBridge.handle(req, res, tabId);
    return;
  }
  if (!isAllowedOrigin(req.headers.origin)) { refuseUpload(403, "forbidden origin"); return; }
  // Every write route needs the app key; only GETs (the page itself) stay open so the page can load and read its key.
  if (req.method !== "GET" && req.method !== "HEAD" && !hasValidAppKey(req.headers["x-app-key"])) { refuseUpload(403, "forbidden"); return; }
  let url: URL;
  try { url = new URL(req.url ?? "/", `http://${req.headers.host}`); }
  catch { res.writeHead(400); res.end("bad request target"); return; }
  const beginUpload = (): boolean => {
    if (!uploadRequestId) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "a valid X-Request-Id header is required" }));
      return false;
    }
    settingsService.beginUpload(uploadRequestId);
    return true;
  };
  const endUpload = (status: number, message: string, value?: Record<string, unknown>): void => {
    if (uploadRequestId) settingsService.finishUpload(uploadRequestId, status >= 200 && status < 300, message);
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(status >= 200 && status < 300 ? { ...value, ...(uploadRequestId ? { requestId: uploadRequestId } : {}) } : { error: message, ...(uploadRequestId ? { requestId: uploadRequestId } : {}) }));
  };
  if (req.method === "POST" && url.pathname === "/api/paste-image") {
    if (!beginUpload()) return;
    const mime = req.headers["content-type"]?.split(";")[0].trim() ?? "";
    const extension = IMAGE_MIME_TO_EXT[mime as keyof typeof IMAGE_MIME_TO_EXT];
    if (!extension) { endUpload(415, "unsupported image type"); return; }
    try {
      const body = await readBody(req, IMAGE_MAX_BYTES);
      if (!body.length) { endUpload(400, "image body is empty"); return; }
      if (!imageSignatureMatches(body, mime)) { endUpload(415, "Image bytes do not match the declared image type"); return; }
      const rawName = req.headers["x-file-name"];
      let name: string | undefined;
      try { if (rawName !== undefined) name = attachmentName(decodeURIComponent(String(rawName))); } catch { /* Invalid display metadata does not reject image bytes. */ }
      const imageScratchDir = uploadScratchFolder();
      const path = join(imageScratchDir, `paste-${randomUUID()}.${extension}`);
      await writeFile(path, body, { flag: "wx" });
      endUpload(200, "Image uploaded", { path, ...(name ? { name } : {}) });
    } catch (err) { const message = describeError(err); endUpload(message === "request body too large" ? 413 : 400, message); }
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/paste-file") {
    if (!beginUpload()) return;
    const rawName = req.headers["x-file-name"];
    let filename = "";
    try { filename = typeof rawName === "string" ? decodeURIComponent(rawName) : ""; } catch { /* invalid encoding or metadata is refused below */ }
    const extension = extname(filename).toLowerCase();
    if (!filename || filename.length > 255 || filename !== basename(filename) || /[\\/\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(filename) || filename.split(/[\\/]+/).includes("..") || !FILE_EXTENSIONS.has(extension)) {
      endUpload(415, "unsupported or unsafe file name"); return;
    }
    try {
      const body = await readBody(req, FILE_MAX_BYTES);
      if (!body.length) { endUpload(400, "file body is empty"); return; }
      const storedName = `file-${randomUUID()}${extension}`;
      const fileScratchDir = uploadScratchFolder();
      const path = join(fileScratchDir, storedName);
      await writeFile(path, body, { flag: "wx" });
      endUpload(200, "File uploaded", { path, name: attachmentName(filename.trim().slice(0, 120)) });
    } catch (err) { const message = describeError(err); endUpload(message === "request body too large" ? 413 : 400, message); }
    return;
  }
  // The Memory export is a POST so it needs the app key like every other non-GET route; it only reads.
  if (req.method === "POST" && url.pathname === "/api/memory-export") { await handleMemoryExport(req, res); return; }
  if (req.method === "GET" && url.pathname === "/api/paste-image") {
    const requested = url.searchParams.get("path");
    if (!requested) { res.writeHead(400); res.end("missing image path"); return; }
    const file = resolve(requested); const extension = extname(file).toLowerCase();
    if (!inScratch(file) || !/^paste-[0-9a-f-]+\.(?:png|jpg|webp)$/i.test(basename(file)) || !IMAGE_EXT_TO_MIME[extension]) {
      res.writeHead(403); res.end("forbidden image path"); return;
    }
    try {
      const canonical = realpathSync(file);
      if (!inScratch(canonical)) { res.writeHead(403); res.end("forbidden image path"); return; }
      const image = await readFile(canonical);
      res.writeHead(200, { "Content-Type": IMAGE_EXT_TO_MIME[extension], "Cache-Control": "no-store" }); res.end(image);
    } catch {
      if (!res.headersSent) { res.writeHead(404); res.end("not found"); }
    }
    return;
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/avatar/")) {
    let filename: string;
    try { filename = decodeURIComponent(url.pathname.slice("/api/avatar/".length)); } catch { res.writeHead(400); res.end("bad avatar path"); return; }
    const file = resolve(avatarDir, filename);
    const extension = extname(file).toLowerCase();
    if (filename !== basename(filename) || !/^avatar-[0-9a-f-]{36}\.(?:png|jpg|webp)$/i.test(filename) || !inAvatars(file) || !IMAGE_EXT_TO_MIME[extension]) {
      res.writeHead(403); res.end("forbidden avatar path"); return;
    }
    try {
      const canonical = realpathSync(file);
      if (!inAvatars(canonical)) { res.writeHead(403); res.end("forbidden avatar path"); return; }
      const avatar = await readFile(canonical);
      res.writeHead(200, { "Content-Type": IMAGE_EXT_TO_MIME[extension], "Cache-Control": "no-store" }); res.end(avatar);
    } catch { res.writeHead(404); res.end("not found"); }
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); res.end("method not allowed"); return; }
  const result = await serveStatic(url.pathname);
  res.writeHead(result.status, result.type ? { "Content-Type": result.type } : undefined);
  res.end(req.method === "HEAD" ? undefined : result.body);
}
