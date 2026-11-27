import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "./temp-root.ts";
import { createMemoryStore } from "../server/memory/store.ts";
import { MAX_NOTE_BYTES } from "../server/memory/schema.ts";

const fresh = (io = {}) => { const root = scratchDir("cc-mm-store-"); return { root, store: createMemoryStore(root, { io }), file: (id: string) => join(root, "config", "memory", `tab-${id}.json`) }; };
const note = (title: string, body: string) => ({ title, body });
const add = (store: ReturnType<typeof createMemoryStore>, tab: string, n: number, body = "x") => { for (let i = 0; i < n; i++) store.addNote(tab, store.currentRevision(tab), note(`n${i}`, body)); };
const bytes = (path: string) => readFileSync(path);

test("MM store: reading an empty or missing collection never writes a file", () => {
  const { root, store } = fresh();
  const result = store.read("alpha-dev");
  assert.ok(result.available && !result.exists && result.memory.revision === 0 && result.memory.notes.length === 0);
  assert.deepEqual(store.listTabs(), []);
  assert.equal(store.exists("alpha-dev"), false);
  assert.equal(store.touched("alpha-dev"), false);
  assert.equal(existsSync(join(root, "config")), false, "no config folder was created by reading");
});

test("MM store: notes persist across a restart with line breaks and Unicode byte for byte, and the revision rises by one per change", () => {
  const { root, store, file } = fresh();
  const body = "# Title\r\nline two\n\ttabbed ☃ \u{1F600} é́ 中文\n";
  let memory = store.addNote("alpha-dev", 0, note("Café ☃", body));
  assert.equal(memory.revision, 1);
  const id = memory.notes[0].id;
  memory = store.editNote("alpha-dev", 1, id, note("Café ☃", body + "more"));
  assert.equal(memory.revision, 2);
  memory = store.setEnabled("alpha-dev", 2, false);
  assert.equal(memory.revision, 3);
  memory = store.deleteNote("alpha-dev", 3, id);
  assert.equal(memory.revision, 4, "each successful write adds exactly one to the revision");
  store.addNote("alpha-dev", 4, note("again", body));
  const restarted = createMemoryStore(root).read("alpha-dev");
  assert.ok(restarted.available);
  if (restarted.available) { assert.equal(restarted.memory.notes[0].body, body); assert.equal(restarted.memory.notes[0].title, "again"); assert.equal(restarted.memory.revision, 5); assert.equal(restarted.memory.enabled, false); }
  assert.ok(bytes(file("alpha-dev")).length > 0);
});

test("MM store: a stale expected revision is refused and the previous bytes stay", () => {
  const { store, file } = fresh();
  store.addNote("alpha-dev", 0, note("a", "one"));
  const before = bytes(file("alpha-dev"));
  for (const run of [() => store.addNote("alpha-dev", 0, note("b", "two")), () => store.setEnabled("alpha-dev", 0, false), () => store.deleteNote("alpha-dev", 7, "x")]) assert.throws(run, /changed since you opened|Unknown|no longer/);
  assert.deepEqual(bytes(file("alpha-dev")), before);
  assert.throws(() => store.addNote("alpha-dev", -1 as number, note("b", "two")), /whole number/);
  assert.throws(() => store.addNote("alpha-dev", "1" as unknown as number, note("b", "two")), /whole number/);
});

test("MM store: per-note, combined and count limits refuse and leave the bytes unchanged", () => {
  const { store, file } = fresh();
  store.addNote("tab-a", 0, note("t".repeat(80), "é".repeat(MAX_NOTE_BYTES / 2)));
  const base = bytes(file("tab-a"));
  assert.throws(() => store.addNote("tab-a", 1, note("t".repeat(81), "x")), /at most 80/);
  assert.throws(() => store.addNote("tab-a", 1, note("ok", "é".repeat(MAX_NOTE_BYTES / 2 + 1))), /at most 8192 bytes/, "limit counts bytes, not characters");
  assert.deepEqual(bytes(file("tab-a")), base);
  const second = fresh();
  for (let i = 0; i < 8; i++) second.store.addNote("tab-b", i, note(`n${i}`, "x".repeat(MAX_NOTE_BYTES)));
  const full = bytes(second.file("tab-b"));
  assert.throws(() => second.store.addNote("tab-b", 8, note("one more", "x")), /65536 bytes together/, "64 KiB combined limit");
  assert.deepEqual(bytes(second.file("tab-b")), full);
  const third = fresh();
  add(third.store, "tab-c", 20);
  const twenty = bytes(third.file("tab-c"));
  assert.throws(() => third.store.addNote("tab-c", 20, note("21st", "x")), /at most 20 notes/);
  assert.deepEqual(bytes(third.file("tab-c")), twenty);
});

test("MM store: control characters, lone surrogates, multi-line titles and unknown fields are refused", () => {
  const { store } = fresh();
  for (const bad of ["a\u0000b", "a\u001bb", "a\u007fb", "a\ud800b", "   "]) assert.throws(() => store.addNote("alpha-dev", 0, note("t", bad)), /control character|invalid character|cannot be empty/);
  for (const title of ["two\nlines", "a\tb", "x\u0000", "", "  "]) assert.throws(() => store.addNote("alpha-dev", 0, note(title, "x")), /single line|control|empty/);
  assert.throws(() => store.addNote("alpha-dev", 0, { title: "t", body: "x", id: "mine" }), /exactly a title and text/);
  assert.throws(() => store.addNote("alpha-dev", 0, { title: "t" }), /exactly a title and text/);
  assert.throws(() => store.addNote("../evil", 0, note("t", "x")), /Unknown tab/);
  assert.doesNotThrow(() => store.addNote("alpha-dev", 0, note("fine", "tab\there\r\nand\nbreaks")));
});

test("MM store: ids are made by the server, never repeat, and a file that repeats one is unavailable", () => {
  const { store, file } = fresh();
  add(store, "alpha-dev", 5);
  const read = store.read("alpha-dev");
  assert.ok(read.available);
  if (!read.available) return;
  assert.equal(new Set(read.memory.notes.map((item) => item.id)).size, 5);
  assert.ok(read.memory.notes.every((item) => /^[0-9a-f-]{36}$/.test(item.id)));
  const duplicated = JSON.parse(readFileSync(file("alpha-dev"), "utf8"));
  duplicated.notes[1].id = duplicated.notes[0].id;
  writeFileSync(file("alpha-dev"), JSON.stringify(duplicated));
  const again = store.read("alpha-dev");
  assert.ok(!again.available && /repeats a note id/.test(again.reason));
});

test("MM store: a corrupt, future-version or oversized file is unavailable and never replaced by defaults", () => {
  const { root, store, file } = fresh();
  mkdirSync(join(root, "config", "memory"), { recursive: true });
  for (const [name, content, reason] of [["alpha-dev", "{not json", /unavailable/], ["beta-dev", JSON.stringify({ schemaVersion: 2 }), /newer version/], ["gamma-dev", JSON.stringify({ schemaVersion: 1, revision: 1 }), /malformed/], ["delta-dev", "x".repeat(300_000), /larger than/]] as const) {
    writeFileSync(file(name), content);
    const before = bytes(file(name)), read = store.read(name);
    assert.ok(!read.available && reason.test(read.reason), `${name}: ${JSON.stringify(read)}`);
    assert.throws(() => store.addNote(name, 0, note("t", "x")), reason);
    assert.throws(() => store.setEnabled(name, 0, false), reason);
    assert.deepEqual(bytes(file(name)), before, `${name} keeps its exact bytes`);
    assert.equal(store.touched(name), true, "an unreadable file counts as touched");
    assert.equal(store.exists(name), true);
  }
});

test("MM store: an exhausted revision counter refuses the write", () => {
  const { root, store, file } = fresh();
  store.addNote("alpha-dev", 0, note("a", "x"));
  const memory = JSON.parse(readFileSync(file("alpha-dev"), "utf8"));
  memory.revision = Number.MAX_SAFE_INTEGER;
  writeFileSync(file("alpha-dev"), JSON.stringify(memory));
  const before = bytes(file("alpha-dev"));
  assert.throws(() => store.setEnabled("alpha-dev", Number.MAX_SAFE_INTEGER, false), /counter is used up/);
  assert.deepEqual(bytes(file("alpha-dev")), before);
  assert.ok(root);
});

test("MM store: listTabs reports every tab with memory, including one that is no longer in the workspace, and flags an unreadable one", () => {
  const { root, store, file } = fresh();
  store.addNote("kept-tab", 0, note("a", "x")); store.addNote("removed-tab", 0, note("b", "y")); store.setEnabled("removed-tab", 1, false);
  writeFileSync(file("broken-tab"), "nope");
  writeFileSync(join(root, "config", "memory", "readme.txt"), "ignored");
  const rows = store.listTabs();
  assert.deepEqual(rows.map((row) => row.tabId), ["broken-tab", "kept-tab", "removed-tab"]);
  assert.equal(rows.find((row) => row.tabId === "broken-tab")!.available, false);
  const removed = rows.find((row) => row.tabId === "removed-tab")!;
  assert.ok(removed.available && removed.enabled === false && removed.noteCount === 1 && removed.revision === 2);
});

test("MM files: a write that fails halfway leaves the previous bytes and no temp file; a successful one leaves no temp file", () => {
  let failNext = false;
  const { root, store, file } = fresh({ writeFileSync: (descriptor: number, data: string | Buffer) => { if (failNext) { writeFileSync(descriptor, String(data).slice(0, 10)); throw new Error("disk full"); } writeFileSync(descriptor, data); } });
  store.addNote("alpha-dev", 0, note("a", "first"));
  const before = bytes(file("alpha-dev"));
  failNext = true;
  assert.throws(() => store.addNote("alpha-dev", 1, note("b", "second")), /disk full/);
  failNext = false;
  assert.deepEqual(bytes(file("alpha-dev")), before, "the failed write never touched the real file");
  assert.deepEqual(readdirSync(join(root, "config", "memory")), ["tab-alpha-dev.json"], "the owned temp file is removed after the failure");
  store.addNote("alpha-dev", 1, note("b", "second"));
  assert.deepEqual(readdirSync(join(root, "config", "memory")), ["tab-alpha-dev.json"]);
});

test("MM files: traversal, a linked folder, a linked leaf and a hard-linked leaf are refused before any read or write", (t) => {
  const { root, store, file } = fresh();
  store.addNote("alpha-dev", 0, note("a", "x"));
  assert.throws(() => store.files.read(join(root, "..", "outside.json"), 100), /escapes/);
  assert.throws(() => store.files.write(join(root, "config", "..", "..", "outside.json"), "x"), /escapes/);
  // A hard link to the note file is a second name for the same bytes.
  const hard = join(root, "config", "memory", "tab-hard-tab.json");
  linkSync(file("alpha-dev"), hard);
  assert.ok(!store.read("hard-tab").available && /hard link/.test((store.read("hard-tab") as { reason: string }).reason));
  assert.throws(() => store.setEnabled("hard-tab", 1, false), /hard link/);
  assert.ok(!store.read("alpha-dev").available, "the original is also a two-name file now, so it is refused too");
  unlinkSync(hard);
  assert.ok(store.read("alpha-dev").available);
  // A junction standing in for the memory folder.
  const target = scratchDir("cc-mm-target-"), moved = join(root, "config", "memory-real");
  const memoryDir = join(root, "config", "memory");
  mkdirSync(moved); unlinkSync(file("alpha-dev")); rmdirSync(memoryDir);
  try { symlinkSync(target, memoryDir, "junction"); } catch { t.skip("this machine cannot create a junction"); return; }
  assert.throws(() => store.addNote("alpha-dev", 0, note("a", "x")), /Linked owned paths|escapes/);
  assert.deepEqual(readdirSync(target), [], "nothing was written through the link");
  rmdirSync(memoryDir); rmdirSync(moved);
});
