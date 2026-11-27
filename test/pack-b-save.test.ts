import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, linkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratchDir, importWithTempDataRoot } from "./temp-root.ts";
const { modules: { loadFixed, connect, tick, waitFor } } = await importWithTempDataRoot(() => import("./round2-helpers.ts"));
const { modules: { publishHandover } } = await importWithTempDataRoot(() => import("../server/main/save-handover.ts"));
const { vaultHandoverPath } = await import("../server/vault.ts");

async function fixture(t: any, mode = "accept", vault = false, overrides = {}) {
  const f = await loadFixed({ skipHealth: true, hangSave: true, ...overrides });
  const ws = connect(f), tabId = "alpha-dev";
  const vaultRoot = vault ? scratchDir("cc-b5-vault-") : null;
  f.settingsService.state.vault.path = vaultRoot;
  f.settingsService.state.permissionModes[tabId] = mode;
  ws.message({ type: "chat", tabId, text: "current work" }); await tick(30);
  t.after(async () => { for (const id of [...f.leaders.keys()]) f.stopLeaderSession(id, true); await f.flush(); });
  const tab = () => f.stateMessage().projects[0].tabs[0];
  const local = join(tab().folder, ".command-center", tabId, "RESUME.md");
  const start = async (targetTab = tabId) => {
    ws.message({ type: "save", tabId: targetTab }); await tick(2);
    const prompt = f.chats.at(-1).text;
    const requestId = prompt.match(/with requestId ([a-f0-9-]+)\./)?.[1];
    assert.ok(requestId, `FOUND Save request ID: ${prompt}`);
    const spec = f.fixedLeaderSpecs(targetTab, f.leaderInstances.get(targetTab)).find((s: any) => s.name === "submit_handover");
    assert.ok(spec, "FOUND registered submit_handover");
    return { requestId, submit: (content = "new handover") => spec.handler({ requestId, content }) };
  };
  const finish = async (targetTab = tabId) => {
    const index = f.leaderCreates.findLastIndex((leader: any) => leader.folder === f.tabLocation(targetTab)?.tab.folder);
    f.leaderHandles[index].callbacks.onDone(); await f.flush();
  };
  return { f, ws, tabId, tab, local, vaultRoot, start, finish };
}

test("B5 vault destinations preserve sibling and foreign owners, replace the same tab and accept legacy files", async (t) => {
  const x = await fixture(t, "accept", true);
  x.f.tabLocation(x.tabId).tab.name = "Notes A";
  const save = async (tabId: string, text: string) => {
    const receipt = JSON.parse((await (await x.start(tabId)).submit(text)).content[0].text);
    await x.finish(tabId); assert.equal(receipt.vault.status, "saved", JSON.stringify(receipt.vault)); return receipt.vault.path;
  };
  const first = await save(x.tabId, "first tab bytes\r\n"); const firstBytes = readFileSync(first);
  const other = "alpha-design"; x.f.tabLocation(other).tab.name = "Notes  A";
  x.ws.message({ type: "chat", tabId: other, text: "second work" }); await tick(30);
  const second = await save(other, "second tab bytes"); const secondBytes = readFileSync(second);
  assert.notEqual(first, second); assert.deepEqual(readFileSync(first), firstBytes, "Notes A survives Notes  A byte for byte");
  assert.deepEqual(readFileSync(second), secondBytes);
  x.f.chatStore.appendMessage(x.tabId, "user", "more work");
  assert.equal(await save(x.tabId, "updated first"), first, "same tab replaces its stable destination");
  assert.deepEqual(readFileSync(second), secondBytes, "second handover survives the first tab update");
  assert.match(readFileSync(first, "utf8"), /projectId: "alpha"\ntabId: "alpha-dev"/);
  assert.equal(readdirSync(dirname(first)).length, 2, "same tab Save creates no extra file");
  writeFileSync(first, "---\ntype: command-center-handover\n---\nlegacy");
  x.f.chatStore.appendMessage(x.tabId, "user", "legacy update");
  assert.equal(await save(x.tabId, "legacy replaced"), first);
  const foreign = '---\ntype: command-center-handover\nprojectId: "alpha"\ntabId: "foreign"\n---\nKEEP';
  writeFileSync(first, foreign); x.f.chatStore.appendMessage(x.tabId, "user", "foreign collision");
  const distinct = await save(x.tabId, "mine"); assert.notEqual(distinct, first);
  assert.equal(readFileSync(first, "utf8"), foreign, "a different-owner file is NEVER overwritten");
  writeFileSync(distinct, foreign); x.f.chatStore.appendMessage(x.tabId, "user", "second collision");
  const refused = JSON.parse((await (await x.start()).submit("refused")).content[0].text); await x.finish();
  assert.equal(refused.vault.status, "failed"); assert.equal(readFileSync(distinct, "utf8"), foreign);
  x.f.tabLocation(x.tabId).tab.name = "Legacy Label";
  const oldPath = vaultHandoverPath(x.vaultRoot!, x.f.tabLocation(x.tabId).project.name, "Legacy Label", true);
  mkdirSync(dirname(oldPath), { recursive: true });
  writeFileSync(oldPath, "---\ntype: command-center-handover\n---\nold install");
  x.f.chatStore.appendMessage(x.tabId, "user", "update old install handover");
  assert.equal(await save(x.tabId, "legacy path replaced"), oldPath, "an earlier install's legacy file is replaced in place");
  assert.match(readFileSync(oldPath, "utf8"), /tabId: "alpha-dev"/);
});

test("B5 eligibility and onSave use identical refusal reasons; duplicate and unchanged Saves are calm", async (t) => {
  const x = await fixture(t);
  assert.equal(x.tab().save.state, "ready"); assert.equal(x.tab().save.eligible, true);
  for (const cause of ["read-first", "replacement", "no-leader", "nothing-new", "unreadable-chat"] as const) {
    const leader = x.f.leaders.get(x.tabId);
    const signature = x.f.fixedLeaderSettings.get(x.tabId);
    const counters = x.f.chatStore.counters;
    if (cause === "read-first") x.f.pendingHandoverReads.add(x.tabId);
    if (cause === "replacement") x.f.fixedLeaderSettings.set(x.tabId, "changed Leader settings");
    if (cause === "no-leader") x.f.leaders.delete(x.tabId);
    if (cause === "nothing-new") x.f.chatStore.markSaved(x.tabId, x.f.chatStore.counters(x.tabId).revision);
    if (cause === "unreadable-chat") x.f.chatStore.counters = () => { throw new Error("unreadable transcript"); };
    const state = x.tab().save;
    assert.equal(state.state, cause === "replacement" ? "read-first" : cause); assert.equal(state.eligible, false); assert.ok(state.reason);
    x.ws.message({ type: "save", tabId: x.tabId });
    assert.equal(x.ws.messages.at(-1).message, state.reason);
    assert.equal(x.ws.messages.at(-1).type, cause === "nothing-new" ? "chatNotice" : "error");
    x.f.pendingHandoverReads.delete(x.tabId); x.f.leaders.set(x.tabId, leader);
    x.f.fixedLeaderSettings.set(x.tabId, signature);
    x.f.chatStore.counters = counters;
  }
  x.f.chatStore.appendMessage(x.tabId, "user", "more work");
  const save = await x.start(); assert.equal(x.tab().save.state, "saving");
  x.ws.message({ type: "save", tabId: x.tabId }); assert.equal(x.ws.messages.at(-1).type, "chatNotice");
  assert.equal(x.ws.messages.at(-1).message, x.tab().save.reason);
  await save.submit(); await x.finish();
  assert.equal(x.tab().save.state, "nothing-new");
  x.ws.message({ type: "save", tabId: "missing" }); assert.match(x.ws.messages.at(-1).message, /unknown tab/);
});

test("B5 server publishes only derived paths; receipt and history precede saved", async (t) => {
  const x = await fixture(t, "bypass", true);
  const save = await x.start();
  const reply = await save.submit("# decisions\nOnly the app chooses destinations.");
  const receipt = JSON.parse(reply.content[0].text);
  assert.equal(receipt.local.status, "saved"); assert.equal(receipt.vault.status, "saved", JSON.stringify(receipt.vault));
  assert.equal(receipt.local.path, x.local);
  assert.equal(receipt.vault.path.startsWith(join(x.vaultRoot!, "Command Center")), true);
  assert.equal(receipt.dailyLink.status, "skipped");
  assert.equal(readFileSync(x.local, "utf8"), "# decisions\nOnly the app chooses destinations.");
  assert.match(readFileSync(receipt.vault.path, "utf8"), /^---\ntype: command-center-handover/);
  assert.deepEqual(JSON.parse(JSON.stringify(x.tab().saveReceipt)), receipt, "receipt setter reaches page state");
  assert.equal(x.ws.messages.some((r: any) => r.type === "saved"), false);
  let historyAtSaved = false;
  const send = x.ws.send;
  x.ws.send = (raw: string) => { if (JSON.parse(raw).type === "saved") historyAtSaved = readdirSync(join(x.f.testRoot, "logs")).some((name) => name.endsWith(".brief.txt")); send(raw); };
  await x.finish(); assert.equal(historyAtSaved, true);
  assert.deepEqual(x.ws.messages.find((r: any) => r.type === "saved").receipt, receipt);
  await assert.rejects(save.submit(), /matching Save request/);
});

test("B5 published receipt survives a subsequent Leader reply error", async (t) => {
  const x = await fixture(t), save = await x.start();
  await save.submit("published before reply failure");
  x.f.leaderHandles.at(-1).callbacks.onError("vendor reply failed"); await x.f.flush();
  assert.equal(readFileSync(x.local, "utf8"), "published before reply failure");
  assert.equal(x.ws.messages.some((message: any) => message.type === "saved"), true, "published receipt remains a successful Save");
});

test("B5 Ask requires owner approval for project and vault; Deny and Stop publish nothing, Allow publishes", async (t) => {
  for (const decision of ["deny", "stop", "allow"]) {
    const x = await fixture(t, "ask", true), save = await x.start();
    const result = save.submit(); const settled = result.then(() => true, () => false);
    await tick(5);
    const card: any = [...x.f.pendingApprovals.values()][0];
    assert.ok(card, "vault publication must have an owner approval card"); assert.equal(card.tool, "Write");
    assert.equal(x.tab().save.state, "waiting-approval");
    const reason = x.tab().save.reason; x.ws.message({ type: "save", tabId: x.tabId }); assert.equal(x.ws.messages.at(-1).message, reason);
    assert.equal(x.ws.messages.at(-1).type, "chatNotice", "a duplicate Save stays calm while its approval waits");
    assert.equal(existsSync(x.local), false, "approval pending leaves all destinations unchanged");
    if (decision === "stop") x.f.stopLeaderSession(x.tabId, true); else card.settle(decision === "allow");
    assert.equal(await settled, decision === "allow");
    assert.equal(existsSync(x.local), decision === "allow");
    if (decision !== "stop") await x.finish(); else await x.f.flush();
  }
});

test("B5 vault failure is separate from local success; local failure preserves old bytes", async (t) => {
  const x = await fixture(t, "bypass", true);
  writeFileSync(join(x.vaultRoot!, "Command Center"), "blocked vault parent");
  const save = await x.start(); const receipt = JSON.parse((await save.submit()).content[0].text);
  assert.equal(receipt.local.status, "saved"); assert.equal(receipt.vault.status, "failed");
  await x.finish(); assert.equal(x.tab().vaultCopyNeedsAttention, true); assert.ok(x.f.stateMessage());
  const y = await fixture(t);
  mkdirSync(dirname(y.local), { recursive: true }); writeFileSync(y.local, "PREVIOUS handover");
  const old = readFileSync(y.local);
  const second = await y.start();
  // Invalid content is refused before touching the old destination.
  for (const invalid of ["", "\u0000", "x".repeat(100_001), "\u2603".repeat(40_000), {}]) {
    await assert.rejects(second.submit(invalid as any), /text/); assert.deepEqual(readFileSync(y.local), old);
  }
  await y.finish(); assert.equal(y.ws.messages.some((r: any) => r.type === "saved"), false);
});

test("B5 automatic Save turn waits for its app-owned approval before finishing", async (t) => {
  const f = await loadFixed({ skipHealth: true, writeHandover: true }), ws = connect(f);
  t.after(async () => { f.stopLeaderSession("alpha-dev", true); await f.flush(); });
  ws.message({ type: "chat", tabId: "alpha-dev", text: "work" }); await tick(30);
  f.settingsService.state.permissionModes["alpha-dev"] = "ask";
  ws.message({ type: "save", tabId: "alpha-dev" });
  await waitFor(() => f.pendingApprovals.size === 1, "Save owner approval"); await tick(20);
  assert.equal(f.activeLeaderTurns.has("alpha-dev"), true, "the Leader waits for its app operation result");
  assert.equal(ws.messages.some((r: any) => r.type === "saved"), false);
  const card: any = [...f.pendingApprovals.values()][0]; card.settle(true);
  await waitFor(() => ws.messages.some((r: any) => r.type === "saved"), "Save after Allow");
});

test("B5 failed publication before final rename preserves the previous handover byte for byte and removes its temp file", async () => {
  const folder = scratchDir("cc-b5-publication-"), destination = join(folder, "RESUME.md");
  writeFileSync(destination, "previous bytes\r\n\u2603"); const previous = readFileSync(destination);
  let checks = 0;
  await assert.rejects(publishHandover(destination, "replacement", () => { if (++checks === 2) throw new Error("Publication cancelled before rename"); }), /cancelled/);
  assert.deepEqual(readFileSync(destination), previous, "previous handover stays intact until the final rename");
  assert.deepEqual(readdirSync(folder), ["RESUME.md"], "no temporary file left after failed publication");
});

test("B5 local write failure preserves previous bytes while a successful vault copy is reported separately", async (t) => {
  let writes = 0;
  const x = await fixture(t, "bypass", true, { publicationWrite: (...args: any[]) => {
    if (typeof args[0] === "number" && ++writes === 1) throw new Error("Injected local disk write failure");
    return (writeFileSync as any)(...args);
  } });
  mkdirSync(dirname(x.local), { recursive: true }); writeFileSync(x.local, "old handover bytes");
  const old = readFileSync(x.local), save = await x.start();
  const receipt = JSON.parse((await save.submit()).content[0].text);
  assert.equal(receipt.local.status, "failed"); assert.match(receipt.local.reason, /local disk write failure/);
  assert.deepEqual(readFileSync(x.local), old, "failed local write preserves PREVIOUS handover byte for byte");
  assert.equal(receipt.vault.status, "saved"); assert.match(readFileSync(receipt.vault.path, "utf8"), /new handover/);
  await x.finish(); assert.equal(x.ws.messages.some((r: any) => r.type === "saved"), false);
});

for (const cause of ["clear", "undo", "folder", "leader", "new-save"] as const) test(`B5 stale ${cause} result writes nothing`, async (t) => {
  const x = await fixture(t), old = await x.start();
  if (cause === "clear" || cause === "undo") {
    x.ws.message({ type: "clear", tabId: x.tabId }); await x.f.flush();
    if (cause === "undo") x.ws.message({ type: "undoClear", tabId: x.tabId });
  }
  if (cause === "folder") x.f.tabLocation(x.tabId).tab.folder = scratchDir("cc-b5-moved-");
  if (cause === "leader") x.f.leaderInstances.set(x.tabId, {});
  if (cause === "new-save") {
    await x.finish(); x.f.chatStore.appendMessage(x.tabId, "user", "new work"); await x.start();
  }
  await assert.rejects(old.submit(), /matching|current|received/);
  assert.equal(existsSync(x.local), false);
});

test("B5 Plan saves local only; linked destinations refused without touching their targets", async (t) => {
  const x = await fixture(t, "plan", true);
  assert.equal(x.tab().save.state, "plan-local-only"); assert.match(x.tab().save.reason, /project only/);
  const receipt = JSON.parse((await (await x.start()).submit()).content[0].text);
  assert.equal(receipt.local.status, "saved"); assert.equal(receipt.vault.status, "skipped");
  assert.deepEqual(readdirSync(x.vaultRoot!), []); await x.finish();
  x.f.vaultSaveRetries.set(x.tabId, { revision: x.f.chatStore.counters(x.tabId).revision, path: join(x.vaultRoot!, "retry.md") });
  assert.equal(x.tab().save.state, "nothing-new", "a vault retry cannot repeatedly enable an unchanged local Plan Save");
  const y = await fixture(t), outside = scratchDir("cc-b5-link-");
  const parent = dirname(dirname(y.local)); mkdirSync(dirname(parent), { recursive: true }); symlinkSync(outside, parent, "junction");
  const refused = JSON.parse((await (await y.start()).submit()).content[0].text);
  assert.equal(refused.local.status, "failed"); assert.match(refused.local.reason, /links|junctions/);
  assert.deepEqual(readdirSync(outside), []); await y.finish();
});

test("B5 a junction in the configured vault root is refused before publication", async (t) => {
  const x = await fixture(t, "bypass", true), outside = scratchDir("cc-b5-vault-target-");
  const alias = join(scratchDir("cc-b5-vault-alias-"), "vault"); symlinkSync(outside, alias, "junction");
  x.f.settingsService.state.vault.path = alias;
  x.ws.message({ type: "chat", tabId: x.tabId, text: "read the configured vault before Save" }); await tick(30);
  const receipt = JSON.parse((await (await x.start()).submit()).content[0].text);
  assert.equal(receipt.local.status, "saved"); assert.equal(receipt.vault.status, "failed", "canonical discovery must not conceal a configured junction");
  assert.match(receipt.vault.reason, /links|junctions/); assert.deepEqual(readdirSync(outside), []);
  await x.finish();
});

test("B5 Clear during publication retry preserves the previous handover and removes the temp file", async (t) => {
  const x = await fixture(t), save = await x.start();
  mkdirSync(dirname(x.local), { recursive: true }); writeFileSync(x.local, "previous bytes");
  const fs = await import("node:fs"), { syncBuiltinESMExports } = await import("node:module");
  const original = fs.default.renameSync; let blocked = false;
  fs.default.renameSync = ((from: any, to: any) => {
    if (String(to) === x.local && !blocked) { blocked = true; throw Object.assign(new Error("Transient reader lock"), { code: "EPERM" }); }
    return original(from, to);
  }) as typeof original; syncBuiltinESMExports();
  try {
    const publishing = save.submit("replacement bytes"); assert.equal(blocked, true);
    x.ws.message({ type: "clear", tabId: x.tabId });
    await assert.rejects(publishing, /current|matching/);
    assert.equal(readFileSync(x.local, "utf8"), "previous bytes");
    assert.deepEqual(readdirSync(dirname(x.local)), ["RESUME.md"]);
  } finally { fs.default.renameSync = original; syncBuiltinESMExports(); }
});

test("B5 Auto-accept saves inside the connected vault without a card; Ask still asks", async (t) => {
  const x = await fixture(t, "accept", true), save = await x.start();
  const receipt = JSON.parse((await save.submit()).content[0].text);
  assert.equal(x.f.pendingApprovals.size, 0);
  assert.equal(receipt.local.status, "saved"); assert.equal(receipt.vault.status, "saved");
  await x.finish();
});

test("B5 a new failed Save clears the previous receipt and tab removal clears receipts", async (t) => {
  const x = await fixture(t), first = await x.start(); await first.submit(); await x.finish();
  assert.ok(x.tab().saveReceipt);
  x.f.chatStore.appendMessage(x.tabId, "user", "more work");
  await x.start(); assert.equal(x.tab().saveReceipt, null, "new Save must clear stale receipt");
  await x.finish(); assert.equal(x.tab().saveReceipt, null, "failed Save must not reuse old receipt");
  x.f.chatStore.appendMessage(x.tabId, "user", "another change");
  await (await x.start()).submit(); await x.finish(); assert.ok(x.tab().saveReceipt);
  const { saveReceipts } = await import("../server/main/save-handover.ts");
  x.ws.message({ type: "removeTab", tabId: x.tabId }); await x.f.flush();
  assert.equal(x.f.tabLocation(x.tabId), null);
  assert.equal(saveReceipts.has(x.tabId), false, "removed tab must clear its receipt");
});

test("B5 hardlinked handover leaf is refused and both existing file names keep their bytes", async () => {
  const folder = scratchDir(), original = join(folder, "owner.md"), destination = join(folder, "RESUME.md");
  writeFileSync(original, "owner bytes"); linkSync(original, destination);
  await assert.rejects(publishHandover(destination, "replacement", () => {}), /links or junctions/);
  assert.equal(readFileSync(original, "utf8"), "owner bytes"); assert.equal(readFileSync(destination, "utf8"), "owner bytes");
  assert.deepEqual(readdirSync(folder).sort(), ["RESUME.md", "owner.md"]);
});

for (const change of ["vault", "mode"]) test("B5 changing " + change + " while Save approval waits publishes nothing", async (t) => {
  const x = await fixture(t, "ask", true), save = await x.start(), publishing = save.submit();
  const rejected = assert.rejects(publishing, /no longer current/);
  await tick(5); const card: any = [...x.f.pendingApprovals.values()][0]; assert.ok(card);
  card.settle(true);
  if (change === "vault") x.f.settingsService.state.vault.path = scratchDir();
  else x.f.settingsService.state.permissionModes[x.tabId] = "plan";
  await rejected;
  assert.equal(existsSync(x.local), false); assert.deepEqual(readdirSync(x.vaultRoot!), []);
  await x.finish(); assert.equal(x.ws.messages.some((message: any) => message.type === "saved"), false);
});
