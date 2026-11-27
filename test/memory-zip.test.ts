import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import unzipper from "unzipper";
import { ZIP_MAX_BYTES, ZIP_MAX_ENTRIES, assertSafeEntryName, buildZip, crc32, crc32Table } from "../server/memory/zip.ts";

const WHEN = new Date(Date.UTC(2026, 10, 26, 13, 45, 30));
const file = (name: string, text: string | Buffer) => ({ name, data: Buffer.isBuffer(text) ? text : Buffer.from(text, "utf8") });
// Independent reader: the installed unzipper parses the central directory, not this writer's own bookkeeping.
async function extract(zip: Buffer) {
  const directory = await unzipper.Open.buffer(zip);
  return Promise.all(directory.files.map(async (entry: any) => ({ path: entry.path as string, body: (await entry.buffer()) as Buffer, crc: entry.crc32 as number, size: entry.uncompressedSize as number, packed: entry.compressedSize as number, method: entry.compressionMethod as number, unicode: entry.isUnicode as boolean, when: entry.lastModifiedDateTime as Date })));
}

test("MM zip: independent extraction returns every name and body exactly, with CRC, sizes and header fields consistent", async () => {
  const names = ["plain.md", "Café ☃.md", "emoji \u{1F600} note.md", "中文/笔记.md", "tab-a/Latest handover.md"];
  const bodies = ["héllo\r\nline two\n", "☃ \u{1F600}\n\ttabbed", "x".repeat(70_000), "# 标题\n", ""];
  const zip = buildZip(names.map((name, i) => file(name, bodies[i])), WHEN);
  const got = await extract(zip);
  assert.equal(got.length, names.length, "every entry was found");
  got.forEach((entry, i) => {
    assert.equal(entry.path, names[i]);
    assert.equal(entry.body.toString("utf8"), bodies[i], `body of ${names[i]}`);
    assert.equal(entry.crc, crc32Table(Buffer.from(bodies[i], "utf8")), `CRC of ${names[i]} matches an independent table computation`);
    assert.equal(entry.size, Buffer.byteLength(bodies[i], "utf8"));
    assert.equal(entry.packed, entry.size, "store only: packed size equals size");
    assert.equal(entry.method, 0);
    assert.equal(entry.unicode, true, "UTF-8 name flag is set");
    assert.equal(entry.when.getUTCFullYear(), 2026); assert.equal(entry.when.getUTCMonth(), 10); assert.equal(entry.when.getUTCDate(), 26);
    assert.equal(entry.when.getUTCSeconds(), 30);
  });
  // Headers: end record counts and the central directory offset land exactly on the central signature.
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), names.length);
  assert.equal(zip.readUInt32LE(zip.readUInt32LE(end + 16)), 0x02014b50, "central directory offset is exact");
  assert.equal(zip.readUInt32LE(end + 12) + zip.readUInt32LE(end + 16) + 22, zip.length, "directory size plus offset plus end record is the whole file");
  // Each central entry's local-header offset points at a local signature that agrees on CRC and size.
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < names.length; i++) {
    const local = zip.readUInt32LE(at + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    assert.equal(zip.readUInt32LE(local + 14), zip.readUInt32LE(at + 16), "local and central CRC agree");
    assert.equal(zip.readUInt32LE(local + 22), zip.readUInt32LE(at + 24), "local and central size agree");
    at += 46 + zip.readUInt16LE(at + 28);
  }
});

test("MM zip: raw header walk (no reader library): each central CRC is the CRC of its body and each offset lands on its own local header", () => {
  const bodies = ["alpha", "beta ☃", "gamma"];
  const zip = buildZip(bodies.map((body, i) => file(`n${i}.md`, body)), WHEN);
  let at = zip.readUInt32LE(zip.length - 22 + 16), expectedOffset = 0;
  bodies.forEach((body, i) => {
    const data = Buffer.from(body, "utf8"), nameLength = `n${i}.md`.length;
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    assert.equal(zip.readUInt32LE(at + 16), crc32Table(data), `central CRC of ${i}`);
    assert.equal(zip.readUInt32LE(at + 42), expectedOffset, `offset of ${i} is exactly where it was written`);
    assert.equal(zip.readUInt32LE(expectedOffset), 0x04034b50);
    assert.equal(zip.readUInt32LE(expectedOffset + 14), crc32Table(data), `local CRC of ${i}`);
    assert.equal(zip.subarray(expectedOffset + 30 + nameLength, expectedOffset + 30 + nameLength + data.length).toString("utf8"), body);
    expectedOffset += 30 + nameLength + data.length;
    at += 46 + nameLength;
  });
});

test("MM zip: an empty list is a valid empty archive", async () => {
  const zip = buildZip([], WHEN);
  assert.equal(zip.length, 22);
  assert.equal((await extract(zip)).length, 0);
});

test("MM zip: both CRC paths agree with the known vector and with each other, and either one builds a readable zip", async () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  assert.equal(crc32Table(Buffer.from("123456789")), 0xcbf43926);
  const data = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 31 + 7) & 0xff));
  assert.equal(crc32(data), crc32Table(data));
  assert.equal(crc32(Buffer.alloc(0)), 0);
  const viaTable = buildZip([file("a.md", data)], WHEN, { crc: crc32Table });
  assert.deepEqual(viaTable, buildZip([file("a.md", data)], WHEN));
  assert.deepEqual((await extract(viaTable))[0].body, data);
});

test("MM zip: a wrong CRC or offset is visible to the independent reader (the check that catches a corrupted writer)", async () => {
  const good = await extract(buildZip([file("a.md", "alpha"), file("b.md", "beta")], WHEN));
  assert.equal(good[1].crc, crc32Table(Buffer.from("beta")));
  // A writer that stamps a wrong CRC is detected by comparing against the independent computation.
  const wrong = await extract(buildZip([file("a.md", "alpha")], WHEN, { crc: () => 1 }));
  assert.notEqual(wrong[0].crc, crc32Table(Buffer.from("alpha")), "this is the corruption the exact-CRC assertion above would flag");
});

test("MM zip: unsafe entry names are refused whole, never written", () => {
  for (const bad of ["../x.md", "a/../x.md", "/abs.md", "C:/x.md", "c:x.md", "a\\b.md", "con\u0000.md", "a//b.md", "trail.", "trail ./x.md", "", ".", "x/./y.md", "a\nb.md", "\u202etxt.md"]) {
    assert.throws(() => assertSafeEntryName(bad), /not safe/, JSON.stringify(bad));
    assert.throws(() => buildZip([file("ok.md", "a"), file(bad, "b")], WHEN), /not safe/, `buildZip refuses ${JSON.stringify(bad)}`);
  }
  assert.doesNotThrow(() => assertSafeEntryName("tab-a/Café ☃ (2).md"));
});

test("MM zip: names that differ only in case are refused (extraction on Windows would merge them)", () => {
  assert.throws(() => buildZip([file("Note.md", "a"), file("note.MD", "b")], WHEN), /same name/);
});

test("MM zip: more than 4,096 entries is refused whole; exactly 4,096 is fine", async () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => file(`n${i}.md`, "x"));
  assert.throws(() => buildZip(many(ZIP_MAX_ENTRIES + 1), WHEN), /more than 4096 files/);
  const ok = buildZip(many(ZIP_MAX_ENTRIES), WHEN);
  assert.equal(ok.readUInt16LE(ok.length - 22 + 10), ZIP_MAX_ENTRIES);
  assert.equal((await extract(ok)).length, ZIP_MAX_ENTRIES);
});

test("MM zip: an archive over 16 MiB is refused whole before any buffer is built; just under is fine", () => {
  const big = Buffer.alloc(ZIP_MAX_BYTES - 200, 65);
  assert.throws(() => buildZip([file("big.md", big), file("more.md", Buffer.alloc(400, 66))], WHEN), /larger than 16 MiB/);
  const fits = buildZip([file("big.md", Buffer.alloc(ZIP_MAX_BYTES - 30 - 6 - 46 - 6 - 22, 65))], WHEN);
  assert.equal(fits.length, ZIP_MAX_BYTES, "the cap is on the whole archive and is inclusive");
  assert.throws(() => buildZip([file("big.md", Buffer.alloc(ZIP_MAX_BYTES - 30 - 6 - 46 - 6 - 22 + 1, 65))], WHEN), /larger than 16 MiB/);
});
