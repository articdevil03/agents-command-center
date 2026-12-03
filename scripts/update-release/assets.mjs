import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync, renameSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { gunzipSync } from "node:zlib";

// Reuse the installed builder's YAML parser. No additional dependency.
const require = createRequire(import.meta.url);
const yaml = require(require.resolve("js-yaml", { paths: [require.resolve("electron-builder/package.json")] }));
export const digest = (bytes, algorithm = "sha256", encoding = "hex") => createHash(algorithm).update(bytes).digest(encoding);
export function plainBytes(file) {
  if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) throw new Error("Release input must be a plain file.");
  return readFileSync(file);
}
export function parseMetadata(bytes) {
  if (bytes.length > 1024 * 1024) throw new Error("Release metadata is too large.");
  return yaml.load(bytes.toString("utf8"), { schema: yaml.JSON_SCHEMA });
}
export function releaseName(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error("A stable version is required.");
  return `Command-Center-Setup-${version}.exe`;
}
export function metadataFor(version, name, bytes) {
  const sha512 = digest(bytes, "sha512", "base64");
  return { version, files: [{ url: name, sha512, size: bytes.length }], path: name, sha512 };
}
export function validateMetadata(metadata, version, name, bytes) {
  releaseName(version);
  const expected = metadataFor(version, name, bytes), file = metadata?.files?.[0];
  if (metadata?.version !== version || metadata.path !== name || metadata.sha512 !== expected.sha512
    || !Array.isArray(metadata.files) || metadata.files.length !== 1 || file?.url !== name
    || file.size !== bytes.length || file.sha512 !== expected.sha512 || bytes.length === 0) throw new Error("Release metadata does not match the verified installer.");
  return metadata;
}
export function validateBuiltMetadata(metadata, pkg, localName, bytes) {
  // The installed NSIS builder substitutes its package-name alias for names with spaces.
  const builderName = `${pkg.name}-${pkg.name.toLowerCase() === pkg.name ? "setup" : "Setup"}-${pkg.version}.exe`;
  if (![localName, builderName, releaseName(pkg.version)].includes(metadata?.path)) throw new Error("Unexpected builder installer filename.");
  return validateMetadata(metadata, pkg.version, metadata.path, bytes);
}
export function validateBlockmap(bytes, installerSize) {
  let map;
  try { map = JSON.parse(gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 }).toString("utf8")); }
  catch { throw new Error("Invalid installer blockmap."); }
  if (map?.version !== "2" || !Array.isArray(map.files) || map.files.length !== 1) throw new Error("Invalid installer blockmap.");
  const file = map.files[0];
  if (typeof file.name !== "string" || file.offset !== 0 || !Array.isArray(file.sizes) || !file.sizes.length
    || !Array.isArray(file.checksums) || file.checksums.length !== file.sizes.length
    || file.checksums.some((hash) => typeof hash !== "string" || !hash)
    || file.sizes.some((size) => !Number.isSafeInteger(size) || size <= 0)
    || file.sizes.reduce((sum, size) => sum + size, 0) !== installerSize) throw new Error("Blockmap does not cover the installer.");
}
export function assetBytes(dir, version) {
  const name = releaseName(version), names = [name, name + ".sha256", name + ".blockmap", "latest.yml"];
  const assets = Object.fromEntries(names.map((file) => [file, plainBytes(join(dir, file))]));
  validateMetadata(parseMetadata(assets["latest.yml"]), version, name, assets[name]);
  if (assets[name + ".sha256"].toString() !== `${digest(assets[name])}  ${name}\n`) throw new Error("Installer SHA-256 sidecar mismatch.");
  validateBlockmap(assets[name + ".blockmap"], assets[name].length);
  return assets;
}
// Metadata is the commit point. Invalidate it before replacing any bytes, publish it last.
// A failed proof/scan never calls this function. An interrupted write leaves no usable feed.
export function retainArtifacts(output, localName, version, installer, blockmap, receipt) {
  validateBlockmap(blockmap, installer.length);
  const name = releaseName(version), metadata = JSON.stringify(metadataFor(version, name, installer), null, 2) + "\n";
  validateMetadata(parseMetadata(Buffer.from(metadata)), version, name, installer);
  const files = { [localName]: installer, [localName + ".sha256"]: `${digest(installer)}  ${localName}\n`,
    [localName + ".blockmap"]: blockmap, [name]: installer, [name + ".sha256"]: `${digest(installer)}  ${name}\n`,
    [name + ".blockmap"]: blockmap, "release-proof.json": JSON.stringify(receipt, null, 2) + "\n", "latest.yml": metadata };
  const temporary = Object.keys(files).map((file) => join(output, `${file}.${process.pid}${file.endsWith('.sha256') ? '.sha256' : ''}.tmp`));
  const created = [];
  try {
    Object.entries(files).forEach(([, bytes], index) => { writeFileSync(temporary[index], bytes, { flag: "wx" }); created.push(temporary[index]); });
    for (const file of ["latest.yml", localName + ".sha256", name + ".sha256", "release-proof.json"]) if (existsSync(join(output, file))) unlinkSync(join(output, file));
    Object.keys(files).filter((file) => file !== "latest.yml").forEach((file) => {
      const index = Object.keys(files).indexOf(file);
      try { renameSync(temporary[index], join(output, file)); }
      catch (error) {
        if (file.endsWith(".sha256")) throw new Error(`could not publish checksum ${temporary[index]} to ${join(output, file)} for installer ${localName}`, { cause: error });
        throw error;
      }
    });
    for (const file of [localName, name]) {
      if (plainBytes(join(output, file + ".sha256")).toString() !== `${digest(plainBytes(join(output, file)))}  ${file}\n`) throw new Error(`published checksum mismatch: ${file} and ${file}.sha256`);
    }
    validateMetadata(parseMetadata(Buffer.from(metadata)), version, name, plainBytes(join(output, name)));
    renameSync(temporary.at(-1), join(output, "latest.yml"));
  } finally { for (const file of created) if (existsSync(file)) unlinkSync(file); }
}
