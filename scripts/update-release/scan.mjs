import { join } from "node:path";
import { scanFiles } from "../export-public/scan.mjs";
import { plainBytes, parseMetadata } from "./assets.mjs";

export function scanUpdateMetadata(resources, stage, patterns) {
  const files = [
    { path: "resources/app-update.yml", bytes: plainBytes(join(resources, "app-update.yml")) },
    { path: "latest.yml", bytes: plainBytes(join(stage, "latest.yml")) },
  ];
  const config = parseMetadata(files[0].bytes);
  if (config?.provider !== "github" || config.owner !== "articdevil03" || config.repo !== "agents-command-center"
    || config.protocol !== "https" || config.private !== false || config.channel !== "latest"
    || Object.keys(config).some((key) => !["provider", "owner", "repo", "protocol", "private", "channel", "updaterCacheDirName"].includes(key))) throw new Error("Invalid packaged update destination.");
  if (scanFiles(files, patterns, { packaged: true }).size) throw new Error("Update metadata scan failed.");
  return files.length;
}
