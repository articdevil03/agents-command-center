// Construct the public identifier without putting a private-pattern hit in this scanner.
const owner = "artic" + "devil03", repo = "agents-command-center";
const address = `${owner}/${repo}`;
const policy = "electron/updates/policy.js", policyTest = "test/update-policy.test.ts";
const packaging = ["test/audit-p9-packaging.test.ts", "test/pack29-packaging.test.ts"];
const quoted = (text) => `"${text}"`;
const github = `https://github.com/${address}/releases`;

// Exact content literals, bound to the files which actually require them. Never apply to names.
export const SOURCE_REPOSITORY_LITERALS = [
  { literal: quoted(address), paths: ["scripts/publish-release.mjs"] },
  { literal: "`" + address + "`", paths: ["README.md"] },
  { literal: `"owner": "${owner}", "repo": "${repo}"`, paths: ["package.json"] },
  { literal: `owner: "${owner}", repo: "${repo}"`, paths: [policy, "test/pack29-packaging.test.ts", "test/update-release.test.ts"] },
  { literal: `owner:'${owner}',repo:'${repo}'`, paths: packaging },
  { literal: `config.owner !== "${owner}" || config.repo !== "${repo}"`, paths: ["scripts/update-release/scan.mjs"] },
  { literal: `assert.equal(updater.feed.owner, "${owner}");\n  assert.equal(updater.feed.repo, "${repo}");`, paths: [policyTest] },
  { literal: quoted(`/${address}/releases.atom`), paths: [policy] },
  { literal: quoted(`/${address}/releases/`), paths: [policy] },
  { literal: quoted(`http://github.com/${address}/releases/latest`), paths: [policyTest, "test/electron-updates.test.ts"] },
  { literal: quoted(`${github}/latest`), paths: [policyTest] },
  { literal: quoted(`${github}.atom`), paths: [policyTest] },
  { literal: quoted(`https://user:pass${"@"}github.com/${address}/releases/a`), paths: [policyTest] },
  { literal: quoted(`https://github.com:444/${address}/releases/a`), paths: [policyTest] },
  { literal: quoted(`${github}/%2e%2e/a`), paths: [policyTest] },
];

// This is the installed builder's complete config for this package, including its fixed cache name.
// The key order is exactly what the real builder wrote into resources/app-update.yml in the real build on 2026-12-03
// (owner and repo first, then provider); the real build's metadata scan re-checks it on every release build.
export const PACKAGED_REPOSITORY_CONFIG = `owner: ${owner}
repo: ${repo}
provider: github
protocol: https
private: false
channel: latest
updaterCacheDirName: command-center-updater
`;

// Preserve offsets and newlines so later private hits retain their original file:line.
const blank = (text) => text.replace(/[^\r\n]/g, " ");
export function maskPublicRepository(path, text, packaged) {
  if (packaged) {
    if (path === "resources/app-update.yml" && text.replaceAll("\r\n", "\n") === PACKAGED_REPOSITORY_CONFIG) {
      return text.replace(`owner: ${owner}`, blank(`owner: ${owner}`));
    }
    if (path !== "package.json" && path !== policy) return text;
  }
  for (const { literal, paths } of SOURCE_REPOSITORY_LITERALS) {
    if (!paths.includes(path)) continue;
    // The only multiline source literal must also work in CRLF checkouts.
    for (const form of new Set([literal, literal.replaceAll("\n", "\r\n")])) text = text.replaceAll(form, blank(form));
  }
  return text;
}
