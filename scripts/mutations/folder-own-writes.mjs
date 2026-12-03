import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const unit = "test/folder-own-writes.test.ts";
const server = "test/folder-own-writes-server.test.ts";
const integrations = "test/folder-own-writes-integrations.test.ts";
const entry = (name, file, from, to, catching = integrations) => ["ccow-" + name, file, from, to, catching];
export const folderOwnWritesMutations = [
  entry("addproject-rules-guard", "server/main/messages/projects.ts", 'if (rules.outcome === "added") noteOwnEntryWrite(join(tabFolder, "AGENTS.md"));', 'if (true) noteOwnEntryWrite(join(tabFolder, "AGENTS.md"));', server),
  entry("addtab-rules-guard", "server/main/messages/projects.ts", 'if (rules.outcome === "added") noteOwnEntryWrite(join(folder, "AGENTS.md"));', 'if (true) noteOwnEntryWrite(join(folder, "AGENTS.md"));', server),
  entry("entry-file", "server/own-writes.ts", "  noteOwnWrite(path);", "", server),
  entry("watcher-subscription", "server/folder-activity.ts", "    stopOwnWrites ??= observeOwnWrites(noteOwnWrite);", "", unit),
  entry("watcher-unsubscribe", "server/folder-activity.ts", "    stopOwnWrites?.(); stopOwnWrites = undefined; ownWrites.clear();", "    stopOwnWrites = undefined; ownWrites.clear();", unit),
  entry("watcher-clear", "server/folder-activity.ts", "    stopOwnWrites?.(); stopOwnWrites = undefined; ownWrites.clear();", "    stopOwnWrites?.(); stopOwnWrites = undefined;", unit),
  entry("empty-registry-fast-path", "server/own-writes.ts", "      if (!entries.size) return false;", "", unit),
  entry("covered-event-fast-path", "server/folder-activity.ts", "      if (coversChange(folder, at)) return;", "      if (coversChange(folder, at)) { if (name) ownWrites.matches(join(folder, String(name))); return; }", unit),
  entry("addproject-setter", "server/main/messages/projects.ts", '    if (rules.outcome === "added") noteOwnEntryWrite(join(tabFolder, "AGENTS.md"));', "      /* removed addProject setter */", server),
  entry("addtab-setter", "server/main/messages/projects.ts", '    if (rules.outcome === "added") noteOwnEntryWrite(join(folder, "AGENTS.md"));', "      /* removed addTab setter */", server),
  entry("matching-false", "server/own-writes.ts", "return entries.has(pathKey(path));", "return false;", unit),
  entry("matching-true", "server/own-writes.ts", "return entries.has(pathKey(path));", "return true;", unit),
  entry("matching-parent", "server/own-writes.ts", "return entries.has(pathKey(path));", "return [...entries.keys()].some((key) => dirname(key) === dirname(pathKey(path)));", unit),
  entry("expiry-removed", "server/own-writes.ts", "if (until <= at) entries.delete(path);", "if (false) entries.delete(path);", unit),
  entry("expiry-immediate", "server/own-writes.ts", "at + LEASE_MS", "at", unit),
  entry("consume-first", "server/own-writes.ts", "return entries.has(pathKey(path));", "const key = pathKey(path); const found = entries.has(key); entries.delete(key); return found;", unit),
  entry("entry-parent", "server/own-writes.ts", "  noteOwnWrite(dirname(path));", "", integrations),
  entry("watcher-bypass", "server/folder-activity.ts", "      if (name && ownWrites.matches(join(folder, String(name)))) return;", "", unit),
  entry("setup-create", "server/first-run/folder-validation.ts", 'created = true; noteOwnEntryWrite(probe); closeSync(fd);', 'created = true; closeSync(fd);'),
  entry("setup-delete", "server/first-run/folder-validation.ts", "unlinkSync(probe); noteOwnEntryWrite(probe); return;", "unlinkSync(probe); return;"),
  entry("scratch-create", "server/fixed-crew/task-scratch.ts", "mkdirSync(directory); noteOwnEntryWrite(directory);", "mkdirSync(directory);"),
  entry("scratch-file-delete", "server/fixed-crew/task-scratch-cleanup.ts", "unlinkSync(file); noteOwnEntryWrite(file); receipt.removedFiles++;", "unlinkSync(file); receipt.removedFiles++;"),
  entry("scratch-directory-delete", "server/fixed-crew/task-scratch-cleanup.ts", "rmdirSync(file); noteOwnEntryWrite(file); receipt.removedDirectories++;\n          }", "rmdirSync(file); receipt.removedDirectories++;\n          }"),
  entry("scratch-parent-delete", "server/fixed-crew/task-scratch-cleanup.ts", "rmdirSync(file); noteOwnEntryWrite(file); receipt.removedDirectories++; }", "rmdirSync(file); receipt.removedDirectories++; }"),
  entry("publish-directory", "server/memory/publish.ts", "mkdirSync(current); noteOwnEntryWrite(current);", "mkdirSync(current);"),
  entry("publish-temp-create", "server/memory/publish.ts", 'descriptor = openSync(temporary, "wx", 0o600);\n    noteOwnEntryWrite(temporary);', 'descriptor = openSync(temporary, "wx", 0o600);'),
  entry("publish-temp-write", "server/memory/publish.ts", 'io.writeFileSync(descriptor, content, "utf8");\n    noteOwnEntryWrite(temporary);', 'io.writeFileSync(descriptor, content, "utf8");'),
  entry("publish-rename", "server/memory/publish.ts", "    noteOwnEntryWrite(temporary); noteOwnEntryWrite(destination);", ""),
  entry("publish-temp-cleanup", "server/memory/publish.ts", "unlinkSync(temporary); noteOwnEntryWrite(temporary);", "unlinkSync(temporary);"),
  entry("checked-delete", "server/memory/checked-copy.ts", "remove(path); noteOwnEntryWrite(path);", "remove(path);"),
  entry("vault-create", "server/settings/vault.ts", "created = true; noteOwnEntryWrite(probe);", "created = true;"),
  entry("vault-delete", "server/settings/vault.ts", "try { unlink(probe); noteOwnEntryWrite(probe); }\n      catch", "try { unlink(probe); }\n      catch"),
  entry("vault-delayed-delete", "server/settings/vault.ts", "setTimeout(() => { try { unlink(probe); noteOwnEntryWrite(probe); }", "setTimeout(() => { try { unlink(probe); }"),
];

// Preserve the existing catalogue's mutation meanings after adding attribution.
// Old targets must not silently go stale during this pack.
export function repointOwnWriteCallers(row) {
  const [name, file, from, to] = row;
  if (name === "ccpb-folder-probe-cleanup") return [name, file, from.replace("unlinkSync(probe);", "unlinkSync(probe); noteOwnEntryWrite(probe);"), to];
  if (name === "ccpa3-cleanup-parent") return [name, file, from.replace("rmdirSync(file);", "rmdirSync(file); noteOwnEntryWrite(file);"), to];
  if (name === "p31-probe-locked") return [name, file, from.replaceAll("unlink(probe);", "unlink(probe); noteOwnEntryWrite(probe);"), to];
  if (name === "ccmm-f15a-publish-atomic") {
    const updated = from.replace('descriptor = openSync(temporary, "wx", 0o600);', 'descriptor = openSync(temporary, "wx", 0o600);\n    noteOwnEntryWrite(temporary);')
      .replace('io.writeFileSync(descriptor, content, "utf8");', 'io.writeFileSync(descriptor, content, "utf8");\n    noteOwnEntryWrite(temporary);')
      + "\n    noteOwnEntryWrite(temporary); noteOwnEntryWrite(destination);";
    return [name, file, updated, to];
  }
  if (!name.startsWith("guard-pack13-add")) return row;
  const project = name.includes("addproject"), folder = project ? "tabFolder" : "folder", label = project ? "name" : "project.name";
  const opening = `if (message.projectOnly === true) {\n    const rules = writeProjectRules(${folder}, ${label});`;
  if (name.endsWith("writes-when-unticked")) return [name, file, opening, opening.replace("message.projectOnly === true", "true")];
  const ending = '    ws.send(JSON.stringify({ type: "projectRules", tabId, ...rules }));';
  const context = `    if (rules.outcome === "added") noteOwnEntryWrite(join(${folder}, "AGENTS.md"));\n${ending}`;
  if (name.endsWith("message-dropped")) return [name, file, context, `    if (rules.outcome === "added") noteOwnEntryWrite(join(${folder}, "AGENTS.md"));`];
  if (name.endsWith("failure-undoes-project") || name.endsWith("failure-undoes-tab")) {
    const undo = project ? "undo.projects.pop();" : "undo.projects.find((item) => item.id === projectId)!.tabs.pop();";
    return [name, file, opening, opening + `\n    if (rules.outcome === "failed") { const undo = saveWorkspaceDraft(); ${undo} syncWorkspace(undo); broadcast(stateMessage()); }`];
  }
  return row;
}

// This authorized uncommitted pack cannot use the clean-commit entry gate.
// Reuse the established no-follow copies, bounded runs and PID tracking, while
// hashing the copied working source before/after instead of committing it.
export async function runOwnWriteProof(argv) {
  const catalogue = await import("../mutation-proof.mjs");
  const lanes = await import("../sweep/lanes.mjs");
  const runner = await import("../sweep/run.mjs");
  const { acquireLock, releaseLock } = await import("../lock.mjs");
  const { killTracked } = await import("../sweep/proctree.mjs");
  const { parseArgs } = await import("../sweep/main.mjs");
  const root = resolve("."), args = parseArgs(argv, resolve("../audits"));
  assert.deepEqual(args.filters, ["ccow-"], "this adapter runs only the approved own-write group");
  assert.equal(args.lanes, 1); assert.equal(args.slots, 1);
  assert.ok(args.baselineFiles?.length, "explicit baseline files required");
  assert.equal(args.resume, null, "run once on one frozen tree");
  const lock = join(root, ".mutation-proof.lock");
  acquireLock(lock);
  let lane;
  const results = [];
  const hashTree = () => {
    const hash = createHash("sha256");
    const visit = (path) => {
      const info = lstatSync(path);
      assert.equal(info.isSymbolicLink(), false, `source link refused: ${path}`);
      if (info.isDirectory()) for (const name of readdirSync(path).sort()) visit(join(path, name));
      else { hash.update(path); hash.update(readFileSync(path)); }
    };
    for (const path of catalogue.COPIED_PATHS) visit(join(root, path));
    return hash.digest("hex");
  };
  const originalTree = hashTree();
  const out = join(args.out, `proof-${Date.now()}`);
  mkdirSync(out, { recursive: true });
  const execute = async (name, files, red) => {
    const logPath = join(out, `${name}.log`);
    const result = await runner.runTests({ lane, files, red, earlyStop: red, timeoutMs: 180000, concurrency: 1, logPath });
    const sync = lanes.resyncLane(lane);
    assert.deepEqual(sync.tempLeftovers, [], `${name}: cleanup failed`);
    assert.deepEqual(sync.leaked, [], `${name}: test copies leaked`);
    assert.deepEqual(sync.recopied, [], `${name}: tests changed source`);
    // All returned failures are structured assertion messages, never env objects.
    console.log(`${name}: ${result.outcome} (${result.ms} ms)`);
    return result;
  };
  try {
    runner.lowerOwnPriority();
    lane = lanes.createLane(root, catalogue.COPIED_PATHS, 0);
    assert.equal((await execute("baseline", args.baselineFiles, false)).outcome, "pass", "scoped baseline must pass");
    // A harmless mutation must stay green, proving failures are selective.
    const own = "server/own-writes.ts", pristineOwn = lanes.readPristine(lane, own);
    lanes.writeVerified(lane, own, pristineOwn.toString() + "\n// harmless mutation control\n");
    const control = await runner.runTests({ lane, files: [unit], red: true, earlyStop: true, timeoutMs: 180000, concurrency: 1, logPath: join(out, "control.log") });
    lanes.writeVerified(lane, own, pristineOwn); lanes.resyncLane(lane);
    assert.equal(control.outcome, "pass", "harmless control must survive");
    for (const [name, file, from, to, catching] of folderOwnWritesMutations) {
      const pristine = lanes.readPristine(lane, file).toString("utf8").replaceAll("\r\n", "\n");
      assert.equal(pristine.split(from).length - 1, 1, `FOUND exactly once: ${name}`);
      const mutated = pristine.replace(from, () => to);
      lanes.writeVerified(lane, file, mutated);
      assert.equal(spawnSync(process.execPath, ["--check", join(lane.dir, file)], { windowsHide: true }).status, 0, `${name}: syntax must remain valid`);
      let red;
      try {
        red = await runner.runTests({ lane, files: [catching], red: true, earlyStop: true, timeoutMs: 180000, concurrency: 1, logPath: join(out, `${name}-red.log`) });
        assert.equal(red.outcome, "assertion", `${name}: requires a real assertion, got ${red.outcome}`);
        assert.ok(red.failures.some((failure) => failure.cause === "ERR_ASSERTION"), `${name}: failed assertion required`);
      } finally { lanes.writeVerified(lane, file, pristine); lanes.resyncLane(lane); }
      const green = await execute(`${name}-restored`, [catching], false);
      assert.equal(green.outcome, "pass", `${name}: restored catching file must pass`);
      const result = { name, file, catching, red, green };
      results.push(result);
      console.log(`${name}: RED AssertionError [ERR_ASSERTION]: ${red.failures.find((f) => f.cause === "ERR_ASSERTION").message}; restored GREEN`);
      writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
    }
    assert.equal(hashTree(), originalTree, "working source unchanged during mutation proof");
    const mapPath = join(root, "scripts/mutations/catch-map.json");
    const map = existsSync(mapPath) ? JSON.parse(readFileSync(mapPath, "utf8")) : {};
    for (const row of results) map[row.name] = row.catching;
    writeFileSync(mapPath, JSON.stringify(map, null, 2) + "\n");
    console.log(`${results.length}/${folderOwnWritesMutations.length} real assertion RED, restored GREEN; evidence ${out}`);
    return 0;
  } finally {
    if (lane) {
      if (lane.tracked.size) await killTracked(lane.tracked);
      assert.deepEqual(lanes.removeLane(lane).leftovers, [], "all task-owned copies removed");
    }
    releaseLock(lock);
  }
}
