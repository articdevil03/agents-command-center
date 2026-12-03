import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { scratchDir } from "./temp-root.ts";
import { assetBytes, digest, metadataFor, parseMetadata, releaseName, retainArtifacts, validateBlockmap, validateBuiltMetadata, validateMetadata } from "../scripts/update-release/assets.mjs";
import { scanUpdateMetadata } from "../scripts/update-release/scan.mjs";
import { DESTINATION, preflight, publishRelease } from "../scripts/publish-release.mjs";

const version = "1.1.0", commit = "a".repeat(40), installer = Buffer.from("verified installer"), name = releaseName(version);
const blockmap = gzipSync(JSON.stringify({ version: "2", files: [{ name: "file", offset: 0, sizes: [installer.length], checksums: ["synthetic-checksum"] }] }));

test("post-upload preflight rejects a newly dirty tree before PATCH", () => {
  const f = fixture(); let responses = 0;
  const run = (command: string, args: string[], options?: any) => {
    const result = f.run(command, args, options);
    if (command === "gh" && args[1].includes("/releases/assets/") && ++responses === 4) f.set({ dirty: true });
    return result;
  };
  assert.throws(() => publishRelease({ ...f.options, publish: true }, run), /working tree must be clean/);
  assert.equal(responses, 4); assert.equal(f.calls.some((call) => call.args.includes("PATCH")), false);
});

test("post-upload hashes reject replacement assets with an internally valid receipt before PATCH", () => {
  const f = fixture(); let responses = 0;
  const run = (command: string, args: string[], options?: any) => {
    const result = f.run(command, args, options);
    if (command === "gh" && args[1].includes("/releases/assets/") && ++responses === 4) {
      const bytes = Buffer.from("replacement installer"), map = gzipSync(JSON.stringify({ version: "2", files: [{ name: "file", offset: 0, sizes: [bytes.length], checksums: ["replacement"] }] }));
      const assets = { [name]: bytes, [name + ".sha256"]: Buffer.from(digest(bytes) + "  " + name + "\n"), [name + ".blockmap"]: map, "latest.yml": Buffer.from(JSON.stringify(metadataFor(version, name, bytes), null, 2) + "\n") };
      const receipt = { ...f.receipt, proof: { ...f.receipt.proof, artifactSha256: digest(bytes) }, assets: Object.fromEntries(Object.entries(assets).map(([file, value]) => [file, digest(value)])) };
      retainArtifacts(f.assetsDir, `Command Center Setup ${version}.exe`, version, bytes, map, receipt);
      assert.doesNotThrow(() => preflight(f.options, f.run), "replacement inputs are internally valid");
    }
    return result;
  };
  assert.throws(() => publishRelease({ ...f.options, publish: true }, run), /Local release inputs changed/);
  assert.equal(responses, 4); assert.equal(f.calls.some((call) => call.args.includes("PATCH")), false);
});

test("second remote verification rejects a tag moved after upload before PATCH", () => {
  const f = fixture(); let verifications = 0;
  const run = (command: string, args: string[], options?: any) => {
    if (command === "gh" && args[1].includes("/git/matching-refs/") && ++verifications === 2)
      return JSON.stringify([{ ref: "refs/tags/v1.1.0", object: { type: "commit", sha: "b".repeat(40) } }]);
    return f.run(command, args, options);
  };
  assert.throws(() => publishRelease({ ...f.options, publish: true }, run), /tag does not match/);
  assert.equal(verifications, 2); assert.equal(f.calls.filter((call) => call.args[1].includes("/releases/assets/")).length, 4);
  assert.equal(f.calls.some((call) => call.args.includes("PATCH")), false);
});
function fixture() {
  const dir = scratchDir("cc-update-release-"), repoDir = join(dir, "repo"), assetsDir = join(dir, "assets");
  mkdirSync(repoDir); mkdirSync(assetsDir);
  writeFileSync(join(repoDir, "package.json"), JSON.stringify({ version }));
  const metadata = Buffer.from(JSON.stringify(metadataFor(version, name, installer), null, 2) + "\n");
  const assets = { [name]: installer, [name + ".sha256"]: Buffer.from(`${digest(installer)}  ${name}\n`), [name + ".blockmap"]: blockmap, "latest.yml": metadata };
  const proof = { proof: "pack29-runtime", runId: "fresh", artifactSha256: digest(installer), checksRun: 7, startedAt: Date.now() - 1, endedAt: Date.now() };
  const receipt = { version, sourceCommit: commit, sourceClean: true, proof, scan: { clean: true, metadataFiles: 2 }, assets: Object.fromEntries(Object.entries(assets).map(([file, bytes]) => [file, digest(bytes)])) };
  retainArtifacts(assetsDir, `Command Center Setup ${version}.exe`, version, installer, blockmap, receipt);
  const calls: { command: string; args: string[]; options?: any }[] = [];
  let created = false;
  const uploaded = Object.keys(assets).sort().map((file, index) => ({ name: file, id: index + 1 }));
  let dirty = false, remote = `https://github.com/${DESTINATION}.git`, head = commit, corrupt = false, extra = false;
  const run = (command: string, args: string[], options?: any) => {
    calls.push({ command, args, options });
    if (command === "git") {
      if (args[0] === "rev-parse") return head;
      if (args[0] === "status") return dirty ? " M README.md" : "";
      if (args[0] === "remote") return remote;
    }
    assert.equal(command, "gh", "all external calls go through the fake far boundary");
    if (args[1].includes("/commits/")) return JSON.stringify({ sha: commit });
    if (args[1].includes("/git/matching-refs/")) return "[]";
    if (args[0] === "release") { created = true; return ""; }
    if (args[1].includes("/releases/tags/")) throw new Error("draft tag lookup 404");
    if (args[1].includes("/releases?")) return JSON.stringify([created ? [{ id: 42, tag_name: `v${version}`, draft: true, prerelease: false, target_commitish: commit, assets: extra ? [...uploaded, { name: "private.txt", id: 99 }] : uploaded }] : []]);
    if (args[1].endsWith("/releases/42")) return "{}";
    if (args[1].includes("/releases/assets/")) {
      const asset = uploaded.find((entry) => String(entry.id) === args[1].split("/").at(-1))!;
      return corrupt ? Buffer.from("tampered") : assets[asset.name];
    }
    if (args[1].endsWith("/releases/latest")) return JSON.stringify({ id: 42, tag_name: `v${version}`, draft: false, prerelease: false });
    throw new Error("Unexpected fake command.");
  };
  return { dir, repoDir, assetsDir, assets, receipt, calls, run, options: { dir: assetsDir, repoDir, commit },
    set: (values: { dirty?: boolean; remote?: string; head?: string; corrupt?: boolean; extra?: boolean }) => {
      dirty = values.dirty ?? dirty; remote = values.remote ?? remote; head = values.head ?? head; corrupt = values.corrupt ?? corrupt; extra = values.extra ?? extra;
    } };
}

test("local preflight makes no GitHub call; explicit publish drafts, verifies all downloaded bytes, then publishes stable latest", () => {
  const f = fixture();
  assert.equal(publishRelease(f.options, f.run).published, false);
  assert.ok(f.calls.length >= 3); assert.equal(f.calls.some((call) => call.command === "gh"), false);
  assert.equal(publishRelease({ ...f.options, publish: true }, f.run).published, true);
  const gh = f.calls.filter((call) => call.command === "gh");
  assert.ok(gh.find((call) => call.args[1] === "create")?.args.includes("--draft"));
  assert.equal(gh.filter((call) => call.args[1].includes("/releases/assets/")).length, 4);
  const edit = gh.findIndex((call) => call.args.includes("PATCH"));
  assert.ok(edit > gh.findLastIndex((call) => call.args[1].includes("/releases/assets/")));
  assert.ok(gh[edit].args.includes("draft=false") && gh[edit].args.includes("prerelease=false") && gh[edit].args.includes("make_latest=true"));
  for (const call of gh.filter((call) => call.args.includes("--repo"))) assert.equal(call.args[call.args.indexOf("--repo") + 1], DESTINATION);
});

test("release refuses wrong destination, dirty or wrong export commit and foreign origin before any GitHub call", () => {
  for (const patch of [{ destination: "other/repo" }, { commit: "b".repeat(40) }, { commit: "main" }]) {
    const f = fixture(); assert.throws(() => publishRelease({ ...f.options, ...patch, publish: true }, f.run));
    assert.equal(f.calls.some((call) => call.command === "gh"), false);
  }
  for (const state of [{ dirty: true }, { remote: "https://github.com/other/repo.git" }, { head: "b".repeat(40) }]) {
    const f = fixture(); f.set(state); assert.throws(() => publishRelease({ ...f.options, publish: true }, f.run));
    assert.equal(f.calls.some((call) => call.command === "gh"), false);
  }
});

test("release refuses every missing or changed asset, bad metadata and absent or failed bound proof/scan", () => {
  for (const file of [name, name + ".sha256", name + ".blockmap", "latest.yml", "release-proof.json"]) {
    for (const operation of ["missing", "changed"]) {
      const f = fixture();
      if (operation === "missing") unlinkSync(join(f.assetsDir, file)); else writeFileSync(join(f.assetsDir, file), "tampered");
      assert.throws(() => publishRelease({ ...f.options, publish: true }, f.run), `${operation} ${file}`);
      assert.equal(f.calls.some((call) => call.command === "gh"), false);
    }
  }
  for (const patch of [{ scan: { clean: false, metadataFiles: 2 } }, { scan: { clean: true, metadataFiles: 0 } }, { proof: null }, { sourceCommit: "b".repeat(40) }, { sourceClean: false }, { assets: {} }, { proof: { proof: "pack29-runtime", checksRun: 0 } }]) {
    const f = fixture(); writeFileSync(join(f.assetsDir, "release-proof.json"), JSON.stringify({ ...f.receipt, ...patch }));
    assert.throws(() => preflight(f.options, f.run));
  }
});

test("wrong uploaded names or bytes leave a draft and never publish", () => {
  for (const state of [{ corrupt: true }, { extra: true }]) {
    const f = fixture(); f.set(state);
    assert.throws(() => publishRelease({ ...f.options, publish: true }, f.run), /Draft retained/);
    assert.equal(f.calls.some((call) => call.command === "gh" && call.args.includes("PATCH")), false);
  }
});

test("publish refuses absent public source and wrong existing release tags before creating a draft", () => {
  for (const mode of ["source", "tag", "annotated-tag"]) {
    const f = fixture();
    const run = (command: string, args: string[]) => {
      if (command === "gh" && mode === "source" && args[1].includes("/commits/")) return JSON.stringify({ sha: "b".repeat(40) });
      if (command === "gh" && mode !== "source" && args[1].includes("/git/matching-refs/")) return JSON.stringify([{ ref: "refs/tags/v1.1.0", object: { type: mode === "tag" ? "commit" : "tag", sha: "b".repeat(40) } }]);
      if (command === "gh" && args[1].includes("/git/tags/")) return JSON.stringify({ object: { type: "commit", sha: "b".repeat(40) } });
      return f.run(command, args);
    };
    assert.throws(() => publishRelease({ ...f.options, publish: true }, run), /source commit|source commit was not confirmed/);
    assert.equal(f.calls.some((call) => call.command === "gh" && call.args[1] === "create"), false);
  }
});

test("metadata version, path, file URL, size and SHA-512 must match exact bytes; safe aliases are byte identical", () => {
  const f = fixture(), valid = metadataFor(version, name, installer);
  for (const patch of [{ version: "1.0.0" }, { path: "Command.Center.Setup.1.1.0.exe" }, { sha512: "wrong" }, { files: [] },
    ...[{ url: "../other.exe" }, { size: 1 }, { sha512: "wrong" }].map((file) => ({ files: [{ ...valid.files[0], ...file }] }))]) {
    assert.throws(() => validateMetadata({ ...valid, ...patch }, version, name, installer), /does not match/);
  }
  assert.equal(assetBytes(f.assetsDir, version)[name].equals(readFileSync(join(f.assetsDir, `Command Center Setup ${version}.exe`))), true);
  assert.throws(() => releaseName("1.1.0-beta"), /stable/);
  assert.throws(() => validateBlockmap(Buffer.from("wrong"), installer.length), /Invalid/);
  assert.throws(() => validateBlockmap(blockmap, installer.length + 1), /does not cover/);
  assert.equal(parseMetadata(Buffer.from(`version: 1.1.0\npath: ${name}\n`)).path, name, "real builder YAML supported");
  const builderAlias = "command-center-setup-1.1.0.exe";
  assert.doesNotThrow(() => validateBuiltMetadata(metadataFor(version, builderAlias, installer), { name: "command-center", version }, `Command Center Setup ${version}.exe`, installer));
  assert.throws(() => validateBuiltMetadata(metadataFor(version, "foreign.exe", installer), { name: "command-center", version }, `Command Center Setup ${version}.exe`, installer), /Unexpected/);
});

test("metadata scanner reads generated app-update config and latest manifest, rejects private strings and foreign destinations", () => {
  const f = fixture(), resources = join(f.dir, "resources"); mkdirSync(resources);
  const config = { provider: "github", owner: "articdevil03", repo: "agents-command-center", protocol: "https", private: false, channel: "latest" };
  writeFileSync(join(resources, "app-update.yml"), JSON.stringify(config));
  const patterns = [{ line: 1, regex: /synthetic-private-marker/i }];
  assert.equal(scanUpdateMetadata(resources, f.assetsDir, patterns), 2);
  // Key order as the real builder wrote the real packaged file on 2026-12-03: owner, repo, provider, protocol, private, channel, cache name.
  const real = { owner: config.owner, repo: config.repo, provider: config.provider, protocol: config.protocol, private: config.private, channel: config.channel, updaterCacheDirName: "command-center-updater" };
  const generated = Object.entries(real).map(([key, value]) => `${key}: ${value}\n`).join("");
  const ownerPatterns = [{ line: 7, regex: new RegExp("artic" + "devil", "i") }];
  writeFileSync(join(resources, "app-update.yml"), generated);
  // doesNotThrow turns a scanner refusal into an assertion failure, not a stray error.
  let scanned = 0;
  assert.doesNotThrow(() => { scanned = scanUpdateMetadata(resources, f.assetsDir, ownerPatterns); }, "real builder shape passes packaged scanning");
  assert.equal(scanned, 2, "real builder shape passes packaged scanning");
  writeFileSync(join(resources, "app-update.yml"), generated.replace("command-center-updater", "foreign-cache"));
  assert.throws(() => scanUpdateMetadata(resources, f.assetsDir, ownerPatterns), /scan failed/, "modified builder shape cannot borrow the packaged allowance");
  for (const patch of [{ repo: "foreign" }, { token: "secret-placeholder" }, { updaterCacheDirName: "synthetic-private-marker" }]) {
    writeFileSync(join(resources, "app-update.yml"), JSON.stringify({ ...config, ...patch }));
    assert.throws(() => scanUpdateMetadata(resources, f.assetsDir, patterns));
  }
  writeFileSync(join(resources, "app-update.yml"), JSON.stringify(config));
  writeFileSync(join(f.assetsDir, "latest.yml"), "synthetic-private-marker");
  assert.throws(() => scanUpdateMetadata(resources, f.assetsDir, patterns), /scan failed/);
});

test("each interrupted artifact publication leaves no feed pointing at missing or previous installer bytes", () => {
  for (let failAt = 1; failAt <= 8; failAt++) {
    const f = fixture();
    const script = `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';import {gzipSync} from 'node:zlib';
      const rename=fs.renameSync;let count=0;
      fs.renameSync=(from,to)=>{if(++count===${failAt})throw new Error('synthetic interruption');return rename(from,to)};
      syncBuiltinESMExports();
      const {retainArtifacts}=await import(${JSON.stringify(pathToFileURL(resolve("scripts/update-release/assets.mjs")).href)});
      const bytes=Buffer.from('new verified installer');
      const map=gzipSync(JSON.stringify({version:'2',files:[{name:'file',offset:0,sizes:[bytes.length],checksums:['synthetic']}]}));
      try{retainArtifacts(${JSON.stringify(f.assetsDir)},'Command Center Setup 1.1.0.exe','1.1.0',bytes,map,{})}catch{process.exitCode=3}`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", windowsHide: true, timeout: 10000 });
    assert.equal(result.status, 3, `interruption ${failAt}: ${result.stderr}`);
    if (existsSync(join(f.assetsDir, "latest.yml"))) {
      assert.doesNotThrow(() => validateMetadata(parseMetadata(readFileSync(join(f.assetsDir, "latest.yml"))), version, name, readFileSync(join(f.assetsDir, name))));
    }
  }
});

test("release lists every page, refuses existing tags, and publishes only one exact draft ID with bounded transfers", () => {
  for (const mode of ["existing", "duplicate", "wrong-tag", "wrong-id"]) {
    const f = fixture(); let created = false;
    const run = (command: string, args: string[], options?: any) => {
      if (args[0] === "release" && args[1] === "create") created = true;
      if (command === "gh" && args[1].includes("/releases?")) {
        assert.ok(args.includes("--paginate") && args.includes("--slurp"), "all release pages requested");
        if (mode === "existing" && !created) return JSON.stringify([[], [{ tag_name: "v1.1.0", draft: true }]]);
        if (mode === "duplicate" && created) { const pages = JSON.parse(String(f.run(command, args, options))); return JSON.stringify([pages[0], [{ ...pages[0][0], id: 43 }]]); }
        if (mode === "wrong-tag" && created) return JSON.stringify([[{ tag_name: "v9.9.9", draft: true }]]);
        if (mode === "wrong-id" && created) return JSON.stringify([[{ tag_name: "v1.1.0", id: -1, draft: true }]]);
      }
      return f.run(command, args, options);
    };
    assert.throws(() => publishRelease({ ...f.options, publish: true }, run));
    assert.equal(f.calls.some((call) => call.args.includes("PATCH")), false);
    if (mode === "existing") assert.equal(created, false, "existing draft forbids creation");
  }
  const f = fixture(); publishRelease({ ...f.options, publish: true }, f.run);
  for (const call of f.calls.filter((call) => call.command === "gh")) {
    const transfer = call.args[1] === "create" || call.args[1].includes("/releases/assets/");
    assert.equal(call.options.timeout, transfer ? 20 * 60 * 1000 : 120000, "explicit bounded transfer and metadata budgets");
  }
});
