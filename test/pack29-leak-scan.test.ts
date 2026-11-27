import { scratchDir } from "./temp-root.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, symlinkSync, unlinkSync, rmdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { FORBIDDEN_PACKAGED_ENTRIES, MIN_PACKAGED_FILES, loadReviewedFiles, scanFiles } from "../scripts/export-public/scan.mjs";
import { removeOwnedTree } from "../scripts/dist-installer.mjs";

// Synthetic words and addresses only. Never use the owner's private list in tests.
const word = "quartzplatypus";
const script = resolve("scripts/export-public.mjs");
function fixture(count = MIN_PACKAGED_FILES) {
  const temp = scratchDir("cc-p29-leak-");
  const app = join(temp, "app"), patterns = join(temp, "patterns");
  mkdirSync(app);
  writeFileSync(patterns, word + "\n");
  const reviewed = join(temp, "reviewed.json");
  writeFileSync(reviewed, JSON.stringify({ version: 1, files: [] }));
  const put = (name: string, text: string | Buffer) => {
    mkdirSync(dirname(join(app, name)), { recursive: true });
    writeFileSync(join(app, name), text);
  };
  for (let n = 0; n < count; n++) put(`node_modules/filler/${n}.js`, "clean\n");
  const run = (folder = app, list = patterns, flags = ["--scan-packaged"]) => {
    const result = spawnSync(process.execPath, [script, ...flags, folder], {
      encoding: "utf8", windowsHide: true, timeout: 20000,
      env: { ...process.env, CC_EXPORT_PATTERNS: list, CC_EXPORT_REVIEWED: reviewed },
    });
    return { code: result.status, out: result.stdout + result.stderr };
  };
  return { temp, app, patterns, reviewed, put, run };
}

const reviewedEntry = (path: string, bytes: string | Buffer) => ({
  package: "synthetic-test-package", version: "1.0.0", path,
  sha256: createHash("sha256").update(bytes).digest("hex"), reason: "Synthetic test bytes reviewed.",
});

test("reviewed dependency requires matching bytes and reports absent and changed files", () => {
  const f = fixture();
  const path = "node_modules/x/blob.bin";
  try {
    f.put(path, word);
    assert.equal(f.run().code, 1, "unlisted dependency is scanned");
    writeFileSync(f.reviewed, JSON.stringify({ version: 1, files: [reviewedEntry(path, word)] }));
    const clean = f.run();
    assert.equal(clean.code, 0, clean.out);
    assert.match(clean.out, /reviewed third-party files exempt from the word scan: 1 of 1/);
    // One extra byte keeps the synthetic word intact but invalidates its checksum.
    f.put(path, word + "!");
    const changed = f.run();
    assert.equal(changed.code, 1, changed.out);
    assert.ok(changed.out.includes(`reviewed file changed, scanning it normally: ${path}`), changed.out);
    assert.match(changed.out, /exempt from the word scan: 0 of 1/);
    assert.ok(changed.out.includes(`${path}:1:`), changed.out);
    unlinkSync(join(f.app, path));
    const absent = f.run();
    assert.equal(absent.code, 0, absent.out);
    assert.ok(absent.out.includes(`reviewed entry not present: ${path}`), absent.out);
  } finally { removeOwnedTree(f.temp); }
});

test("reviewed checksum exempts the dependency name too, but never a normal export", () => {
  const f = fixture();
  const path = `node_modules/x/${word}.bin`;
  try {
    f.put(path, "clean");
    assert.equal(f.run().code, 1);
    writeFileSync(f.reviewed, JSON.stringify({ version: 1, files: [reviewedEntry(path, "clean")] }));
    assert.equal(f.run().code, 0);
    const hits = scanFiles([{ path, bytes: Buffer.from("clean") }], [{ line: 1, regex: new RegExp(word) }], { reviewedFile: f.reviewed });
    assert.equal(hits.size, 1, "non-packaged name scan does not use allowlist");
    unlinkSync(f.reviewed);
    assert.equal(scanFiles([], [], { reviewedFile: f.reviewed }).size, 0, "normal export never loads allowlist");
  } finally { removeOwnedTree(f.temp); }
});

test("own files remain scanned and cannot be added to the reviewed allowlist", () => {
  const f = fixture();
  const path = "server/x.js";
  try {
    f.put(path, word);
    assert.equal(f.run().code, 1, "own file is scanned");
    writeFileSync(f.reviewed, JSON.stringify({ version: 1, files: [reviewedEntry(path, word)] }));
    const result = f.run();
    assert.equal(result.code, 2, result.out);
    assert.match(result.out, /allowlist is missing or malformed/);
  } finally { removeOwnedTree(f.temp); }
});

test("missing or malformed reviewed allowlists fail closed with exit 2", () => {
  const f = fixture();
  const entry = reviewedEntry("node_modules/x/blob.bin", word);
  const invalid = [
    "{", { version: 2, files: [] }, { version: 1, files: [entry, entry] },
    { version: 1, files: [{ ...entry, sha256: "bad" }] },
    { version: 1, files: [{ ...entry, extra: true }] }, { version: 1, files: [], extra: true },
    ...["package", "version", "reason"].map((key) => ({ version: 1, files: [{ ...entry, [key]: " " }] })),
    ...["other/x", "node_modules/../server/x.js", "node_modules//x", "node_modules/x\\blob.bin"].map((path) => ({ version: 1, files: [{ ...entry, path }] })),
  ];
  try {
    for (const data of invalid) {
      writeFileSync(f.reviewed, typeof data === "string" ? data : JSON.stringify(data));
      const result = f.run();
      assert.equal(result.code, 2, result.out);
      assert.match(result.out, /allowlist is missing or malformed/);
    }
    unlinkSync(f.reviewed);
    const missing = f.run();
    assert.equal(missing.code, 2, missing.out);
    assert.match(missing.out, /CC_EXPORT_REVIEWED file is missing/);
  } finally { removeOwnedTree(f.temp); }
});

test("committed reviewed allowlist validates all four dependency entries", () => {
  let entries;
  assert.doesNotThrow(() => { entries = loadReviewedFiles(); });
  assert.equal(entries.length, 4);
  for (const entry of entries) {
    assert.ok(entry.path.startsWith("node_modules/"), entry.path);
    assert.match(entry.sha256, /^[a-f0-9]{64}$/i);
  }
});

test("packaged scan reports actual file/byte counts and clean exit", () => {
  const f = fixture();
  try {
    const result = f.run();
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, new RegExp(`packaged scan: ${MIN_PACKAGED_FILES} files, ${MIN_PACKAGED_FILES * 6} bytes; node_modules: ${MIN_PACKAGED_FILES} files, ${MIN_PACKAGED_FILES * 6} bytes`));
  } finally { removeOwnedTree(f.temp); }
});

for (const name of ["server/app.js", "node_modules/x/index.js", `public/${word}.txt`]) {
  test(`private patterns cover bytes and names: ${name}`, () => {
    const f = fixture();
    try {
      f.put(name, `clean\n${word}\n`);
      const result = f.run();
      assert.equal(result.code, 1, result.out);
      const shown = name.includes(word) ? "<file #\\d+, name withheld>" : name.replaceAll(".", "\\.");
      assert.match(result.out, new RegExp(`${shown}:2: pattern #1$`, "m"), result.out);
      if (name.includes(word)) assert.match(result.out, /<file #\d+, name withheld> \(file name\): pattern #1$/m);
      assert.equal(result.out.includes(word), false, "the detected word never reaches the log");
    } finally { removeOwnedTree(f.temp); }
  });
}

for (const [label, content] of [
  ["email", `author@${"mailhost"}.com`],
  ["profile", ["C:", "Users", "Jane Doe", "Documents"].join("\\")],
]) {
  test(`built-in ${label} exemption is exactly top-level node_modules`, () => {
    const f = fixture();
    try {
      f.put("node_modules/x/package.json", content);
      assert.equal(f.run().code, 0);
      for (const own of ["package.json", "server/app.js", "other/file.txt", "nested/node_modules/x.js", "node_modules-extra/x.js"]) {
        f.put(own, content);
        const result = f.run();
        assert.equal(result.code, 1, result.out);
        assert.ok(result.out.includes(`${own}:1: built-in`), result.out);
        for (const secret of ["author", "mailhost", "Jane Doe"]) assert.equal(result.out.includes(secret), false, `${label}: ${secret} reached the log`);
        f.put(own, "clean");
      }
    } finally { removeOwnedTree(f.temp); }
  });
}

test("every forbidden entry is refused, including nested config and private-list paths", () => {
  const seen = [];
  assert.equal(FORBIDDEN_PACKAGED_ENTRIES.length, 20, "control: full forbidden inventory found");
  for (const entry of FORBIDDEN_PACKAGED_ENTRIES) {
    const f = fixture();
    try {
      const names = entry.includes("/") || entry.startsWith(".") ? [entry, `node_modules/x/${entry}`] : [entry];
      for (const name of names) {
        if (entry.includes("/") || entry.startsWith(".")) f.put(name, "private");
        else mkdirSync(join(f.app, name));
        const result = f.run();
        assert.equal(result.code, 2, result.out);
        assert.ok(result.out.includes(`forbidden entry ${name}`), result.out);
        if (entry.includes("/") || entry.startsWith(".")) unlinkSync(join(f.app, name));
        else rmdirSync(join(f.app, name));
      }
      seen.push(entry);
    } finally { removeOwnedTree(f.temp); }
  }
  assert.deepEqual(seen, FORBIDDEN_PACKAGED_ENTRIES);
});

test("missing and empty lists, missing or incomplete folders and bad usage refuse with exit 2", () => {
  const f = fixture(0);
  try {
    const check = (result: ReturnType<typeof f.run>, message: RegExp) => {
      assert.equal(result.code, 2, result.out);
      assert.match(result.out, message);
      assert.doesNotMatch(result.out, /0 hits/);
    };
    check(f.run(f.app, join(f.temp, "missing-list")), /pattern file is missing/);
    writeFileSync(f.patterns, "# empty\n");
    check(f.run(), /no patterns/);
    writeFileSync(f.patterns, word);
    check(f.run(join(f.temp, "absent")), /folder is missing/);
    check(f.run(), /only 0 files; minimum/);
    f.put("one.txt", "clean");
    check(f.run(), /only 1 files; minimum/);
    check(f.run(f.app, f.patterns, ["--bogus"]), /usage:/);
    check(f.run(f.app, f.patterns, ["--scan-packaged", "--working-tree"]), /usage:/);
  } finally { removeOwnedTree(f.temp); }
});

test("UTF-16 both byte orders and binary bytes are scanned in dependencies", () => {
  for (const bytes of [Buffer.from(`first\n${word}`, "utf16le"), Buffer.from(`first\n${word}`, "utf16le").swap16(), Buffer.concat([Buffer.from([255, 0, 7]), Buffer.from(`\n${word}`)])]) {
    const f = fixture();
    try {
      f.put("node_modules/x/data.bin", bytes);
      const result = f.run();
      assert.equal(result.code, 1, result.out);
      assert.match(result.out, /node_modules\/x\/data.bin:2: pattern #1$/m);
      assert.equal(result.out.includes(word), false, "the detected word never reaches the log");
    } finally { removeOwnedTree(f.temp); }
  }
});

test("links are refused without following them", (t) => {
  const f = fixture();
  const link = join(f.app, "linked");
  let linked = false;
  try {
    try { symlinkSync(f.temp, link, "junction"); linked = true; }
    catch (error) {
      if (["EPERM", "EACCES"].includes(error.code)) { t.skip("link creation requires privileges here"); return; }
      throw error;
    }
    const result = f.run();
    assert.equal(result.code, 2, result.out);
    assert.match(result.out, /linked is a link/);
  } finally { if (linked) unlinkSync(link); removeOwnedTree(f.temp); }
});


test("explicit missing reviewed list refuses both packaged and ordinary exports", () => {
  const f = fixture();
  try {
    unlinkSync(f.reviewed);
    for (const flags of [["--scan-packaged"], ["--working-tree"], []]) {
      const result = f.run(f.app, f.patterns, flags);
      assert.equal(result.code, 2, result.out);
      assert.match(result.out, /CC_EXPORT_REVIEWED file is missing/);
    }
    assert.throws(() => loadReviewedFiles(f.reviewed), /allowlist is missing or malformed/);
  } finally { removeOwnedTree(f.temp); }
});

// Synthetic canaries, built from parts so this file holds no address or profile path for the export's own scan.
const canaryMail = ["canaryperson", ["canarymail", "com"].join(".")].join("@");
const canaryName = "quixoticcanary";
const canaryProfile = ["C:", "Users", canaryName].join("\\");
const canaryValues = [word, "canaryperson", "canarymail", canaryName];
const noLeak = (text: string, label: string) => { for (const value of canaryValues) assert.equal(text.toLowerCase().includes(value), false, `${label}: ${value} reached the log`); };

test("packaged scan prints rule and location for every hit kind in content and names, never the detected values", () => {
  const f = fixture();
  try {
    f.put("server/content.js", `one\n${word}\n${canaryMail}\n${canaryProfile}\\Documents\n`);
    f.put(`server/${word}.txt`, "harmless");
    f.put(`server/${canaryMail}.txt`, "harmless");
    f.put(`server/c/Users/${canaryName}/f.txt`, "harmless");
    const result = f.run();
    assert.equal(result.code, 1, result.out);
    noLeak(result.out, "packaged");
    assert.match(result.out, /server\/content\.js:2: pattern #1$/m);
    assert.match(result.out, /server\/content\.js:3: built-in email address$/m);
    assert.match(result.out, /server\/content\.js:4: built-in Windows user-profile path$/m);
    assert.match(result.out, /<file #\d+, name withheld> \(file name\): pattern #1$/m);
    assert.match(result.out, /<file #\d+, name withheld> \(file name\): built-in email address$/m);
    assert.match(result.out, /<file #\d+, name withheld> \(file name\): built-in Windows user-profile path$/m);
  } finally { removeOwnedTree(f.temp); }
});

test("UTF-16 both orders and binary files report rule and location without the detected values, in the packaged scan", () => {
  const body = `first\n${word}\n${canaryMail}\n${canaryProfile}\\x\n`;
  for (const bytes of [Buffer.from(body, "utf16le"), Buffer.from(body, "utf16le").swap16(), Buffer.concat([Buffer.from([255, 0, 7]), Buffer.from("\n" + body)])]) {
    const f = fixture();
    try {
      f.put("server/data.bin", bytes);
      const result = f.run();
      assert.equal(result.code, 1, result.out);
      noLeak(result.out, "wide or binary");
      assert.match(result.out, /server\/data\.bin:\d+: pattern #1$/m);
      assert.match(result.out, /server\/data\.bin:\d+: built-in email address$/m);
      assert.match(result.out, /server\/data\.bin:\d+: built-in Windows user-profile path$/m);
    } finally { removeOwnedTree(f.temp); }
  }
});

test("reviewed-file reports never print a dependency name that carries a detected value", () => {
  const f = fixture();
  const path = `node_modules/x/${word}.bin`;
  const ghost = `node_modules/y/${word}-gone.bin`;
  try {
    f.put(path, "clean");
    writeFileSync(f.reviewed, JSON.stringify({ version: 1, files: [reviewedEntry(path, "clean"), reviewedEntry(ghost, "x")] }));
    f.put(path, "clean!");
    const result = f.run();
    assert.equal(result.code, 1, result.out);
    noLeak(result.out, "reviewed reports");
    assert.match(result.out, /reviewed file changed, scanning it normally: <file #\d+, name withheld>$/m);
    assert.match(result.out, /reviewed entry not present: <reviewed entry #2, name withheld>$/m);
  } finally { removeOwnedTree(f.temp); }
});

// Audit round 1, finding 6: EVERY refusal and error that names a file prints the safe label when the name is itself a hit.
const noWord = (text: string, label: string) => assert.equal(text.toLowerCase().includes(word), false, `${label}: the private word reached the log`);

test("a config file, a forbidden entry and a plain-file refusal named with the private word print the withheld label, rule and exit 2", () => {
  const f = fixture();
  try {
    f.put(`config/${word}.json`, "x");
    const config = f.run();
    assert.equal(config.code, 2, config.out); noWord(config.out, "config file");
    assert.match(config.out, /private packaged entry: forbidden entry <file #\d+, name withheld> \(config seed allow-list\)/);
    unlinkSync(join(f.app, "config", `${word}.json`));
    f.put(`node_modules/${word}/.leak-patterns.local`, "x");
    const forbidden = f.run();
    assert.equal(forbidden.code, 2, forbidden.out); noWord(forbidden.out, "forbidden entry");
    assert.match(forbidden.out, /refusing packaged scan: forbidden entry <file #\d+, name withheld>/);
    unlinkSync(join(f.app, "node_modules", word, ".leak-patterns.local")); rmdirSync(join(f.app, "node_modules", word));
    assert.equal(f.run().code, 0, "control: with the entries removed the payload is clean");
    f.put("config/.gitkeep", ""); f.put("config/safe-name.json", "x");
    const plain = f.run();
    assert.equal(plain.code, 2, plain.out);
    assert.ok(plain.out.includes("forbidden entry config/safe-name.json"), "an ordinary safe name still prints as it is");
  } finally { removeOwnedTree(f.temp); }
});

test("a link named with the private word is refused without its name", (t) => {
  const f = fixture();
  const link = join(f.app, `${word}-link`);
  let linked = false;
  try {
    try { symlinkSync(f.temp, link, "junction"); linked = true; }
    catch (error) {
      if (["EPERM", "EACCES"].includes(error.code)) { t.skip("link creation requires privileges here"); return; }
      throw error;
    }
    const result = f.run();
    assert.equal(result.code, 2, result.out); noWord(result.out, "link");
    assert.match(result.out, /refusing packaged scan: <file #\d+, name withheld> is a link/);
  } finally { if (linked) unlinkSync(link); removeOwnedTree(f.temp); }
});

test("a raw filesystem error on a private-named path prints its code and the safe label, never the raw message", { skip: process.platform !== "win32" }, (t) => {
  const f = fixture();
  const path = `node_modules/x/${word}.js`, full = join(f.app, path);
  const icacls = (...args: string[]) => spawnSync("icacls", [full, ...args], { encoding: "utf8", windowsHide: true });
  const who = spawnSync("whoami", { encoding: "utf8", windowsHide: true }).stdout.trim();
  let denied = false;
  try {
    f.put(path, "clean");
    denied = Boolean(who) && icacls("/deny", `${who}:(R)`).status === 0;
    if (!denied) { t.skip("cannot deny read here"); return; }
    const result = f.run();
    assert.equal(result.code, 2, result.out); noWord(result.out, "filesystem error");
    assert.match(result.out, /refusing packaged scan: filesystem error E(?:ACCES|PERM) on <file #\d+, name withheld>/);
  } finally { if (denied) icacls("/remove:d", who); removeOwnedTree(f.temp); }
});

// Audit round 2, finding 6(b): an unreadable pattern file prints its error code and a fixed label, never the raw message or a path holding a private word.
test("an unreadable pattern file (named with the private word) prints its code and no name, keeps exit 2, in stdout and stderr", () => {
  const f = fixture();
  try {
    const unreadable = join(f.temp, `${word}-list`);
    mkdirSync(unreadable); // reading a folder as a file fails with EISDIR
    const result = f.run(f.app, unreadable);
    assert.equal(result.code, 2, result.out);
    noLeak(result.out, "unreadable pattern file");
    assert.match(result.out, /the pattern file cannot be read \(EISDIR\); nothing is exported unscanned/);
    assert.doesNotMatch(result.out, /0 hits/);
  } finally { removeOwnedTree(f.temp); }
});
