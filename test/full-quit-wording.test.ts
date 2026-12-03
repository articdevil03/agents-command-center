import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { FULL_QUIT_HINT } from "../server/full-quit-hint.ts";

// Closing the desktop window only hides Command Center to the tray, so no message may tell a user to close, restart or reopen the app
// to recover unless it also names the tray (desktop) or the browser/server (browser). The scan reads the real files, no hand-picked list.
const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const FOLDERS: [string, string][] = [["server", ".ts"], ["public", ".js"], ["electron", ".js"]];
const RESTART = [/install (?:the )?update.*restart/i, /restart(?:ing|s)? (?:the app|command center)\b/i, /the app restarts/i, /close and re-?open/i, /close command center and open/i, /re-?open (?:command center|the (?:current )?local launch link)/i, /open command center again/i, /restart it\b/i, /restart required/i, /needs? a restart/i, /quit and (?:start|open|reopen)\b/i, /start (?:it|command center) again/i, /turn it off and on/i];
const NAMES_WAY = /\b(?:quit|exit)\b[^.!?\n]*\btray\b|\btray\b[^.!?\n]*\b(?:quit|exit)\b|\b(?:restart|stop and start) (?:the |your )?server\b/i;

// Each entry: file, a needle that must be inside the offending line, and why it is allowed. Every entry must be FOUND by the scan.
const ALLOWED: { file: string; needle: string; reason: string; exact?: boolean }[] = [
  { file: "public/updates/ui.js", needle: 'if (ready()) section.append(element("small", "Choose Update now to restart Command Center."));', exact: true, reason: "this exact message names the real Update now action" },
  { file: "public/app/09-needs-you-stopping.js", needle: "can start it again", reason: "relaunching a stopped crew seat, not restarting Command Center" },
  { file: "public/app/02a-connection.js", needle: "Reopen the current local launch link", reason: "browser tab text about a launch link, not about the desktop window" },
  { file: "public/app/06a-tab-status.js", needle: "Reopen the cu", reason: "browser tab text about a launch link, not about the desktop window" },
];

function sourceFiles(): string[] {
  const found: string[] = [];
  const visit = (dir: string, extension: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path, extension);
      else if (entry.isFile() && entry.name.endsWith(extension)) found.push(relative(root, path).replaceAll("\\", "/"));
    }
  };
  for (const [folder, extension] of FOLDERS) visit(join(root, folder), extension);
  return found.sort();
}

// Lines that tell the user to restart or reopen without naming the tray or the browser. Comment-only lines are not user-facing.
export function offendingLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => !/^\s*\/\//.test(line) && RESTART.some((pattern) => pattern.test(line)) && !NAMES_WAY.test(line));
}

test("no message tells a desktop user to restart or reopen without naming the tray or the browser", () => {
  const files = sourceFiles();
  assert.ok(files.length > 100, `the scan found ${files.length} files: an empty scan checks nothing`);
  for (const must of ["server/full-quit-hint.ts", "public/first-run/cli-help.js", "electron/tray.js", "server/config.ts", "public/updates/ui.js", "electron/updates/controller.js"]) assert.ok(files.includes(must), `${must} FOUND by the scan`);
  const used = new Set<number>();
  const unexplained: string[] = [];
  for (const file of files) for (const line of offendingLines(readFileSync(join(root, file), "utf8"))) {
    const index = ALLOWED.findIndex((entry) => entry.file === file && (entry.exact ? line.trim() === entry.needle : line.includes(entry.needle)));
    if (index === -1) unexplained.push(`${file}: ${line.trim().slice(0, 200)}`); else used.add(index);
  }
  assert.deepEqual(unexplained, [], "every restart or reopen message must name the tray or the browser, or be allowed above with a reason");
  assert.deepEqual(ALLOWED.filter((_, index) => !used.has(index)).map((entry) => `${entry.file}: ${entry.needle}`), [], "every allow-list entry must be FOUND");
});

test("the scan itself: an old message is caught, the shared hint and the tray wording are not", () => {
  assert.equal(offendingLines('stillMissing: "Still says Not found? Close and reopen Command Center once, then press Check again.",').length, 1);
  assert.equal(offendingLines('throw new Error("Restart the app to try again.");').length, 1);
  assert.equal(offendingLines("throw new Error(`Try restarting the app.`);").length, 1);
  assert.equal(offendingLines(`notice = "${FULL_QUIT_HINT}"`).length, 0);
  assert.equal(offendingLines("stillMissing: \"Choose Quit from the tray icon, then open Command Center again.\",").length, 0);
  for (const phrase of ["restart it", "restart required", "needs a restart", "need a restart", "quit and start", "quit and open", "quit and reopen", "start it again", "start command center again", "turn it off and on"]) {
    assert.equal(offendingLines(`message = "${phrase}"`).length, 1, phrase);
    assert.equal(offendingLines(`message = "Use a browser. ${phrase}"`).length, 1, `unrelated browser: ${phrase}`);
  }
  assert.equal(offendingLines('message = "Restart it. Browser: restart the server."').length, 0);
  assert.equal(offendingLines("// Close and reopen Command Center (a comment)").length, 0);
  assert.equal(offendingLines('message = "Choose Update now to restart Command Center."').length, 1, "the action alone grants no blanket exception; the scan allow-list names the exact source message");
  assert.equal(offendingLines('message = "Update ready. Restart the app."').length, 1);
});
