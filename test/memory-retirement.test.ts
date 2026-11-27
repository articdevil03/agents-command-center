import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { memoryStoreFor } from "../server/memory/store.ts";
import { loadFixed, fixedCreation, connect, tick, waitFor } from "./round2-helpers.ts";

const notesOf = (server: any, tabId: string): string | undefined => server.stateMessage().projects.flatMap((project: any) => project.tabs).find((tab: any) => tab.id === tabId)?.notes?.content;
const tabIds = (server: any) => server.getWorkspaces().projects.flatMap((project: any) => project.tabs.map((tab: any) => tab.id));

test("MM retirement: a tab id that only has saved notes cannot be given to a new tab, and its notes stay for the owner", async () => {
  const server = await loadFixed({ skipHealth: true }), ws = connect(server), store = memoryStoreFor(server.testRoot);
  store.addNote("alpha-ghost", 0, { title: "Kept", body: "owner text" });
  assert.equal(existsSync(path.join(server.testRoot, "chats", "alpha-ghost.jsonl")), false, "no chat, task or log history: memory is the only history");
  ws.message({ ...fixedCreation(), type: "addTab", projectId: "alpha", tabId: "alpha-ghost", name: "Ghost", folder: "C:/work/extra" });
  assert.match(ws.messages.at(-1).message, /tab id was used before and still has history: alpha-ghost/);
  assert.equal(tabIds(server).includes("alpha-ghost"), false);
  ws.message({ ...fixedCreation(), type: "addTab", projectId: "alpha", tabId: "alpha-clean", name: "Clean", folder: "C:/work/extra" });
  assert.equal(tabIds(server).includes("alpha-clean"), true, "an id with no memory is still fine");
  const kept = store.read("alpha-ghost");
  assert.ok(kept.available && kept.memory.notes[0].body === "owner text", "the refused add left the notes intact");
  assert.equal(store.read("alpha-clean").available && (store.read("alpha-clean") as any).exists, false, "the new tab got none of them");
  assert.equal(store.listTabs().some((row) => row.tabId === "alpha-ghost"), true, "the retained tab is still listed for the owner");
});

test("MM retirement: a handover the owner deleted stays hidden in the sidebar, and a tab without that mark still shows its notes", async () => {
  const server = await loadFixed({ skipHealth: true }), ws = connect(server), store = memoryStoreFor(server.testRoot);
  store.update("beta-dev", null, (memory) => { memory.handoverSuppressed = true; });
  ws.message({ type: "hello" }); await tick();
  server.noteReads.length = 0; server.detailReads.length = 0;
  ws.message({ type: "selectTab", tabId: "beta-dev" });
  await waitFor(() => server.detailReads.includes(server.fixtureFolders["beta-dev"]), "beta-dev details were refreshed");
  await tick(20);
  assert.equal(server.noteReads.includes(server.fixtureFolders["beta-dev"]), false, "a deleted handover is not read at all, so the shared file cannot come back");
  assert.equal(notesOf(server, "beta-dev"), "", "its notes are empty");
  ws.message({ type: "selectTab", tabId: "alpha-dev" });
  await waitFor(() => server.noteReads.includes(server.fixtureFolders["alpha-dev"]), "the other tab is read");
  await waitFor(() => notesOf(server, "alpha-dev") === "notes of alpha-dev", "the unmarked tab still shows its notes");
  assert.equal(readFileSync(path.join(server.testRoot, "config", "memory", "tab-beta-dev.json"), "utf8").includes('"handoverSuppressed": true'), true);
});
