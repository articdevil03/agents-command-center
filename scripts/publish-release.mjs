import { spawnSync } from "node:child_process";
import { resolve, join } from "node:path";
import { isMain } from "./is-main.mjs";
import { assetBytes, digest, plainBytes, releaseName } from "./update-release/assets.mjs";

export const DESTINATION = "articdevil03/agents-command-center";
export function command(command, args, { cwd, binary = false, timeout = 120000 } = {}) {
  const result = spawnSync(command, args, { cwd, encoding: binary ? undefined : "utf8", windowsHide: true, timeout, maxBuffer: 1024 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  if (result.error || result.status !== 0) throw new Error(`Release command failed: ${command} (${result.error?.code ?? result.status}).`);
  return result.stdout;
}
export function preflight({ dir, repoDir, commit, destination = DESTINATION }, run = command) {
  if (destination !== DESTINATION) throw new Error("Wrong release destination.");
  if (!dir || !repoDir || !/^[a-f0-9]{40}$/.test(commit ?? "")) throw new Error("Asset folder, exported repository and exact commit are required.");
  const git = (...args) => String(run("git", args, { cwd: repoDir })).trim();
  if (git("rev-parse", "HEAD") !== commit || git("status", "--porcelain", "--untracked-files=all")) throw new Error("Exported working tree must be clean at the given commit.");
  const remote = git("remote", "get-url", "origin");
  if (![ `https://github.com/${DESTINATION}.git`, `https://github.com/${DESTINATION}`, `git${"@"}github.com:${DESTINATION}.git` ].includes(remote)) throw new Error("Wrong exported repository destination.");
  const pkg = JSON.parse(plainBytes(join(repoDir, "package.json")).toString());
  const version = pkg.version, name = releaseName(version), assets = assetBytes(dir, version);
  const receipt = JSON.parse(plainBytes(join(dir, "release-proof.json")).toString());
  const hashes = Object.fromEntries(Object.entries(assets).map(([file, bytes]) => [file, digest(bytes)]));
  const proof = receipt?.proof;
  if (receipt.version !== version || receipt.sourceCommit !== commit || receipt.sourceClean !== true
    || receipt.scan?.clean !== true || receipt.scan.metadataFiles !== 2
    || proof?.proof !== "pack29-runtime" || typeof proof.runId !== "string" || !proof.runId
    || proof.artifactSha256 !== hashes[name] || !Number.isSafeInteger(proof.checksRun) || proof.checksRun < 1
    || !Number.isSafeInteger(proof.startedAt) || !Number.isSafeInteger(proof.endedAt)
    || proof.endedAt < proof.startedAt || proof.endedAt > Date.now()
    || JSON.stringify(Object.keys(receipt.assets ?? {}).sort()) !== JSON.stringify(Object.keys(hashes).sort())
    || Object.entries(hashes).some(([file, hash]) => receipt.assets[file] !== hash)) throw new Error("Missing or mismatched proof and clean scan results.");
  return { version, tag: `v${version}`, commit, assets, hashes, destination };
}
export function publishRelease(options, run = command) {
  const checked = preflight(options, run);
  if (!options.publish) return { ...checked, published: false };
  const { tag, commit, hashes } = checked;
  const gh = (args, binary = false, timeout = 120000) => run("gh", args, { cwd: options.repoDir, binary, timeout });
  const drafts = () => JSON.parse(String(gh(["api", `repos/${DESTINATION}/releases?per_page=100`, "--paginate", "--slurp"]))).flat().filter((release) => release.tag_name === tag);
  function verifyRemoteSource() {
    const source = JSON.parse(String(gh(["api", `repos/${DESTINATION}/commits/${commit}`])));
    if (source.sha !== commit) throw new Error("Public source commit was not confirmed.");
    const refs = JSON.parse(String(gh(["api", `repos/${DESTINATION}/git/matching-refs/tags/${tag}`])));
    const ref = refs.find((entry) => entry.ref === `refs/tags/${tag}`);
    let object = ref?.object;
    for (let depth = 0; object?.type === "tag" && depth < 4; depth++) {
      if (!/^[a-f0-9]{40}$/.test(object.sha)) throw new Error("Invalid remote tag.");
      object = JSON.parse(String(gh(["api", `repos/${DESTINATION}/git/tags/${object.sha}`]))).object;
    }
    if (ref && (object?.type !== "commit" || object.sha !== commit)) throw new Error("Release tag does not match the exported source commit.");
  }
  verifyRemoteSource();
  if (drafts().length) throw new Error("A release for this tag already exists. Refusing to create another draft.");
  const names = Object.keys(checked.assets).sort();
  gh(["release", "create", tag, "--repo", DESTINATION, "--draft", "--target", commit, "--title", `Command Center ${checked.version}`, "--notes", "Command Center update.", ...names.map((name) => resolve(options.dir, name))], false, 20 * 60 * 1000);
  const matches = drafts();
  if (matches.length !== 1) throw new Error("Expected exactly one matching draft. Draft retained.");
  const draft = matches[0];
  if (!Number.isSafeInteger(draft.id) || draft.id <= 0) throw new Error("Draft release ID is missing. Draft retained.");
  if (draft.tag_name !== tag || draft.draft !== true || draft.prerelease !== false || draft.target_commitish !== commit
    || JSON.stringify(draft.assets?.map((asset) => asset.name).sort()) !== JSON.stringify(names)) throw new Error("Draft release asset names or source do not match. Draft retained.");
  for (const asset of draft.assets) {
    if (!Number.isSafeInteger(asset.id) || asset.id <= 0) throw new Error("Draft asset ID is missing. Draft retained.");
    const bytes = gh(["api", `repos/${DESTINATION}/releases/assets/${asset.id}`, "--header", "Accept: application/octet-stream"], true, 20 * 60 * 1000);
    if (digest(bytes) !== hashes[asset.name] || bytes.length !== checked.assets[asset.name].length) throw new Error("Uploaded bytes do not match. Draft retained.");
  }
  const rechecked = preflight(options, run);
  if (JSON.stringify(rechecked.hashes) !== JSON.stringify(hashes)) throw new Error("Local release inputs changed. Draft retained.");
  verifyRemoteSource();
  gh(["api", `repos/${DESTINATION}/releases/${draft.id}`, "--method", "PATCH", "-F", "draft=false", "-F", "prerelease=false", "-f", "make_latest=true"]);
  const latest = JSON.parse(String(gh(["api", `repos/${DESTINATION}/releases/latest`])));
  if (latest.id !== draft.id || latest.tag_name !== tag || latest.draft !== false || latest.prerelease !== false) throw new Error("Published release latest status was not confirmed.");
  return { ...checked, published: true };
}
if (isMain(import.meta.url)) {
  if (process.argv.includes("--help")) {
    console.log("Usage: node scripts/publish-release.mjs --assets <folder> --repo-dir <exported-repo> --commit <sha> [--publish]");
  } else {
    try {
      const args = process.argv.slice(2), options = {};
      const keys = { "--assets": "dir", "--repo-dir": "repoDir", "--commit": "commit", "--destination": "destination" };
      for (let index = 0; index < args.length; index++) {
        const flag = args[index];
        if (flag === "--publish") options.publish = true;
        else if (keys[flag] && args[index + 1] && !args[index + 1].startsWith("--")) options[keys[flag]] = args[++index];
        else throw new Error("Invalid release arguments.");
      }
      const result = publishRelease(options);
      console.log(`${result.published ? "Published" : "LOCAL PREFLIGHT ONLY"}: ${result.destination} ${result.tag} at ${result.commit}`);
      for (const [name, hash] of Object.entries(result.hashes)) console.log(`${hash}  ${name}`);
    } catch (error) { console.error(error?.syscall || error instanceof SyntaxError || error?.name === "YAMLException" ? "Release preflight failed reading local inputs." : error.message); process.exitCode = 1; }
  }
}
