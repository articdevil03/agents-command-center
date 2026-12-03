import { readFileSync, createReadStream, lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";

export const UPDATE_FEED = Object.freeze({ provider: "github", owner: "articdevil03", repo: "agents-command-center", protocol: "https", private: false, channel: "latest" });
export const UPDATE_BUSY = "Your work is still running. The update will wait.";

export function updateEligible(app, runtime = process, smoke = false) {
  if (!app.isPackaged || runtime.platform !== "win32" || smoke) return false;
  if (runtime.env.NODE_TEST_CONTEXT || runtime.env.CC_TEST_FORCE_PACKAGED || runtime.env.PORTABLE_EXECUTABLE_FILE || runtime.env.PORTABLE_EXECUTABLE_DIR || runtime.env.CC_SMOKE_READY_FILE) return false;
  try {
    const folder = dirname(runtime.execPath);
    const marker = join(folder, ".cc-nsis-install.ini");
    if (!lstatSync(marker).isFile() || lstatSync(marker).isSymbolicLink()) return false;
    const bytes = readFileSync(marker);
    const text = (typeof bytes === "string" ? bytes : bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "utf8")).replace(/^\uFEFF/, "");
    const section = /(?:^|\r?\n)\[CommandCenter\]\r?\n([^]*?)(?=\r?\n\[|$)/.exec(text)?.[1];
    const id = /^AppId=(.*)$/m.exec(section ?? "")?.[1].trim();
    const install = /^InstallDir=(.*)$/m.exec(section ?? "")?.[1].trim();
    return id === "com.agents.command-center" && install && realpathSync(resolve(install)).toLowerCase() === realpathSync(folder).toLowerCase();
  } catch { return false; }
}

export function allowedUpdateUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    if (/%2e|%2f|%5c|\\/i.test(value.split(/[?#]/, 1)[0]) || url.pathname.includes("..") || value.includes("/../") || value.includes("/./")) return false;
    if (url.hostname === "github.com") return url.pathname === "/articdevil03/agents-command-center/releases.atom" || url.pathname.startsWith("/articdevil03/agents-command-center/releases/");
    return ["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(url.hostname);
  } catch { return false; }
}

export function configureUpdater(updater, automatic) {
  updater.setFeedURL(UPDATE_FEED);
  updater.channel = "latest";
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.disableWebInstaller = true;
  updater.autoDownload = automatic;
  updater.autoInstallOnAppQuit = false;
  updater.disableDifferentialDownload = true;
  updater.logger = null;
}

export function updateFailure(error) {
  const code = String(error?.code ?? "UNKNOWN");
  const status = error?.statusCode;
  if (status === 429 || status === 403 || /429|403|RATE_LIMIT/.test(code)) return "rate-limited";
  if (status === 404 || /LATEST_VERSION_NOT_FOUND|CHANNEL_FILE_NOT_FOUND/.test(code)) return "metadata-missing";
  if (/SHA|CHECKSUM|INTEGRITY/.test(code)) return "integrity-failed";
  if (/ENOTFOUND|ECONN|ETIMEDOUT|INTERNET|NETWORK/.test(code) || /(?:net::)?ERR_(?:CONNECTION_REFUSED|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED)(?:\b|$)/.test(code + " " + String(error?.message ?? ""))) return "offline";
  return "download-incomplete";
}

export async function verifyInstaller(file, info) {
  if (!file || !info || !/^\d+\.\d+\.\d+$/.test(info.version)) return false;
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    const metadata = info.files?.find((item) => item.url?.endsWith(".exe"));
    if (!metadata || !Number.isSafeInteger(metadata.size) || metadata.size <= 0 || stat.size !== metadata.size) return false;
    if (typeof metadata.sha512 !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(metadata.sha512)) return false;
    const hash = createHash("sha512");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("base64") === metadata.sha512;
  } catch { return false; }
}
