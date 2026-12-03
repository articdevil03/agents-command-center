import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { scratchDir } from "./temp-root.ts";
import { exportFiles } from "../scripts/export-public.mjs";
import { loadPatterns, scanFiles } from "../scripts/export-public/scan.mjs";
import { SOURCE_REPOSITORY_LITERALS, PACKAGED_REPOSITORY_CONFIG } from "../scripts/export-public/public-repository.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const owner = "artic" + "devil03", repo = "agents-command-center", address = `${owner}/${repo}`;
const patterns = [{ line: 7, regex: new RegExp("artic" + "devil", "i") }];
const sourcePaths = ["package.json", "electron/updates/policy.js", "scripts/publish-release.mjs", "scripts/update-release/scan.mjs", "README.md",
  "test/audit-p9-packaging.test.ts", "test/electron-updates.test.ts", "test/pack29-packaging.test.ts", "test/update-policy.test.ts", "test/update-release.test.ts"];
const file = (path: string, text: string | Buffer) => ({ path, bytes: Buffer.isBuffer(text) ? text : Buffer.from(text) });
const locations = (hits: Set<string>) => [...hits].map((hit) => hit.replace(/: (?:pattern #.*|built-in.*)$/, ""));

test("source allowance has exactly 15 independently bound literals and packaged payloads use only their exact paths", () => {
  const q = (text: string) => JSON.stringify(text), policy = "electron/updates/policy.js", pt = "test/update-policy.test.ts";
  const github = `https://github.com/${address}/releases`;
  const expected = [
    [q(address), ["scripts/publish-release.mjs"]], ["`" + address + "`", ["README.md"]],
    [`"owner": "${owner}", "repo": "${repo}"`, ["package.json"]],
    [`owner: "${owner}", repo: "${repo}"`, [policy, "test/pack29-packaging.test.ts", "test/update-release.test.ts"]],
    [`owner:'${owner}',repo:'${repo}'`, ["test/audit-p9-packaging.test.ts", "test/pack29-packaging.test.ts"]],
    [`config.owner !== "${owner}" || config.repo !== "${repo}"`, ["scripts/update-release/scan.mjs"]],
    [`assert.equal(updater.feed.owner, "${owner}");\n  assert.equal(updater.feed.repo, "${repo}");`, [pt]],
    [q(`/${address}/releases.atom`), [policy]], [q(`/${address}/releases/`), [policy]],
    [q(`http://github.com/${address}/releases/latest`), [pt, "test/electron-updates.test.ts"]],
    [q(`${github}/latest`), [pt]], [q(`${github}.atom`), [pt]],
    [q(`https://user:pass${"@"}github.com/${address}/releases/a`), [pt]],
    [q(`https://github.com:444/${address}/releases/a`), [pt]], [q(`${github}/%2e%2e/a`), [pt]],
  ];
  assert.equal(SOURCE_REPOSITORY_LITERALS.length, 15, "exact literal count pinned");
  assert.deepEqual(SOURCE_REPOSITORY_LITERALS.map(({ literal, paths }) => [literal, [...paths].sort()]), expected.map(([literal, paths]) => [literal, [...paths].sort()]), "every literal-to-path multiset pinned");
  const options = { packaged: true, report: () => {} };
  for (const path of ["package.json", policy]) {
    const bytes = readFileSync(join(root, path));
    assert.equal(scanFiles([file(path, bytes)], patterns, options).size, 0, `real packaged payload clean: ${path}`);
    for (const foreign of ["foreign/" + path, "resources/app/" + path, "README.md"]) assertBlocked(scanFiles, { name: "foreign payload", path: foreign, text: bytes.toString() }, options);
    assertBlocked(scanFiles, { name: "extra owner", path, text: bytes.toString() + "\n" + owner }, options);
  }
});

test("real source inventory, named files and every exact repository literal are FOUND and scanned clean", (t) => {
  // CC_EXPORT_PATTERNS is the export script's own test-only override; the mutation sweep's disposable copy has no private pattern file.
  const privatePatterns = loadPatterns(process.env.CC_EXPORT_PATTERNS ?? join(root, ".leak-patterns.local"));
  // CC_EXPORT_SOURCE is the exporter's own test-only override; it names the real repository when this runs in the sweep's git-less copy (the allowance under test is still the copy's).
  const files = exportFiles(process.env.CC_EXPORT_SOURCE ?? root, { workingTree: true, patterns: privatePatterns });
  assert.ok(files.length > 1000, `real source FOUND ${files.length} files`);
  for (const path of sourcePaths) {
    const entry = files.find((entry) => entry.path === path);
    assert.ok(entry, `required source FOUND ${path}`);
    assert.ok(scanFiles([{ ...entry, path: "unallowed.txt" }], patterns).size > 0, `raw owner match FOUND ${path}`);
    assert.equal(scanFiles([entry], privatePatterns).size, 0, `covered source ${path} must scan clean`);
  }
  for (const [index, { literal, paths }] of SOURCE_REPOSITORY_LITERALS.entries()) {
    for (const path of paths) {
      const entry = files.find((entry) => entry.path === path);
      assert.ok(entry, `literal #${index + 1} file FOUND ${path}`);
      assert.ok(entry.bytes.toString("utf8").replaceAll("\r\n", "\n").includes(literal), `literal #${index + 1} FOUND ${path}`);
    }
  }
  const hits = scanFiles(files, privatePatterns);
  t.diagnostic(`source files FOUND ${files.length}; covered files FOUND ${sourcePaths.length}; literals FOUND ${SOURCE_REPOSITORY_LITERALS.length}; remaining hits ${hits.size}`);
  assert.deepEqual(locations(hits), [], "all real source files must scan clean; locations only");
});

function negativeCases() {
  const cases = sourcePaths.flatMap((path) => [
    { name: `bare owner in ${path}`, path, text: owner },
    { name: `bare private word in ${path}`, path, text: owner.slice(0, -2) },
    { name: `different repo in ${path}`, path, text: `${owner}/other-repo` },
    { name: `profile URL in ${path}`, path, text: `https://github.com/${owner}` },
    { name: `filesystem path in ${path}`, path, text: `D:/work/${address}/file.txt` },
  ]);
  cases.push({ name: "file name", path: `test/${owner}.ts`, text: "clean" });
  for (const { literal, paths } of SOURCE_REPOSITORY_LITERALS) {
    const other = sourcePaths.find((path) => !paths.includes(path))!;
    cases.push({ name: `literal moved to ${other}`, path: other, text: literal });
    cases.push({ name: "literal in unrelated file", path: "unrelated.txt", text: literal });
    cases.push({ name: `extra owner beside allowed literal in ${paths[0]}`, path: paths[0], text: `${literal}\n${owner}` });
  }
  return cases;
}

function assertBlocked(scan: typeof scanFiles, item: { name: string; path: string; text: string }, options = {}) {
  const hits = scan([file(item.path, item.text)], patterns, options);
  assert.ok(hits.size > 0, `negative control must find a hit: ${item.name}`);
}

test("exact literals never exempt bare words, other repos, profiles, paths, names or another allowed file", () => {
  for (const item of negativeCases()) assertBlocked(scanFiles, item);
  const literal = SOURCE_REPOSITORY_LITERALS[0];
  const wide = `${literal.literal}\n${owner}`;
  for (const bytes of [Buffer.from(wide, "utf16le"), Buffer.from(wide, "utf16le").swap16()]) {
    assert.ok(scanFiles([file(literal.paths[0], bytes)], patterns).size > 0, "wide content stays scanned");
  }
  const hits = scanFiles([file(literal.paths[0], `${literal.literal}\nclean\n${owner}`)], patterns);
  assert.ok([...hits].some((hit) => hit.startsWith(`${literal.paths[0]}:3:`)), "mask preserves the later hit's line 3");
  const email = ["synthetic-person", "mail.invalid"].join("@");
  const profile = ["D:", "Users", "synthetic-person", "file.txt"].join("/");
  for (const extra of [email, profile]) {
    assert.ok(scanFiles([file(literal.paths[0], `${literal.literal}\n${extra}`)], patterns).size > 0, "built-in checks still catch unrelated content beside allowed literals");
  }
});

test("only the exact packaged path and complete builder config allow the owner", () => {
  const require = createRequire(import.meta.url);
  const yaml = require(require.resolve("js-yaml", { paths: [require.resolve("electron-builder/package.json")] }));
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const p = pkg.build.publish;
  // Key order as the real builder wrote the real packaged file (owner, repo, provider, ...), not the order of package.json.
  const generated = yaml.dump({ owner: p.owner, repo: p.repo, provider: p.provider, protocol: p.protocol, private: p.private, channel: p.channel, updaterCacheDirName: pkg.name + "-updater" });
  const providerFirst = yaml.dump({ provider: p.provider, owner: p.owner, repo: p.repo, protocol: p.protocol, private: p.private, channel: p.channel, updaterCacheDirName: pkg.name + "-updater" });
  assert.equal(generated, PACKAGED_REPOSITORY_CONFIG, "packaged literal FOUND in current builder YAML serialization");
  const options = { packaged: true, report: () => {} };
  for (const text of [generated, generated.replaceAll("\n", "\r\n")]) {
    assert.equal(scanFiles([file("resources/app-update.yml", text)], patterns, options).size, 0);
  }
  for (const [path, text] of [
    ["resources/app-update.yml", providerFirst],
    ["resources/app-update.yml", generated + `extra: ${owner}\n`],
    ["resources/app-update.yml", generated + "extra: harmless\n"],
    ["resources/app-update.yml", generated.replace(repo, "other-repo")],
    ["resources/app-update.yml", generated.replace("command-center-updater", "other-cache")],
    ["resources/other.yml", generated], ["other/resources/app-update.yml", generated],
  ]) assertBlocked(scanFiles, { name: "packaged path or shape changed", path, text }, options);
  assertBlocked(scanFiles, { name: "source mode metadata", path: "resources/app-update.yml", text: generated });
  assert.ok(scanFiles([file("resources/app-update.yml", generated)], [{ line: 1, regex: /provider: github/ }], options).size > 0, "unrelated config fields still scanned");
  assert.ok(scanFiles([file("scripts/publish-release.mjs", SOURCE_REPOSITORY_LITERALS[0].literal)], patterns, options).size > 0, "packaged files cannot borrow source allowances");
});

test("negative controls go RED against actual widened scanner copies, restored scanner stays GREEN", async (t) => {
  const helper = readFileSync(join(root, "scripts/export-public/public-repository.mjs"), "utf8");
  const scanner = readFileSync(join(root, "scripts/export-public/scan.mjs"), "utf8");
  const broad = `return text.replaceAll(/${owner.slice(0, -2)}/gi, '__________');`;
  const mutations = [
    { name: "broad handle exemption", helper: helper.replace("if (packaged) {", `${broad}\n  if (packaged) {`), item: negativeCases()[0], options: {} },
    { name: "source path binding removed", helper: helper.replace("if (!paths.includes(path)) continue;", ""), item: { name: "literal in unrelated file", path: "unrelated.txt", text: SOURCE_REPOSITORY_LITERALS[0].literal }, options: {} },
    { name: "packaged shape guard removed", helper: helper.replace('text.replaceAll("\\r\\n", "\\n") === PACKAGED_REPOSITORY_CONFIG', "true"), item: { name: "extra metadata", path: "resources/app-update.yml", text: PACKAGED_REPOSITORY_CONFIG + "extra: harmless\n" }, options: { packaged: true, report: () => {} } },
    { name: "packaged path guard removed", helper: helper.replace('path === "resources/app-update.yml" && ', ""), item: { name: "foreign metadata path", path: "resources/other.yml", text: PACKAGED_REPOSITORY_CONFIG }, options: { packaged: true, report: () => {} } },
  ];
  for (const mutation of mutations) {
    assert.notEqual(mutation.helper, helper, `mutation target FOUND ${mutation.name}`);
    const dir = scratchDir("cc-owner-negative-");
    writeFileSync(join(dir, "public-repository.mjs"), mutation.helper);
    writeFileSync(join(dir, "scan.mjs"), scanner);
    const mutated = await import(pathToFileURL(join(dir, "scan.mjs")).href);
    const options = { ...mutation.options, reviewedFile: join(root, "scripts/export-public/third-party-reviewed.json") };
    assert.throws(() => assertBlocked(mutated.scanFiles, mutation.item, options), { code: "ERR_ASSERTION" }, `${mutation.name} must turn the negative control RED`);
    assertBlocked(scanFiles, mutation.item, options);
    t.diagnostic(`${mutation.name}: assertion RED; original scanner GREEN`);
  }
});
