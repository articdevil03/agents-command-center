import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scratchDir } from "./temp-root.ts";
import { checkFiles, excludedReason } from "../scripts/line-cap.mjs";
import { PROTECTED_LIVE } from "../scripts/live-data-guard.mjs";

// F22: an explicit --files name that does not exist fails. F23: the exclusion list is checked before any read, on every path spelling,
// in every mode, and it is the live-data guard's own list.
const script = fileURLToPath(new URL("../scripts/line-cap.mjs", import.meta.url));
function repoWith(files: Record<string, string>): string {
  const repo = scratchDir();
  const git = (...args: string[]) => assert.equal(spawnSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, windowsHide: true }).status, 0, args.join(" "));
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); }
  git("init", "-q"); git("add", "-A"); git("commit", "-q", "-m", "base");
  return repo;
}
const cli = (repo: string, ...args: string[]) => { const r = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: "utf8", windowsHide: true, env: { ...process.env, CC_LINE_CAP_BASE: "HEAD" } }); return { code: r.status, out: r.stdout + r.stderr }; };

test("MM fix2 F22: --files naming a file that does not exist fails with file not found; a Git-listed deletion is still skipped", () => {
  const repo = repoWith({ "src/ok.ts": "x\n", "src/gone.ts": "x\n" });
  const missing = cli(repo, "--files", "src/ok.ts", "src/nope.ts");
  assert.equal(missing.code, 1, missing.out);
  assert.match(missing.out, /file not found: src\/nope\.ts/);
  assert.doesNotMatch(missing.out, /files checked/, "a failed selection reports no success line");
  assert.equal(cli(repo, "--files", "src/ok.ts").code, 0, "control: existing files pass");
  spawnSync("git", ["rm", "-q", "src/gone.ts"], { cwd: repo, windowsHide: true });
  assert.equal(cli(repo).code, 0, "a deletion Git listed is quietly skipped");
  const read: string[] = [];
  assert.throws(() => checkFiles(["a.ts", "b.ts"], (file: string) => { read.push(file); throw Object.assign(new Error("x"), { code: "ENOENT" }); }, () => {}, { explicit: true }), /file not found: a\.ts/);
  assert.doesNotThrow(() => checkFiles(["a.ts"], () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); }, () => {}));
});

test("MM fix2 F23: mixed-case, dotted, dot-segment and settings.json paths are excluded before any read, and the reader is never called", () => {
  const spellings = ["microsoft/x.ts", "Microsoft/x.ts", ["MICROSOFT", "x.ts"].join(String.fromCharCode(92)), "Config/x.ts", "CONFIG/memory/x.ts", "config./x.ts", "config /x.ts", "./config/x.ts", "src/../config/x.ts", "settings.json", "Settings.JSON", "design/mock.html", "Design/mock.html",
    "chats/x.ts", "Logs/x.ts", "backups/x.ts", "Avatars/x.ts", "scratch/x.ts", "Tasks/x.ts", "executions/x.ts"];
  const read: string[] = [], log: string[] = [];
  for (const explicit of [false, true]) {
    checkFiles([...spellings, "src/ok.ts"], (file: string) => { read.push(file); return "x\n"; }, (line: string) => log.push(line), { explicit });
  }
  assert.deepEqual([...new Set(read)], ["src/ok.ts"], `only the ordinary file was ever read: ${read.join(", ")}`);
  for (const name of spellings) assert.ok(log.some((line) => line.startsWith(`skipped ${name} (`)), `${name} reported as skipped`);
  assert.ok(log.some((line) => /named with --files, refused, never read/.test(line)), "an explicit one says it was refused");
  for (const ok of ["src/config/a.ts", "configure/a.ts", "public/settings.json.md", "src/design/a.ts"]) assert.equal(excludedReason(ok), undefined, `${ok} is an ordinary path`);
  assert.equal(excludedReason("Microsoft/x.ts", false), undefined, "case matters when the platform is case sensitive");
  assert.ok(excludedReason("microsoft/x.ts", false));
});

test("MM fix2 F23: every path the live-data guard protects is excluded here too (one list, walked from the real one)", () => {
  assert.ok(PROTECTED_LIVE.length >= 10, "FOUND the guard's list");
  for (const entry of PROTECTED_LIVE) assert.ok(excludedReason(entry === "settings.json" ? entry : `${entry}/x.ts`), `${entry} is excluded`);
});

test("MM fix2 F23: through the real CLI, an explicit live or settings file is never read, in every mode", () => {
  const repo = repoWith({ "src/ok.ts": "x\n" });
  writeFileSync(join(repo, "settings.json"), "x\n".repeat(900)); mkdirSync(join(repo, "Config"), { recursive: true }); writeFileSync(join(repo, "Config", "big.ts"), "x\n".repeat(900));
  mkdirSync(join(repo, "design")); writeFileSync(join(repo, "design", "big.ts"), "x\n".repeat(900));
  assert.equal(spawnSync("git", ["add", "-A"], { cwd: repo, windowsHide: true }).status, 0); // --all lists tracked files, so these must be tracked
  for (const args of [["--files", "settings.json", "Config/big.ts", "design/big.ts", "src/ok.ts"], [], ["--all"]]) {
    const result = cli(repo, ...args);
    assert.equal(result.code, 0, `${args.join(" ")}: ${result.out}`);
    assert.doesNotMatch(result.out, /^900 /m, "no 900-line count: the file was not read");
    assert.match(result.out, /skipped (settings\.json|Config[/]big\.ts|design[/]big\.ts) \(/);
  }
});
