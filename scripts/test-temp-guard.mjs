// Runs a test command with a private temp folder (TEMP, TMP and TMPDIR all point at it), then proves the run left nothing behind in it.
// A leftover is a failure, even when every test passed; the private folder is then removed so nothing piles up. Only the folder this run
// created is removed, never anything outside it. One file: node scripts/test-temp-guard.mjs -- --import ./test/crash-catcher-self.ts --test test/x.test.ts
import { lstatSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { isMain } from "./is-main.mjs";
import { removeWithRetry } from "./mutation-proof.mjs";

// Entries other tools make in the temp folder on their own (Node's compile cache, Chrome's component unpacker and url fetcher): not ours, not a leak.
// Exact shapes only: a look-alike name (node-compile-cache-x, chrome_test_Unpacker_leftover) is a leak.
const FOREIGN_TOOL_ENTRY = [/^node-compile-cache$/, /^chrome_chrome_Unpacker_BeginUnzipping\d+_\d+$/, /^chrome_chrome_url_fetcher_\d+_\d+$/];
export const isForeignToolEntry = (name) => FOREIGN_TOOL_ENTRY.some((pattern) => pattern.test(name));

export function findLeftovers(privateRoot) {
  return readdirSync(privateRoot).filter((name) => !isForeignToolEntry(name)).map((name) => join(privateRoot, name));
}

// A late writer (a child that outlives the test file, a queued write) can create entries after the child exits. Wait until the listing (every path,
// recursively) has been unchanged for `quietMs`, polling every `pollMs`, and never longer than `maxMs`. Returns the final listing and the paths that appeared late.
export const QUIESCENCE = { quietMs: 2000, pollMs: 250, maxMs: 10000 };
function listing(root) {
  const found = [];
  const walk = (dir) => {
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const path = join(dir, name);
      found.push(path);
      try { if (lstatSync(path).isDirectory()) walk(path); } catch { /* gone already */ }
    }
  };
  walk(root);
  return found.sort();
}
export async function waitForQuiescence(root, { quietMs, pollMs, maxMs } = QUIESCENCE) {
  const before = listing(root);
  const start = Date.now();
  let last = before.join("|"), changedAt = start, current = before;
  while (Date.now() - changedAt < quietMs && Date.now() - start < maxMs) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    current = listing(root);
    const joined = current.join("|");
    if (joined !== last) { last = joined; changedAt = Date.now(); }
  }
  const seen = new Set(before);
  return { late: current.filter((path) => !seen.has(path)) };
}

function runChild(args, cwd, privateRoot) {
  const env = { ...process.env, TEMP: privateRoot, TMP: privateRoot, TMPDIR: privateRoot };
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: "inherit", windowsHide: true });
    child.once("error", (error) => { console.error(error.message); done(1); });
    child.once("close", (code) => done(code ?? 1));
  });
}

// Returns the child's own exit code and a second code for the temp check (1 for a leftover or a folder that could not be removed).
export async function runInPrivateTemp(args, cwd, quiescence = QUIESCENCE) {
  const privateRoot = mkdtempSync(join(tmpdir(), "cc-guard-"));
  let code = 1, leakCode = 0;
  try {
    code = await runChild(args, cwd, privateRoot);
    const { late } = await waitForQuiescence(privateRoot, quiescence);
    if (late.length) console.error(`TEST_TEMP_LATE: ${late.length} entr${late.length === 1 ? "y" : "ies"} appeared in the private temp folder after the run ended:\n${late.join("\n")}`);
    const leftovers = findLeftovers(privateRoot);
    if (leftovers.length) {
      leakCode = 1;
      console.error(`TEST_TEMP_LEAK: the run left ${leftovers.length} entr${leftovers.length === 1 ? "y" : "ies"} in its private temp folder:\n${leftovers.join("\n")}`);
    }
  } finally {
    if (!removeWithRetry(privateRoot)) { leakCode = 1; console.error(`TEST_TEMP_RETAINED: could not remove the private temp folder ${privateRoot}`); }
  }
  return { code, leakCode };
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2), at = args.indexOf("--");
  const { code, leakCode } = await runInPrivateTemp(at >= 0 ? args.slice(at + 1) : args, dirname(dirname(fileURLToPath(import.meta.url))));
  process.exitCode = code || leakCode;
}
