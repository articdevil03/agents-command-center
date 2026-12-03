import { exportFiles, excluded } from "../scripts/export-public.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scratchDir } from "./temp-root.ts";

// Drives the real scripts/export-public.mjs against a small throwaway git repo (the real repo's HEAD only turns clean once this pack is committed),
// with a TEST pattern file: the owner's real word list is never read here.
const script = fileURLToPath(new URL("../scripts/export-public.mjs", import.meta.url));
const WORD = "zebracorn";
const NEUTRAL = "Agents Command Center contributors|noreply@users.noreply.github.com|Agents Command Center contributors|noreply@users.noreply.github.com|Initial public release";

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

// A committed repo holding: normal files, a design/ folder and the pattern file itself (both must never be exported, and the planted word in them must not be scanned).
function makeRepo(files: Record<string, string> = {}): string {
  const repo = scratchDir();
  const all: Record<string, string> = {
    "README.md": "# Sample\n",
    "src/app.js": "export const hello = 1;\n",
    "notes/sample.txt": "plain text\n",
    ".packC-map.md": "internal map\n",
    "design/private.txt": `${WORD} lives in design only\n`,
    ".leak-patterns.local": `${WORD}\n`,
    ...files,
  };
  for (const [name, text] of Object.entries(all)) { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); }
  git(repo, "init", "-q");
  git(repo, "add", "-A", "-f");
  git(repo, "commit", "-q", "-m", "fixture");
  return repo;
}

function patternFile(text = `# test list\nzebra.?corn\n`): string {
  const file = join(scratchDir(), "patterns.txt");
  writeFileSync(file, text);
  return file;
}

function run(repo: string, target: string, patterns: string, ...flags: string[]) {
  const result = spawnSync(process.execPath, [script, target, ...flags], { encoding: "utf8", windowsHide: true, env: { ...process.env, CC_EXPORT_SOURCE: repo, CC_EXPORT_PATTERNS: patterns } });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

const newTarget = () => join(scratchDir(), "out");
const names = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && !entry.parentPath.includes(`${join(dir, ".git")}`)).map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll("\\", "/")).sort();

test("a clean export is one commit by the neutral author, without design/, the pattern file or the internal files, and holds the committed content", () => {
  const repo = makeRepo();
  // Uncommitted edits and new files must never leak: the export reads HEAD.
  writeFileSync(join(repo, "src/app.js"), `export const hello = "${WORD}";\n`);
  writeFileSync(join(repo, "untracked.txt"), `${WORD}\n`);
  const target = newTarget();
  const { code, out, err } = run(repo, target, patternFile());
  assert.equal(code, 0, err);
  const tracked = git(repo, "ls-files").split("\n").filter(Boolean);
  const expected = tracked.filter((name) => !name.startsWith("design/") && name !== ".leak-patterns.local" && name !== ".packC-map.md").sort();
  assert.deepEqual(expected, ["README.md", "notes/sample.txt", "src/app.js"], "control: the fixture tracks the files the test assumes");
  assert.deepEqual(names(target), expected, "tracked files minus the exclusions, nothing else");
  assert.equal(existsSync(join(target, "design")), false);
  assert.equal(existsSync(join(target, ".leak-patterns.local")), false);
  assert.equal(readFileSync(join(target, "src/app.js"), "utf8"), "export const hello = 1;\n", "committed content, not the working tree");
  assert.equal(git(target, "rev-list", "--count", "HEAD").trim(), "1");
  assert.equal(git(target, "log", "-1", "--format=%an|%ae|%cn|%ce|%s").trim(), NEUTRAL);
  assert.match(out, new RegExp(`exported ${expected.length} files, commit ${git(target, "rev-parse", "HEAD").trim()}`));
});

test("a personal word in a copied file stops the export: non-zero, file:line and pattern number printed, nothing written, no git", () => {
  const repo = makeRepo({ "src/bad.js": `one\ntwo\nconst name = "ZebraCorn";\n` });
  const target = newTarget();
  const { code, err } = run(repo, target, patternFile());
  assert.notEqual(code, 0);
  assert.match(err, /src\/bad\.js:3: pattern #2$/m, "rule and location survive");
  assert.doesNotMatch(err, /zebra\.\?corn/, "the pattern text itself never reaches the log");
  assert.doesNotMatch(err, /zebracorn/i, "the caught word never reaches the log");
  assert.equal(existsSync(target), false, "nothing was written");
});

test("a personal word in a file NAME stops the export", () => {
  const repo = makeRepo({ [`notes/${WORD}.txt`]: "harmless\n" });
  const target = newTarget();
  const { code, err } = run(repo, target, patternFile());
  assert.notEqual(code, 0);
  assert.match(err, /\(file name\): pattern #2/);
  assert.equal(err.toLowerCase().includes(WORD), false, "the file name carrying the word never reaches the log");
  assert.equal(existsSync(target), false);
});

for (const [label, text, kind, secrets] of [
  // Built from parts so this file itself holds no email address or profile path for the export's own scan to find.
  ["an email address", `contact: person@${"gmail"}.com\n`, "email address", ["person", "gmail"]],
  ["a Windows user-profile path", `path: ${["C:", "Users", "jdoe"].join("\\\\")}\\\\Documents\n`, "Windows user-profile path", ["jdoe"]],
  ["a slash-style user-profile path", `path: ${["", "c", "Users", "jdoe"].join("/")}/Documents\n`, "Windows user-profile path", ["jdoe"]],
  ["a profile folder name with a space", `path: ${["C:", "Users", "example Doe", "x"].join("\\")}\n`, "Windows user-profile path", ["example Doe"]],
  ["a profile folder name with a dollar sign", `path: ${["C:", "Users", "Jane$Doe", "x"].join("\\")}\n`, "Windows user-profile path", ["Jane$Doe"]],
  ["a personal gmail address with noreply in the local part", `contact: jane.noreply@${"gmail"}.com\n`, "email address", ["jane.noreply", "gmail"]],
] as const) {
  test(`the built-in check stops the export on ${label}, with an unrelated test word list`, () => {
    const repo = makeRepo({ "src/leak.js": text });
    const target = newTarget();
    const { code, err } = run(repo, target, patternFile());
    assert.notEqual(code, 0);
    assert.match(err, new RegExp(`src/leak\\.js:1: built-in ${kind}$`, "m"), "rule kind and location survive");
    for (const secret of secrets) assert.equal(err.includes(secret), false, `the detected value never reaches the log: ${label}`);
    assert.equal(existsSync(target), false);
  });
}

test("noreply addresses, example domains and placeholder profile names are not hits", () => {
  const repo = makeRepo({ "src/ok.js": "a noreply@users.noreply.github.com b person@example.com c C:\\\\Users\\\\example\\\\x d C:/Users/runner/work e /c/Users/%USERNAME%/x\n" });
  const { code, err } = run(repo, newTarget(), patternFile());
  assert.equal(code, 0, err);
});

test("a non-empty target, a target inside the repo, a missing pattern file and an empty pattern list are all refused before anything is written", () => {
  const repo = makeRepo();
  const busy = scratchDir();
  writeFileSync(join(busy, "keep.txt"), "mine\n");
  const refusedBusy = run(repo, busy, patternFile());
  assert.equal(refusedBusy.code, 2);
  assert.match(refusedBusy.err, /not empty/);
  assert.deepEqual(readdirSync(busy), ["keep.txt"], "the existing folder is untouched");
  const inside = run(repo, join(repo, "out"), patternFile());
  assert.equal(inside.code, 2);
  assert.match(inside.err, /inside the repo/);
  assert.equal(existsSync(join(repo, "out")), false);
  const missing = run(repo, newTarget(), join(scratchDir(), "nope.txt"));
  assert.equal(missing.code, 2);
  assert.match(missing.err, /pattern file is missing/);
  const target = newTarget();
  const empty = run(repo, target, patternFile("# only a comment\n\n"));
  assert.equal(empty.code, 2);
  assert.match(empty.err, /no patterns/);
  assert.equal(existsSync(target), false);
});

// Built from parts so this file itself holds no email address for the export's own scan to find.
const IZS = `${"i"}@${"izs"}.me`;
test("npm's own glob deprecation text (the one named address, in a lockfile \"deprecated\" value) exports clean", () => {
  const repo = makeRepo({ "package-lock.json": `{\n  "deprecated": "Please update. Support may be purchased by contacting ${IZS}",\n  "x": 1\n}\n` });
  const { code, err } = run(repo, newTarget(), patternFile());
  assert.equal(code, 0, err);
});

for (const [label, file, text] of [
  ["a lockfile author field", "package-lock.json", `{ "author": "${IZS}" }\n`],
  ["a lockfile line after a deprecated line", "package-lock.json", `{ "deprecated": "x",\n  "note": "${IZS}" }\n`],
  ["a different address inside a lockfile deprecated value", "package-lock.json", `{ "deprecated": "write to other@${"izs"}.me" }\n`],
  ["a file that is not the lockfile", "src/deprecated.json", `{ "deprecated": "contact ${IZS}" }\n`],
] as const) {
  test(`the glob deprecation address is still a hit in ${label}`, () => {
    const repo = makeRepo({ [file]: text });
    const target = newTarget();
    const { code, err } = run(repo, target, patternFile());
    assert.notEqual(code, 0);
    assert.match(err, /built-in email address/);
    assert.equal(err.includes(IZS), false, "the detected address never reaches the log");
    assert.equal(existsSync(target), false);
  });
}

test("a personal word in a UTF-16 file (either byte order) stops the export", () => {
  for (const [label, encode] of [["LE", (text: string) => Buffer.from(`﻿${text}`, "utf16le")], ["BE", (text: string) => Buffer.from(`﻿${text}`, "utf16le").swap16()]] as const) {
    const repo = makeRepo();
    writeFileSync(join(repo, "notes/wide.txt"), encode(`line one\nconst name = "${WORD}";\n`));
    git(repo, "add", "-A", "-f");
    git(repo, "commit", "-q", "-m", "wide");
    const target = newTarget();
    const { code, err } = run(repo, target, patternFile());
    assert.notEqual(code, 0, `UTF-16${label}`);
    assert.match(err, /notes\/wide\.txt:2: pattern #2/, `UTF-16${label}`);
    assert.equal(existsSync(target), false);
  }
});

test("a target folder whose name merely starts with two dots, inside the repo, is still inside the repo", () => {
  const repo = makeRepo();
  const inside = run(repo, join(repo, "..public"), patternFile());
  assert.equal(inside.code, 2);
  assert.match(inside.err, /inside the repo/);
  assert.equal(existsSync(join(repo, "..public")), false);
});

test("--working-tree scans and copies the working tree (a new file counts, an uncommitted word is caught) and never runs git", () => {
  const repo = makeRepo();
  writeFileSync(join(repo, "added.txt"), "new and clean\n");
  const clean = newTarget();
  const ok = run(repo, clean, patternFile(), "--working-tree");
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual(names(clean), ["README.md", "added.txt", "notes/sample.txt", "src/app.js"]);
  assert.equal(existsSync(join(clean, ".git")), false, "no git in a working-tree run");
  writeFileSync(join(repo, "src/app.js"), `export const hello = "${WORD}";\n`);
  const bad = newTarget();
  const caught = run(repo, bad, patternFile(), "--working-tree");
  assert.notEqual(caught.code, 0);
  assert.match(caught.err, /src\/app\.js:1: pattern #2/);
  assert.equal(existsSync(bad), false);
});

test("first-run state never exports from committed or working files", () => {
  const repo = makeRepo({ "config/first-run.json": `${WORD} private marker` });
  for (const flags of [[], ["--working-tree"]]) {
    const target = newTarget();
    const result = run(repo, target, patternFile(), ...flags);
    assert.equal(result.code, 0, result.err);
    assert.equal(existsSync(join(target, "config/first-run.json")), false);
  }
});

// Synthetic canaries, built from parts so this file holds no address or profile path for the export's own scan.
const CANARY_MAIL = ["canaryperson", ["canarymail", "com"].join(".")].join("@");
const CANARY_PROFILE = "quixoticcanary";
const CANARY_PATH = ["", "c", "Users", CANARY_PROFILE].join("/");
const CANARY_VALUES = [WORD, "canaryperson", "canarymail", CANARY_PROFILE];
const noLeak = (text: string, label: string) => { for (const value of CANARY_VALUES) assert.equal(text.toLowerCase().includes(value), false, `${label}: ${value} reached the log`); };

test("every hit kind in content AND in file names prints rule and location, never the detected value, in stdout and stderr", () => {
  const content = `one\n${WORD}\n${CANARY_MAIL}\n${CANARY_PATH}/Documents\n`;
  const repo = makeRepo({
    "src/content.js": content,
    [`notes/${WORD}.txt`]: "harmless\n",
    [`notes/${CANARY_MAIL}.txt`]: "harmless\n",
    [`notes${CANARY_PATH}/f.txt`]: "harmless\n",
  });
  const target = newTarget();
  const { code, out, err } = run(repo, target, patternFile());
  assert.equal(code, 1, err);
  const all = out + err;
  noLeak(all, "git export");
  assert.match(all, /src\/content\.js:2: pattern #2$/m);
  assert.match(all, /src\/content\.js:3: built-in email address$/m);
  assert.match(all, /src\/content\.js:4: built-in Windows user-profile path$/m);
  assert.match(all, /<file #\d+, name withheld> \(file name\): pattern #2$/m);
  assert.match(all, /<file #\d+, name withheld> \(file name\): built-in email address$/m);
  assert.match(all, /<file #\d+, name withheld> \(file name\): built-in Windows user-profile path$/m);
  assert.equal(existsSync(target), false, "nothing was written");
  const tree = newTarget();
  const working = run(repo, tree, patternFile(), "--working-tree");
  assert.equal(working.code, 1, working.err);
  noLeak(working.out + working.err, "working tree");
  assert.match(working.out + working.err, /src\/content\.js:2: pattern #2$/m);
  assert.equal(existsSync(tree), false, "nothing was written");
});

test("a UTF-16 file and a binary file report rule and location without the detected values", () => {
  const body = `line one\n${WORD}\n${CANARY_MAIL}\n${CANARY_PATH}/x\n`;
  const repo = makeRepo();
  writeFileSync(join(repo, "notes/le.txt"), Buffer.from(`﻿${body}`, "utf16le"));
  writeFileSync(join(repo, "notes/be.txt"), Buffer.from(`﻿${body}`, "utf16le").swap16());
  writeFileSync(join(repo, "notes/blob.bin"), Buffer.concat([Buffer.from([255, 0, 7]), Buffer.from(`\n${body}`)]));
  git(repo, "add", "-A", "-f");
  git(repo, "commit", "-q", "-m", "wide");
  const target = newTarget();
  const { code, out, err } = run(repo, target, patternFile());
  assert.equal(code, 1, err);
  const all = out + err;
  noLeak(all, "wide and binary");
  for (const file of ["le", "be"]) {
    assert.match(all, new RegExp(`notes/${file}\\.txt:\\d+: pattern #2$`, "m"), file);
    assert.match(all, new RegExp(`notes/${file}\\.txt:\\d+: built-in email address$`, "m"), file);
    assert.match(all, new RegExp(`notes/${file}\\.txt:\\d+: built-in Windows user-profile path$`, "m"), file);
  }
  assert.match(all, /notes\/blob\.bin:\d+: pattern #2$/m);
  assert.equal(existsSync(target), false, "nothing was written");
});

// Audit round 1, finding 6: refusals and unexpected errors of the ordinary export never print a private name either.
test("a committed link, a target folder and an unexpected failure named with the private word print no name, keep the exit code", () => {
  const repo = makeRepo();
  git(repo, "update-index", "--add", "--cacheinfo", `120000,${git(repo, "rev-parse", "HEAD:README.md").trim()},notes/${WORD}.lnk`);
  git(repo, "commit", "-q", "-m", "link");
  const link = run(repo, newTarget(), patternFile());
  assert.equal(link.code, 2, link.err); noLeak(link.out + link.err, "committed link");
  assert.match(link.err, /refusing to export: <file #\d+, name withheld> is not a plain file \(120000\)/);
  const clean = makeRepo();
  const busy = join(scratchDir(), WORD); mkdirSync(busy); writeFileSync(join(busy, "x.txt"), "x");
  const target = run(clean, busy, patternFile());
  assert.equal(target.code, 2, target.err); noLeak(target.out + target.err, "target folder");
  assert.match(target.err, /refusing to export: <target folder #1, name withheld> is not empty/);
  const notRepo = join(scratchDir(), WORD); mkdirSync(notRepo);
  const failed = run(notRepo, newTarget(), patternFile());
  assert.equal(failed.code, 2, failed.err); noLeak(failed.out + failed.err, "unexpected failure");
  assert.match(failed.err, /export stopped: unexpected /);
  assert.match(failed.err, /details withheld/);
});

// Audit round 2, finding 6(b) and (c): the target label uses the full rule (built-in address check too), and an unreadable pattern file prints no raw error.
test("a target folder named with an address and an unreadable pattern file named with the word print no name, keep exit 2 and the rule", () => {
  const clean = makeRepo();
  const busy = join(scratchDir(), CANARY_MAIL); mkdirSync(busy); writeFileSync(join(busy, "x.txt"), "x");
  const target = run(clean, busy, patternFile());
  assert.equal(target.code, 2, target.err); noLeak(target.out + target.err, "target folder address");
  assert.match(target.err, /refusing to export: <target folder #1, name withheld> is not empty/);
  const absent = run(clean, newTarget(), join(scratchDir(), `${WORD}-absent.txt`));
  assert.equal(absent.code, 2, absent.err); noLeak(absent.out + absent.err, "missing pattern file");
  assert.match(absent.err, /the pattern file is missing; nothing is exported unscanned/);
  const unreadable = join(scratchDir(), `${WORD}-list`); mkdirSync(unreadable);
  const bad = run(clean, newTarget(), unreadable);
  assert.equal(bad.code, 2, bad.err); noLeak(bad.out + bad.err, "unreadable pattern file");
  assert.match(bad.err, /the pattern file cannot be read \(EISDIR\); nothing is exported unscanned/);
});

test("real export inventory includes the full updater pack and excludes private output classes", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const files = exportFiles(root, { workingTree: true }).map((file) => file.path);
  assert.ok(files.length > 1000, `real export FOUND ${files.length} files`);
  const listed = new Set(files);
  const candidates = spawnSync("git", ["ls-files", "-z", "-c", "-o", "--exclude-standard"], { cwd: root, encoding: "utf8", windowsHide: true });
  assert.equal(candidates.status, 0, candidates.stderr);
  const folders = ["electron/updates/", "public/updates/", "scripts/update-release/", "scripts/export-public/"];
  for (const folder of folders) {
    const expected = candidates.stdout.split("\0").filter((file) => file.startsWith(folder));
    assert.ok(expected.length > 0, `${folder} sources FOUND`);
    for (const file of expected) assert.ok(listed.has(file), `real export missing ${file}`);
  }
  for (const file of ["server/main/update-shutdown.ts", "build/installer.nsh", "scripts/dist-installer.mjs", "scripts/publish-release.mjs", "scripts/export-public.mjs", "package.json", "package-lock.json", "public/index.html", "public/app/11-settings-render.js", "README.md", "CONTRIBUTING.md"]) assert.ok(listed.has(file), `required export FOUND ${file}`);
  const updateTests = candidates.stdout.split("\0").filter((file) => /^test\/(?:update-|electron-updates)/.test(file));
  assert.ok(updateTests.length >= 6, "all updater test files FOUND");
  for (const file of updateTests) assert.ok(listed.has(file), `updater test exported ${file}`);
  assert.deepEqual(files.filter(excluded), [], "excluded class reached real export inventory");
  for (const file of ["audits/private.md", "dist/installers/latest.yml", "update-cache/pending/update.exe", "pending/update.exe", "proof-output/check.json", "release-proof.json", "automatic-updates.json", "updates.log", ".leak-patterns.local"]) assert.equal(excluded(file), true, `private class FOUND ${file}`);
});

test("real exporter excludes tracked update caches, proofs and audits as well as private patterns", () => {
  const privateFiles = { "audits/private.md": WORD, "update-cache/update.exe": WORD, "proof-output/proof.json": WORD, "release-proof.json": WORD, "automatic-updates.json": WORD, "updates.log": WORD };
  const repo = makeRepo(privateFiles), target = newTarget();
  const result = run(repo, target, patternFile());
  assert.equal(result.code, 0, result.err);
  for (const file of Object.keys(privateFiles)) assert.equal(existsSync(join(target, file)), false, file);
});
