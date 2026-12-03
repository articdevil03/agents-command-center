import { readFileSync, writeFileSync, appendFileSync, lstatSync } from "node:fs";
import { join } from "node:path";

export function noticedUpdateVersions(folder) {
  const versions = new Set();
  try {
    const file = join(folder, "updates.log");
    if (lstatSync(file).isSymbolicLink()) return versions;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      try {
        const row = JSON.parse(line);
        if (row.operation === "notice" && row.result === "shown" && /^\d+\.\d+\.\d+$/.test(row.version)) versions.add(row.version);
      } catch { /* An interrupted log record carries no notice authority. */ }
    }
  } catch { /* No earlier successful notice. */ }
  return versions;
}

export function updateSettings(folder) {
  const file = join(folder, "automatic-updates.json");
  let automatic = true, writable = true;
  try {
    if (lstatSync(file).isSymbolicLink()) throw new Error("Invalid preference");
    const value = JSON.parse(readFileSync(file, "utf8"));
    if (typeof value.automatic !== "boolean" || Object.keys(value).length !== 1) throw new Error("Invalid preference");
    automatic = value.automatic;
  } catch (error) {
    if (error.code !== "ENOENT") { automatic = false; writable = false; }
  }
  return {
    get: () => automatic,
    set(value) {
      if (typeof value !== "boolean" || !writable) return false;
      try {
        try { if (lstatSync(file).isSymbolicLink()) return false; } catch (error) { if (error.code !== "ENOENT") return false; }
        writeFileSync(file, JSON.stringify({ automatic: value }) + "\n", { mode: 0o600 });
        automatic = value;
        return true;
      } catch { return false; }
    },
  };
}

export function updateLog(folder, operation, version, result, error) {
  const safe = (value) => typeof value === "string" && /^[a-zA-Z0-9_.-]{1,64}$/.test(value) ? value : "unknown";
  try {
    const file = join(folder, "updates.log");
    try { if (lstatSync(file).isSymbolicLink()) return; } catch (error) { if (error.code !== "ENOENT") return; }
    appendFileSync(file, JSON.stringify({ operation: safe(operation), version: safe(version), result: safe(result), code: safe(error?.code ?? "none") }) + "\n", { mode: 0o600 });
  } catch { /* Logging cannot change application availability. */ }
}
