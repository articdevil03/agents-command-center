import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname, join, posix, relative, resolve } from "node:path";
import { isMain } from "./is-main.mjs";
import { PROTECTED_LIVE } from "./live-data-guard.mjs";

// The size cap: no file a change touches may be over 400 lines. Changed = differs from CC_LINE_CAP_BASE (default origin/master), plus
// uncommitted and untracked files. `--all` checks every tracked file. `--files a b ...` checks exactly those files and nothing else (no git
// listing; an empty selection is an error). Deleted files are ignored. Nothing is skipped silently.
// When the DEFAULT base (origin/master) does not exist (a fresh repository), it says so and checks every tracked and non-ignored
// untracked file. A base given in CC_LINE_CAP_BASE that does not exist is an error, never a fallback.
// Excluded paths (the live data folders and files of live-data-guard.mjs, design/ and Microsoft/) are never read, in every mode: a listed
// one is reported as skipped, an explicit --files one is reported as refused (it is still never read and does not fail the run). On Windows the match ignores case and trailing dots and spaces.
// An explicit --files name that does not exist is an error; only a deletion that Git listed is skipped.
const CAP = 400;
const SKIPPED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".ico", ".svg", ".woff", ".woff2", ".ttf", ".json"]);
const SKIPPED_FILES = new Set(["public/logos.js"]);
const SKIPPED_FOLDERS = [["scripts/mutations/", "catalogue data"], ["test/fixtures/", "captured vendor output"]];
// The live data list is the guard's own, so a path it protects can never be read here. Entries with no "/" or a file name (settings.json) match exactly.
const LIVE_ROOTS = [...new Set(PROTECTED_LIVE.map((entry) => entry.split("/")[0]))];
const EXCLUDED_FOLDERS = [["microsoft/", "not ours"], ["design/", "private mockups"], ...LIVE_ROOTS.filter((name) => !name.includes(".")).map((name) => [`${name}/`, "live data folder"])];
const EXCLUDED_FILES = LIVE_ROOTS.filter((name) => name.includes(".")).map((name) => [name, "live settings file"]);

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.split(args.includes("-z") ? "\0" : "\n").filter(Boolean);
}

function commitExists(cwd, ref) {
  return spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd, windowsHide: true }).status === 0;
}

export function skipReason(file) {
  if (SKIPPED_EXTENSIONS.has(extname(file).toLowerCase())) return "binary, art or json";
  if (SKIPPED_FILES.has(file)) return "one-line data";
  return SKIPPED_FOLDERS.find(([folder]) => file.startsWith(folder))?.[1];
}

// A path inside Microsoft/, design/ or a live data folder (root-relative), or a live settings file: it is never read, whatever mode listed it.
export function excludedReason(file, insensitive = process.platform === "win32") {
  let path = posix.normalize(String(file).replaceAll("\\", "/")).replace(/^(?:\.\/)+/, "");
  if (insensitive) path = path.split("/").map((part) => part.replace(/[. ]+$/, "")).join("/").toLowerCase();
  return EXCLUDED_FOLDERS.find(([folder]) => path.startsWith(folder))?.[1] ?? EXCLUDED_FILES.find(([name]) => path === name)?.[1];
}

// Line count = number of "\n", plus 1 when the text is not empty and does not end with "\n" (what `wc -l` shows for a file ending in a newline).
export function countLines(text) {
  const breaks = text.split("\n").length - 1;
  return text === "" || text.endsWith("\n") ? breaks : breaks + 1;
}

// Checks root-relative files. `read(file)` returns the text and is called for a file only after it passed the excluded-path check.
// explicit: the files were named by the caller (--files), so a missing one and an excluded one are errors, not quiet skips.
export function checkFiles(files, read, log = console.log, { explicit = false } = {}) {
  const over = [];
  let checked = 0;
  for (const file of files) {
    const excluded = excludedReason(file);
    if (excluded) { log(`skipped ${file} (${excluded}${explicit ? "; named with --files, refused, never read" : ""})`); continue; }
    let text;
    try { text = read(file); } catch (error) {
      if (error.code === "ENOENT" && explicit) throw new Error(`file not found: ${file}`);
      if (error.code === "ENOENT") continue; // deleted
      throw new Error(`Cannot read ${file}: ${error.message}`);
    }
    const reason = skipReason(file);
    if (reason) { log(`skipped ${file} (${reason})`); continue; }
    const lines = countLines(text);
    checked++;
    log(`${lines} ${file}`);
    if (lines > CAP) over.push(`${file} (${lines})`);
  }
  return { checked, over };
}

// The files named after `--files`, up to the next option, as root-relative paths. A path outside the repository is an error.
export function selectedFiles(root, argv, cwd = process.cwd()) {
  const start = argv.indexOf("--files");
  const rest = start < 0 ? [] : argv.slice(start + 1), stop = rest.findIndex((name) => name.startsWith("--"));
  const names = stop < 0 ? rest : rest.slice(0, stop);
  if (!names.length) throw new Error("--files needs at least one file, for example: node scripts/line-cap.mjs --files server/main/a.ts public/app/b.js");
  return [...new Set(names.map((name) => {
    const path = relative(root, resolve(cwd, name)).replaceAll("\\", "/");
    if (!path || path === ".." || path.startsWith("../") || /^[a-zA-Z]:/.test(path)) throw new Error(`${name} is not inside the repository`);
    return path;
  }))].sort();
}

if (isMain(import.meta.url)) {
  const root = git(process.cwd(), "rev-parse", "--show-toplevel")[0];
  let files;
  if (process.argv.includes("--files")) {
    try { files = selectedFiles(root, process.argv); } catch (error) { console.error(error.message); process.exit(1); }
  } else {
    const explicitBase = process.env.CC_LINE_CAP_BASE;
    const base = explicitBase || "origin/master";
    if (explicitBase && !commitExists(root, explicitBase)) {
      console.error(`CC_LINE_CAP_BASE ${explicitBase} is not a commit in this repository`);
      process.exit(1);
    }
    const everyFile = () => git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
    const noBase = !process.argv.includes("--all") && !explicitBase && !commitExists(root, base);
    if (noBase) console.log(`${base} not found: no comparison base, checking every tracked and untracked file`);
    files = process.argv.includes("--all")
      ? git(root, "ls-files", "-z")
      : noBase
        ? [...new Set(everyFile())].sort()
        : [...new Set([
            ...git(root, "diff", "--name-only", "-z", "--no-renames", base),
            ...git(root, "diff", "--name-only", "-z", "--no-renames"),
            ...git(root, "ls-files", "-z", "--others", "--exclude-standard"),
          ])].sort();
  }
  let result;
  try { result = checkFiles(files, (file) => readFileSync(join(root, file), "utf8"), console.log, { explicit: process.argv.includes("--files") }); } catch (error) { console.error(error.message); process.exit(1); }
  console.log(`${result.checked} files checked, ${result.over.length} over ${CAP} lines`);
  if (result.over.length) { console.log(`OVER ${CAP}: ${result.over.join(", ")}`); process.exit(1); }
}
