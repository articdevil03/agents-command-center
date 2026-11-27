// A tiny store-only ZIP writer for the Memory export. No compression, no zip64, no new dependency: every size and offset fits in 32 bits
// because the whole archive is capped (4,096 entries, 16 MiB). Over the cap the archive is refused whole, never cut short.
import zlib from "node:zlib";

export const ZIP_MAX_ENTRIES = 4096;
export const ZIP_MAX_BYTES = 16 * 1024 * 1024;
export type ZipEntry = { name: string; data: Buffer };
export type Crc32 = (data: Buffer) => number;

// Table implementation, used when this Node has no zlib.crc32 (and checked against it in tests).
const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  return table;
})();
export const crc32Table: Crc32 = (data) => {
  let crc = 0xffffffff;
  for (const byte of data) crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};
const nativeCrc = (zlib as unknown as { crc32?: (data: Buffer) => number }).crc32;
export const crc32: Crc32 = typeof nativeCrc === "function" ? (data) => nativeCrc(data) >>> 0 : crc32Table;

/** Windows device names, which cannot be file or folder names, with or without an extension. */
export const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;
const CONTROL = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/;
/** An entry name is relative, uses "/" only, and has no traversal, drive letter, control character or empty part. */
export function assertSafeEntryName(name: string): void {
  const parts = typeof name === "string" ? name.split("/") : [];
  const bad = typeof name !== "string" || !name || !name.isWellFormed() || Buffer.byteLength(name, "utf8") > 1000 || CONTROL.test(name) || name.includes("\\") || name.includes(":")
    || parts.some((part) => !part || part === "." || part === ".." || /[. ]$/.test(part) || RESERVED_NAME.test(part.split(".")[0].trimEnd()));
  if (bad) throw new Error("The export has a file name that is not safe to write");
}

function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  return { time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1), day: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate() };
}

/** The finished archive, or a thrown plain reason. Names must be unique ignoring case, so extraction on Windows cannot merge two files. */
export function buildZip(entries: ZipEntry[], date: Date, options: { crc?: Crc32 } = {}): Buffer {
  if (entries.length > ZIP_MAX_ENTRIES) throw new Error(`The export would hold more than ${ZIP_MAX_ENTRIES} files, so nothing was exported`);
  const crc = options.crc ?? crc32;
  const seen = new Set<string>();
  const named = entries.map((entry) => {
    assertSafeEntryName(entry.name);
    const key = entry.name.normalize("NFC").toLowerCase();
    if (seen.has(key)) throw new Error("The export has two files with the same name");
    seen.add(key);
    return { name: Buffer.from(entry.name, "utf8"), data: entry.data };
  });
  const size = named.reduce((sum, item) => sum + 30 + item.name.length + item.data.length + 46 + item.name.length, 22);
  if (size > ZIP_MAX_BYTES) throw new Error("The export is larger than 16 MiB, so nothing was exported");
  const { time, day } = dosDateTime(date);
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of named) {
    const sum = crc(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x0800, 6); header.writeUInt16LE(0, 8);
    header.writeUInt16LE(time, 10); header.writeUInt16LE(day, 12); header.writeUInt32LE(sum, 14);
    header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26); header.writeUInt16LE(0, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(0x0800, 8); entry.writeUInt16LE(0, 10);
    entry.writeUInt16LE(time, 12); entry.writeUInt16LE(day, 14); entry.writeUInt32LE(sum, 16);
    entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, name, data); central.push(entry, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(named.length, 8); end.writeUInt16LE(named.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
