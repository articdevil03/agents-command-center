// --scan-packaged <dir>: reads every file and name, including binaries and node_modules.
// Private patterns apply everywhere except checksum-reviewed dependencies. Built-ins skip top-level node_modules/.
// Refuses private config/list entries at any depth, top-level data folders, links, and fewer than 50 files.
// Prints total and node_modules file/byte counts. Never copies or runs git in this mode.
// Builds the shareable copy: `npm run export:public -- <targetDir>` copies the committed files into a new folder, scans every one for the
// owner's personal words (a local list, never exported) plus generic personal-data checks, and only on a clean scan makes a fresh
// single-commit repo there. Any hit prints file:line and stops with nothing written and no git run.
//   --working-tree  proof only: copies and scans the working tree (tracked + new, not ignored) instead of HEAD, and runs no git in the target.
// Test-only env: CC_EXPORT_SOURCE (repo to export, default this one), CC_EXPORT_PATTERNS (pattern file, default <repo>/.leak-patterns.local).
// CC_EXPORT_REVIEWED selects a synthetic reviewed allowlist for packaged-scan tests only.
import { isMain } from "./is-main.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PATTERN_FILE_NAME, loadPatterns, scanFiles, packagedFiles, safeName } from "./export-public/scan.mjs";

const AUTHOR = "Agents Command Center contributors";
const EMAIL = "noreply@users.noreply.github.com";
// Never exported: the design workspace, the private word list, and internal-only files (each named, with its reason).
const EXCLUDE_PREFIXES = ["design/", "backups/", "tasks/", "executions/", "execution-logs/", "audits/", "dist/", "update-cache/", "pending/", "proof-output/", ".review-logs/"];
const EXCLUDE_FILES = new Set([
  PATTERN_FILE_NAME, "automatic-updates.json", "updates.log", "release-proof.json",
  "config/first-run.json", "config/setups.json", "config/fixed-crew-recovery.json", "config/acp-clis.json",
  ".packC-map.md", // an internal pack state map, only meaningful to the build process that wrote it
]);


export const excluded = (path) => EXCLUDE_FILES.has(path) || EXCLUDE_PREFIXES.some((prefix) => path.startsWith(prefix));

// Shared by the actual exporter and its read-only completeness test.
export function exportFiles(sourceRoot, { workingTree = false, patterns = [] } = {}) {
  const git = (cwd, args) => execFileSync("git", args, { cwd, maxBuffer: 1 << 30, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const list = (args) => git(sourceRoot, args).toString("utf8").split("\0").filter(Boolean);
  const fail = (code, message) => { throw Object.assign(new Error(message), { exitCode: code }); };
  const ignored = new Set(list(["ls-files", "-z", "-c", "-i", "--exclude-standard"]));
  const files = []; // { path, bytes }
  if (workingTree) {
    for (const path of new Set(list(["ls-files", "-z", "-c", "-o", "--exclude-standard"]))) {
      const full = join(sourceRoot, path);
      if (excluded(path) || ignored.has(path) || !existsSync(full)) continue;
      if (lstatSync(full).isSymbolicLink()) fail(2, `refusing to export: ${safeName(path, files.length, patterns)} is a link`);
      files.push({ path, bytes: readFileSync(full) });
    }
  } else {
    for (const entry of list(["ls-tree", "-r", "-z", "HEAD"])) {
      const [meta, path] = entry.split("\t");
      if (excluded(path) || ignored.has(path)) continue;
      if (!meta.startsWith("100")) fail(2, `refusing to export: ${safeName(path, files.length, patterns)} is not a plain file (${meta.split(" ")[0]})`);
      files.push({ path, bytes: git(sourceRoot, ["show", `HEAD:${path}`]) });
    }
  }

  return files;
}

function exportPublic() {
  const fail = (code, message) => { console.error(message); process.exit(code); };
  const args = process.argv.slice(2);
  const workingTree = args.includes("--working-tree");
  const packaged = args.includes("--scan-packaged");
  const positional = args.filter((arg) => !arg.startsWith("--"));
  if ((workingTree && packaged) || positional.length !== 1 || args.some((arg) => arg.startsWith("--") && arg !== "--working-tree" && arg !== "--scan-packaged")) fail(2, "usage: node scripts/export-public.mjs <targetDir> [--working-tree]");
  const sourceRoot = resolve(process.env.CC_EXPORT_SOURCE ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
  const patternFile = resolve(process.env.CC_EXPORT_PATTERNS ?? join(sourceRoot, PATTERN_FILE_NAME));
  const target = resolve(positional[0]);
  if (process.env.CC_EXPORT_REVIEWED !== undefined && !existsSync(process.env.CC_EXPORT_REVIEWED)) fail(2, "CC_EXPORT_REVIEWED file is missing");

  const git = (cwd, gitArgs, options = {}) => execFileSync("git", gitArgs, { cwd, maxBuffer: 1 << 30, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], ...options });

  // ---- the word list: never exports unscanned ----
  let patterns = [];
  // A raw error text (a filesystem or Git failure) can name a private file, so only its code and a safe label are printed, never the message.
  const unexpected = (error) => `export stopped: unexpected ${error?.code ?? error?.name ?? "error"}${error?.path ? ` on ${safeName(String(error.path), 0, patterns, "path")}` : ""} (details withheld, a raw message can name a private file)`;
  process.on("uncaughtException", (error) => fail(error?.exitCode ?? 2, error?.exitCode ? error.message : unexpected(error)));
  try { patterns = loadPatterns(patternFile); }
  catch (error) { const refusal = error?.exitCode; fail(refusal ?? 2, refusal ? error.message : unexpected(error)); }
  // The full label rule (private words plus the built-in address and profile-path checks), like every other printed path.
  const shownTarget = safeName(target, 0, patterns, "target folder");
  if (packaged) {
    try {
      const payload = packagedFiles(target, patterns);
      const hits = scanFiles(payload, patterns, { packaged: true, reviewedFile: process.env.CC_EXPORT_REVIEWED });
      const modules = payload.filter((file) => file.path.startsWith("node_modules/"));
      const bytes = (files) => files.reduce((n, file) => n + file.bytes.length, 0);
      console.log(`packaged scan: ${payload.length} files, ${bytes(payload)} bytes; node_modules: ${modules.length} files, ${bytes(modules)} bytes`);
      if (hits.size) { console.error([...hits].join("\n")); fail(1, `packaged scan stopped: ${hits.size} hit(s); nothing was written`); }
      console.log("packaged scan clean: 0 hits");
      process.exit(0);
    } catch (error) { fail(error.exitCode ?? 2, error.exitCode ? error.message : unexpected(error)); }
  }

  // ---- the target: new or empty, outside the repo, not a link ----
  function existingAncestor(path) { let dir = path; while (!existsSync(dir)) dir = dirname(dir); return dir; }
  {
    const resolved = join(realpathSync(existingAncestor(target)), relative(existingAncestor(target), target));
    const inside = relative(realpathSync(sourceRoot), resolved);
    if (inside === "" || (inside.split(/[\\/]/)[0] !== ".." && !isAbsolute(inside))) fail(2, `refusing to export: ${shownTarget} is inside the repo`);
    if (existsSync(target)) {
      if (lstatSync(target).isSymbolicLink()) fail(2, `refusing to export: ${shownTarget} is a link`);
      if (!lstatSync(target).isDirectory()) fail(2, `refusing to export: ${shownTarget} is not a folder`);
      if (readdirSync(target).length > 0) fail(2, `refusing to export: ${shownTarget} is not empty`);
    }
  }

  // ---- what is exported ----
  const files = exportFiles(sourceRoot, { workingTree, patterns });

  // ---- the scan: every byte and every name; a hit stops everything ----
  const hits = scanFiles(files, patterns);
  if (hits.size > 0) {
    console.error([...hits].join("\n"));
    fail(1, `export stopped: ${hits.size} hit(s) in ${files.length} files; nothing was written`);
  }

  // ---- copy ----
  for (const { path, bytes } of files) {
    const out = join(target, ...path.split("/"));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, bytes);
  }
  mkdirSync(target, { recursive: true });
  if (workingTree) {
    console.log(`working-tree scan clean: 0 hits, ${files.length} files copied to ${shownTarget} (no git run)`);
    process.exit(0);
  }

  // ---- one fresh commit with a neutral author, never touching the global git config ----
  const identity = { GIT_AUTHOR_NAME: AUTHOR, GIT_AUTHOR_EMAIL: EMAIL, GIT_COMMITTER_NAME: AUTHOR, GIT_COMMITTER_EMAIL: EMAIL };
  const run = (gitArgs) => git(target, ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...gitArgs], { env: { ...process.env, ...identity } });
  run(["init", "-q", "--initial-branch=main"]);
  run(["add", "-A", "-f"]);
  run(["commit", "-q", "-m", "Initial public release"]);
  const tracked = run(["ls-files", "-z"]).toString("utf8").split("\0").filter(Boolean).length;
  if (tracked !== files.length) fail(1, `export stopped: the new repo holds ${tracked} files but ${files.length} were copied`);
  console.log(`exported ${tracked} files, commit ${run(["rev-parse", "HEAD"]).toString("utf8").trim()}, in ${shownTarget}`);
}

if (isMain(import.meta.url)) exportPublic();
