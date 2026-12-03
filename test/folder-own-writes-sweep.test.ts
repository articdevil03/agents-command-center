import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { folderOwnWritesMutations } from "../scripts/mutations/folder-own-writes.mjs";
import { sourceText } from "./source-text.ts";

// Class boundary: the production writers and exclusions identified by the
// planner's project/tab-folder sweep. Native behaviour is tested separately.
const inventory = [
  ["server/main/messages/projects.ts", "writeProjectRules(tabFolder, name)", "ATTRIBUTED", "addProject, actual tab folder"],
  ["server/main/messages/projects.ts", "writeProjectRules(folder, project.name)", "ATTRIBUTED", "addTab independently"],
  ["server/first-run/folder-validation.ts", 'openSync(probe, "wx")', "ATTRIBUTED", "setup creation"],
  ["server/first-run/folder-validation.ts", "unlinkSync(probe)", "ATTRIBUTED", "setup removal, including delayed retry"],
  ["server/fixed-crew/task-scratch.ts", "mkdirSync(directory)", "ATTRIBUTED", "each created scratch directory"],
  ["server/fixed-crew/task-scratch-cleanup.ts", "rmdirSync(file)", "ATTRIBUTED", "run directories and shared empty parents"],
  ["server/fixed-crew/task-scratch-cleanup.ts", "unlinkSync(file)", "ATTRIBUTED", "scratch files"],
  ["server/memory/publish.ts", "mkdirSync(current)", "ATTRIBUTED", "new publication parents"],
  ["server/memory/publish.ts", 'openSync(temporary, "wx", 0o600)', "ATTRIBUTED", "temporary creation"],
  ["server/memory/publish.ts", 'io.writeFileSync(descriptor, content, "utf8")', "ATTRIBUTED", "temporary write"],
  ["server/memory/publish.ts", "await replaceFileAsync(temporary, destination,", "ATTRIBUTED", "destination replacement and source disappearance"],
  ["server/memory/publish.ts", "unlinkSync(temporary)", "ATTRIBUTED", "temporary cleanup"],
  ["server/memory/checked-copy.ts", "remove(path)", "ATTRIBUTED", "successful checked removal"],
  ["server/settings/vault.ts", 'openSync(probe, "wx")', "ATTRIBUTED", "vault connection probe creation"],
  ["server/settings/vault.ts", "unlink(probe)", "ATTRIBUTED", "immediate and delayed successful removal"],
  ["server/fixed-crew/task-scratch-git.ts", "appendFileSync(fd,", "EXCLUDED", ".git metadata already ignored"],
  ["server/fixed-crew/task-scratch-git.ts", "mkdirSync(dirname(exclude)", "EXCLUDED", ".git metadata already ignored"],
  ["server/memory/handovers.ts", "publishFile(", "EXCLUDED/ATTRIBUTED", "project .command-center ignored; overlapping vault uses shared attributed publisher"],
  ["server/memory/handovers.ts", "removeIfUnchanged(", "EXCLUDED/ATTRIBUTED", "project .command-center ignored; vault deletion uses checked removal"],
  ["server/main/save-handover.ts", "publishFile(", "EXCLUDED/ATTRIBUTED", "same shared project/vault publication path"],
  ["server/memory/files.ts", "unlinkSync(file)", "EXCLUDED", "memory store under app data root; project use only reads"],
  ["server/main/fixed-task-actions.ts", "appendFileSync(logPath,", "EXCLUDED", "data-root logs; Git metadata ignored, hooks retain agent windows"],
  ["electron/memory-export.js", "await handle.writeFile(bytes)", "KNOWN GAP", "The owner deferred it; needs a private IPC reservation, a separate pack"],
  ["electron/memory-export.js", "await deps.unlink(path)", "KNOWN GAP", "The owner deferred it; needs a private IPC reservation, a separate pack"],
  ["electron/main.js", "writeFileSync(", "EXCLUDED", "userData bounds and test-only smoke-ready fixture"],
  ["electron/cli-credentials.js", "writeFile", "EXCLUDED", "userData credentials, outside tab folders"],
  ["server/settings/service.ts", '"user"', "EXCLUDED", "CLI installation/login/MCP/plugin storage, user scope"],
  ["server/test-cli-runner.ts", "appendFileSync(", "EXCLUDED", "injected test record, not a production tab-folder writer"],
] as const;

// Every native-call occurrence is classified, in source order. Open includes
// read-only descriptors; those do not mutate a watched folder. Wrapper/caller
// attribution and the deferred Electron export stay in the inventory above.
const calls = [
  ["server/changes.ts", "open", "outside any watched project folder", "Read-only handover descriptor; no filesystem mutation"],
  ["server/chat-store.ts", "unlinkSync mkdirSync appendFileSync", "data-root only", "ChatStore.directory is dataRoot/chats in production"],
  ["server/config-files.ts", "mkdirSync mkdtempSync writeFileSynced replaceFile linkSync rmSync unlinkSync rmdirSync", "data-root only", "publishConfigFile helper (declaration filtered) and seed cleanup: temp dir, synced write, hard link or rename into the config dir under dataRoot"],
  ["server/config-acp.ts", "publishConfigFile", "data-root only", "Writes acp-clis.json to liveWritePath(acpClisPath) in the config dir"],
  ["server/config-prefs.ts", "publishConfigFile publishConfigFile", "data-root only", "launch-safety.json and client preferences in the config dir via liveWritePath"],
  ["server/config.ts", "mkdirSync publishConfigFile publishConfigFile", "data-root only", "Startup creates the default example-project before watching tabs; workspaces.json in the config dir"],
  ["server/first-run/state.ts", "publishConfigFile publishConfigFile", "data-root only", "first-run.json under dataRoot/config"],
  ["server/first-run/folder-validation.ts", "openSync unlinkSync", "attributed", "Successful probe creation and removal call noteOwnEntryWrite"],
  ["server/fixed-crew/recovery-backup.ts", "mkdirSync copyFileSync publishConfigFile publishConfigFile", "data-root only", "Pinned recovery backup archive and record inside the app data root"],
  ["server/fixed-crew/recovery.ts", "mkdirSync mkdirSync mkdirSync publishConfigFile", "data-root only", "Recovery backup and fresh example-project directories before tab watchers; workspaces.json republished in the config dir"],
  ["server/fixed-crew/task-archive-files.ts", "openSync publishConfigFile", "data-root only", "Read-only descriptor; publishImmutable writes archive files under the pinned data root"],
  ["server/fixed-crew/task-archive.ts", "publishConfigFile unlinkSync", "data-root only", "Task archive rollover target and transaction marker removal under root/tasks"],
  ["server/fixed-crew/task-execution.ts", "publishConfigFile", "data-root only", "Execution journal in dataRoot/executions via fileFor"],
  ["server/fixed-crew/task-report-scan.ts", "openSync", "data-root only", "Read-only worker report log descriptor"],
  ["server/fixed-crew/task-revision.ts", "openSync", "outside any watched project folder", "Fingerprint opens project files read-only; never writes them"],
  ["server/fixed-crew/task-scratch-cleanup.ts", "rmdirSync unlinkSync rmdirSync", "attributed", "Each successful file and directory removal calls noteOwnEntryWrite"],
  ["server/fixed-crew/task-scratch-git.ts", "openSync appendFileSync mkdirSync", ".git or .command-center", "Only .git/info/exclude metadata"],
  ["server/fixed-crew/task-scratch.ts", "publishConfigFile publishConfigFile mkdirSync publishConfigFile", "attributed", "Ledger rows publish under dataRoot/scratch (ledgerPath); every created scratch directory in the project calls noteOwnEntryWrite"],
  ["server/fixed-crew/task-store.ts", "publishConfigFile", "data-root only", "Task JSON in the taskDir under dataRoot via fileFor"],
  ["server/folder-activity.ts", "openSync mkdirSync writeFileSync replaceFile unlinkSync", "data-root only", "Read-only CLI-session scan plus config/own-sessions.json persistence"],
  ["server/history.ts", "open", "data-root only", "Read-only log descriptor"],
  ["server/index.ts", "mkdir", "data-root only", "Startup scratch directory"],
  ["server/leader-common/orphans.ts", "unlinkSync", "data-root only", "Registry files in the supplied data-root logs registryDir"],
  ["server/leader-common/process-receipts.ts", "mkdirSync writeFileSynced replaceFile unlinkSync", "data-root only", "Process end/release receipts and temporary files in logs"],
  ["server/leader-common/process-tree.ts", "appendFileSync unlinkSync mkdirSync unlinkSync writeFileSynced replaceFile", "data-root only", "logs/.children registry persistence; append is test-only kill evidence"],
  ["server/main/crew-tools.ts", "open", "outside any watched project folder", "leaderBridge.open is an in-memory capability, not filesystem I/O"],
  ["server/main/fixed-task-actions.ts", "appendFileSync mkdirSync writeFileSync appendFileSync appendFileSync appendFileSync mkdirSync writeFileSync appendFileSync", "data-root only", "Execution logs; Git commands themselves keep existing agent windows"],
  ["server/main/http.ts", "writeFile writeFile", "data-root only", "Paste and file uploads into validated scratch folder"],
  ["server/main/leader-context.ts", "mkdir writeFile writeFile unlink unlink", "data-root only", "Saved leader session logs and briefs under logsDir"],
  ["server/main/uploads.ts", "unlink", "data-root only", "Prunes only generated scratch upload names"],
  ["server/memory/checked-copy.ts", "openSync remove", "attributed", "Read descriptor only; the injected remove(path) call is immediately followed by noteOwnEntryWrite"],
  ["server/memory/files.ts", "writeFileSync mkdirSync openSync openSync writeBytes replaceFile unlinkSync remove unlinkSync", "data-root only", "Memory store writes use dataRoot; project-scoped SafeFiles instances only read; remove is the SafeFiles method declaration"],
  ["server/memory/publish.ts", "mkdirSync openSync writeFileSync replaceFileAsync unlinkSync", "attributed", "Every successful create/write/rename/cleanup calls noteOwnEntryWrite"],
  ["server/project-rules.ts", "openSync writeFileSynced", "attributed", "Existing rules open read-only; writeFileSynced is attributed by both successful added handler outcomes"],
  ["server/requests.ts", "mkdirSync writeFileSynced replaceFile unlinkSync", "data-root only", "requests.json atomic persistence"],
  ["server/runner.ts", "mkdirSync appendFileSync appendFileSync writeFileSync unlinkSync writeFileSync openSync unlinkSync", "data-root only", "Worker logs, stderr and briefs under logsDir"],
  ["server/safe-file.ts", "openSync writeFileSync copyFileSync unlinkSync renameSync renameSync", "attributed", "Generic write/rename helpers: project rules and vault publisher callers attribute; preservation copies are data-root stores only"],
  ["server/settings/opencode/archive.ts", "open createWriteStream", "outside any watched project folder", "Managed CLI release candidate in LOCALAPPDATA/Command Center/tools; archive open is read-only"],
  ["server/settings/opencode/credentials.ts", "openSync", "outside any watched project folder", "Read-only CLI profile auth.json descriptor"],
  ["server/settings/opencode/install.ts", "open writeFile unlink unlink mkdir", "outside any watched project folder", "Managed candidate download and probe home, pinned outside project storage"],
  ["server/settings/opencode/paths.ts", "mkdir mkdir writeFile writeFile rename unlink unlink writeFile rename unlink remove unlink rmdir remove", "outside any watched project folder", "Pinned LOCALAPPDATA/Command Center/tools install candidates and activation descriptors"],
  ["server/settings/cli-install.ts", "remove", "outside any watched project folder", "Installer method declaration for removing the managed CLI; writes nothing itself"],
  ["server/settings/cli-key-store.ts", "remove remove remove", "outside any watched project folder", "Credential store interface, IPC request and in-memory fake; keychain records, not files"],
  ["server/settings/cli-key.ts", "remove", "outside any watched project folder", "store.remove credential call; keychain record, not a file"],
  ["server/settings/opencode/remove.ts", "unlink rmdir rmdir", "outside any watched project folder", "Removal restricted to the same pinned managed CLI installation root"],
  ["server/settings/service.ts", "remove", "outside any watched project folder", "Delegates to the managed CLI installer remove declaration; no file I/O here"],
  ["server/settings/store.ts", "mkdirSync writeFileSynced replaceFile unlinkSync", "data-root only", "settings.json atomic persistence"],
  ["server/settings/vault.ts", "openSync unlink unlink", "attributed", "Successful probe creation, immediate and delayed removal call noteOwnEntryWrite"],
  ["server/test-cli-runner.ts", "appendFileSync", "outside any watched project folder", "Test-only injected record file; disabled in production"],
  ["server/work-rules/store.ts", "publishConfigFile publishConfigFile", "data-root only", "work-rules.json at dataRoot/config, links refused"],
  ["server/workflow-gates/store.ts", "publishConfigFile", "data-root only", "Gate settings file under dataRoot, links refused"],
] as const;

const writer = /\b(mkdirSync|mkdtempSync|writeFileSync|openSync|unlinkSync|rmdirSync|renameSync|rmSync|copyFileSync|cpSync|linkSync|symlinkSync|truncateSync|chmodSync|utimesSync|appendFileSync|createWriteStream|replaceFileAsync|replaceFile|writeFileSynced|publishConfigFile|writeBytes|remove|mkdir|mkdtemp|writeFile|open|unlink|rmdir|rename|rm|copyFile|cp|link|symlink|truncate|chmod|utimes|appendFile)\s*\(/g;
function scan(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => !line.trimStart().startsWith("//")).flatMap((line) =>
    [...line.matchAll(writer)].filter((match) => !/function\s+$/.test(line.slice(0, match.index))).map((match) => match[1]));
}
function serverFiles(dir = "server"): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? serverFiles(path) : entry.name.endsWith(".ts") ? [path] : [];
  });
}
function assertClassified(files: Map<string, string[]>): void {
  const found = [...files].filter(([, matched]) => matched.length);
  assert.ok(found.length, "FOUND nonempty server writer scan");
  const allowed = new Map(calls.map(([file, expected, classification, reason]) => {
    assert.ok(classification.length && reason.length, `classification reason: ${file}`);
    assert.ok(files.has(file), `FOUND classified path: ${file}`);
    return [file, expected.split(" ")] as const;
  }));
  for (const [file, matched] of found) {
    assert.deepEqual(matched, allowed.get(file), `unclassified writer or missing target in ${file}: ${matched.join(", ")}`);
  }
  for (const [file, expected] of allowed) assert.deepEqual(files.get(file), expected, `FOUND every classified call: ${file}`);
}
test("own-write class inventory finds every target and rejects unclassified writer calls", () => {
  for (const [file, target, classification, reason] of inventory) {
    const text = sourceText(file);
    assert.ok(text.includes(target), `FOUND required: ${file}: ${target}`);
    assert.ok(classification.length && reason.length, `classified: ${file}: ${target}`);
  }
  const files = new Map(serverFiles().map((file) => [file, scan(readFileSync(file, "utf8"))]));
  assertClassified(files);
  assert.throws(() => assertClassified(new Map()), /FOUND nonempty/, "empty scan must go RED");
  const unknown = "server/unclassified-negative-control.ts";
  assert.throws(() => assertClassified(new Map([...files, [unknown, scan('renameSync("a", "b");')]])),
    /unclassified writer.*unclassified-negative-control/, "new writer file must go RED");
  const extra = new Map(files);
  extra.set("server/changes.ts", scan(readFileSync("server/changes.ts", "utf8") + '\nwriteFileSync("unexpected", "bytes");'));
  assert.throws(() => assertClassified(extra), /unclassified writer.*server\/changes.ts/, "new call in a classified file must go RED");
  for (const [file, call] of [
    ["server/fixed-crew/task-scratch.ts", 'publishConfigFile("bytes", "tab-folder-file");'],
    ["server/project-rules.ts", 'writeFileSynced("tab-folder-file", "bytes");'],
    ["server/config-files.ts", 'cp' + 'Sync("source", "tab-folder-file");'],
  ] as const) {
    const wrapped = new Map(files);
    wrapped.set(file, scan(readFileSync(file, "utf8") + `\n${call}`));
    assert.throws(() => assertClassified(wrapped), new RegExp(`unclassified writer.*${file}`), `extra ${call} in a classified file must go RED`);
  }
  assert.deepEqual(scan("function publishConfigFile(a) {}\nwriteBytes(fd, b);\nremove(a);\nlinkSync(a, b);"), ["writeBytes", "remove", "linkSync"], "declaration filter and restored names");
  const watcher = sourceText("server/folder-activity.ts");
  assert.ok(watcher.includes(".command-center"), "existing handover exclusion retained");
  assert.ok(readFileSync(new URL("../electron/memory-export.js", import.meta.url), "utf8").length > 0, "KNOWN GAP file exists");
});


test("every own-write mutation setter target is FOUND exactly once", () => {
  assert.ok(folderOwnWritesMutations.length >= 25, "mutation inventory must not be empty");
  for (const [name, file, from, , catching] of folderOwnWritesMutations) {
    const source = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    assert.ok(from.length > 0, `${name}: nonempty target`);
    assert.equal(source.split(from).length - 1, 1, `${name}: FOUND exactly once in ${file}`);
    assert.ok(readFileSync(catching, "utf8").length > 0, `${name}: catching file FOUND`);
  }
});
