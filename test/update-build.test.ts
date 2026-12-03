import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { UPDATE_FEED } from "../electron/updates/policy.js";

test("update build pins identity, feed, version, full-download blockmap prerequisites and no publishing", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.version, "1.1.0");
  assert.equal(pkg.name, "command-center");
  assert.equal(pkg.build.appId, "com.agents.command-center");
  assert.equal(pkg.dependencies["electron-updater"], "6.8.10");
  assert.deepEqual(pkg.build.publish, UPDATE_FEED);
  assert.equal(pkg.build.nsis.differentialPackage, true);
  const hooks = readFileSync("build/installer.nsh", "utf8");
  assert.match(hooks, /!macro customInstall[\s\S]*FileWriteUTF16LE.*AppId=com.agents.command-center/);
  assert.match(hooks, /FileWriteUTF16LE.*InstallDir=\$INSTDIR/);
  const lifecycle = readFileSync("build/installer-lifecycle.nsh", "utf8");
  const macros = [...(hooks + "\n" + lifecycle).matchAll(/^!macro\s+(\S+)/gm)].map((match) => match[1].toLowerCase());
  assert.equal(new Set(macros).size, macros.length, "installer hooks must not redefine existing macros");
  assert.doesNotMatch(hooks, /!macro customRemoveFiles/);
  const uninstall = readFileSync("node_modules/app-builder-lib/templates/nsis/uninstaller.nsh", "utf8");
  assert.match(uninstall, /RMDir \/r \$INSTDIR/, "the maintained uninstaller removes the marker's owned directory");
  for (const file of ["scripts/dist.mjs", "scripts/dist-installer.mjs"]) assert.match(readFileSync(file, "utf8"), /"--publish", "never"/, file);
});
