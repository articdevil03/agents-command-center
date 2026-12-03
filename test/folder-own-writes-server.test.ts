import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { boot, client, sleep, TAB_A, type Server } from "./pack9-server-helpers.ts";
import { probe } from "./folder-own-writes-probe.ts";

const expected = (name: string) => [`This folder is the ${name} project.`, "Work only on this project, inside this folder.",
  "Do not read or change files outside this folder unless the user names them.", "Keep this project's notes and progress in this folder.", ""].join("\r\n");
async function delivered(server: Server, folder: string, filename: string) {
  for (let n = 0; n < 160; n++) {
    const names: string[] = await probe(server, "events", folder);
    if (names.some((name) => name.endsWith(filename))) { await sleep(150); return; }
    await sleep(25);
  }
  assert.fail(`native watcher did not deliver ${filename}`);
}

test("enabled real addProject and addTab own their actual rules path; another file still holds Chat and Run", { timeout: 90000 }, async () => {
  const server = await boot({ env: { CC_OWN_WRITE_PROBE: "1", NODE_OPTIONS: `--import ${new URL("./folder-own-writes-probe.ts", import.meta.url).href}` },
    tabs: (work) => {
      for (const name of ["project", "project-tab", "extra-tab"]) mkdirSync(join(work, name));
      return [{ id: TAB_A, folder: work }];
    } });
  const c = await client(server);
  try {
    const project = join(server.work, "project"), folder = join(server.work, "project-tab"), extra = join(server.work, "extra-tab");
    for (const target of [server.work, folder, extra]) await probe(server, "watch", target);
    c.send({ type: "addProject", requestId: "own-project", id: "own-project", tabId: "own-project-development", name: "Own project", folder: project, tabFolder: folder,
      fixedCrewVersion: 1, crewChoices: {}, autoAssign: false, projectOnly: true });
    const rules = await c.wait(() => c.messages.find((m) => m.type === "projectRules" && m.tabId === "own-project-development"), "project rules");
    assert.equal(rules.outcome, "added");
    assert.equal(readFileSync(join(folder, "AGENTS.md"), "utf8"), expected("Own project"));
    await delivered(server, folder, "AGENTS.md");
    assert.deepEqual(await probe(server, "outside", folder), [], "addProject rules are app-owned");
    assert.deepEqual(await probe(server, "outside", server.work), [], "parent watcher agrees");
    c.send({ type: "addTab", requestId: "own-tab", projectId: "own-project", tabId: "own-extra", name: "Extra", folder: extra,
      fixedCrewVersion: 1, crewChoices: {}, autoAssign: false, projectOnly: true });
    const tabRules = await c.wait(() => c.messages.find((m) => m.type === "projectRules" && m.tabId === "own-extra"), "tab rules");
    assert.equal(tabRules.outcome, "added");
    assert.equal(readFileSync(join(extra, "AGENTS.md"), "utf8"), expected("Own project"));
    await delivered(server, extra, "AGENTS.md");
    assert.deepEqual(await probe(server, "outside", extra), [], "addTab rules are app-owned");
    assert.deepEqual(await probe(server, "outside", server.work), [], "both writes quiet in parent");
    writeFileSync(join(folder, "outside.txt"), "real outsider during the rules lease");
    await delivered(server, folder, "outside.txt");
    assert.equal((await probe(server, "outside", folder))[0]?.sessionKey, "files-changed", "a different file in the leased folder remains outside");
    assert.equal((await probe(server, "outside", server.work))[0]?.sessionKey, "files-changed", "different file remains outside");
    assert.equal((await c.chat(TAB_A, "must hold")).held, true, "Chat is held before any leader window opens");
    const start = c.messages.length;
    c.send({ type: "run", tabId: TAB_A, slot: "coder", prompt: "must hold" });
    const answer = await c.wait(() => c.messages.slice(start).find((m) => ["folderBusy", "fixedRunRequested", "error"].includes(m.type)), "Run answer");
    assert.equal(answer.type, "folderBusy", "Run is held");
  } finally { c.close(); await server.stop(); assert.notEqual(server.child.exitCode ?? server.child.signalCode, null); }
});

for (const handler of ["addProject", "addTab"] as const) for (const outcome of ["ours", "other", "failed", "unticked"] as const) {
  test(`real ${handler} rules outcome ${outcome} does not exempt a later AGENTS.md edit`, { timeout: 60000 }, async () => {
    const server = await boot({ env: { CC_OWN_WRITE_PROBE: "1", NODE_OPTIONS: `--import ${new URL("./folder-own-writes-probe.ts", import.meta.url).href}` },
      tabs: (work) => {
        const folder = join(work, "target"); mkdirSync(folder);
        if (outcome === "ours" || outcome === "other") writeFileSync(join(folder, "AGENTS.md"), outcome === "ours" ? expected("Existing") : "foreign rules");
        return [{ id: TAB_A, folder: work }];
      } });
    const c = await client(server), folder = join(server.work, "target");
    try {
      await probe(server, "watch", folder);
      await probe(server, "observe", folder);
      if (outcome === "failed") await probe(server, "failRules", folder);
      c.send({ type: handler, requestId: "outcome", ...(handler === "addProject" ? { id: "outcome-project" } : { projectId: "p9" }), tabId: "outcome", name: "Outcome", folder,
        fixedCrewVersion: 1, crewChoices: {}, autoAssign: false, projectOnly: outcome !== "unticked" });
      await c.wait(() => c.state().projects.flatMap((p: any) => p.tabs).find((t: any) => t.id === "outcome"), "saved tab");
      if (outcome !== "unticked") {
        const result = await c.wait(() => c.messages.find((m) => m.type === "projectRules"), "rules result");
        assert.equal(result.outcome, outcome);
      }
      await probe(server, "restoreRules", folder);
      writeFileSync(join(folder, "AGENTS.md"), "outside edit");
      await delivered(server, folder, "AGENTS.md");
      assert.equal((await probe(server, "observedOutside", folder))[0]?.sessionKey, "files-changed", `${handler} ${outcome} gains no exemption in a different observer`);
    } finally { c.close(); await server.stop(); assert.notEqual(server.child.exitCode ?? server.child.signalCode, null); }
  });
}
