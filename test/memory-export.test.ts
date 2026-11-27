import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import unzipper from "unzipper";
import { createMemoryStore, memoryStoreFor } from "../server/memory/store.ts";
import { buildMemoryExport, safeFileBase, type ExportTab } from "../server/memory/export.ts";
import { leftOutHeader } from "../server/main/memory-export.ts";
import type { HandoverContext } from "../server/memory/handovers.ts";
import { scratchDir } from "./temp-root.ts";
import { APP_KEY, HOST, PORT, request, root as httpRoot } from "./http-helpers.ts";

const WHEN = new Date(Date.UTC(2026, 10, 26, 13, 45, 30));
const CANARY = { chat: "CANARY-TRANSCRIPT-91ab", settings: "CANARY-SETTINGS-77cd", cred: "CANARY-CREDENTIAL-55ef", rule: "CANARY-WORKRULE-33aa", vault: "CANARY-VAULTWRAP-11bb", receipt: "CANARY-RECEIPT-99dd" };
async function extract(zip: Buffer) {
  const directory = await unzipper.Open.buffer(zip);
  return Promise.all(directory.files.map(async (entry: any) => ({ path: entry.path as string, text: (await entry.buffer()).toString("utf8") })));
}
const bodyOf = async (zip: Buffer) => Object.fromEntries((await extract(zip)).map((entry) => [entry.path, entry.text]));

// A data root with every kind of private file next to the memory, each carrying its own canary, plus a project folder with a handover.
function world(tabs = ["alpha-dev"]) {
  const dataRoot = scratchDir("cc-mm3-data-"), folder = scratchDir("cc-mm3-proj-");
  for (const [dir, name, text] of [["chats", "alpha-dev.json", CANARY.chat], ["config", "settings.json", CANARY.settings], ["config", "credentials.json", CANARY.cred], ["config", "work-rules.json", CANARY.rule]] as const) {
    mkdirSync(join(dataRoot, dir), { recursive: true }); writeFileSync(join(dataRoot, dir, name), `{"x":"${text}"}`);
  }
  const vault = scratchDir("cc-mm3-vault-");
  writeFileSync(join(vault, "alpha-dev.md"), `---\nproject: x\nnote: ${CANARY.vault}\n---\nHANDOVER BODY\n`);
  const store = memoryStoreFor(dataRoot);
  const ctxOf = (tabId: string): HandoverContext => ({ dataRoot, tabId, folder, projectId: "p1", projectName: "P", tabName: tabId, vaultRoot: null });
  const handover = (tabId: string, text: string) => { mkdirSync(join(folder, ".command-center", tabId), { recursive: true }); writeFileSync(join(folder, ".command-center", tabId, "RESUME.md"), text); };
  const plan = (ids = tabs): ExportTab[] => ids.map((tabId) => ({ tabId, ctx: ctxOf(tabId) }));
  return { dataRoot, folder, store, ctxOf, handover, plan, vault };
}
const add = (store: ReturnType<typeof createMemoryStore>, tab: string, title: string, body: string) => store.addNote(tab, store.currentRevision(tab), { title, body });

test("MM export: only Markdown note bodies and the project handover are included, byte for byte; no canary from any other file or field appears anywhere", async () => {
  const w = world();
  w.handover("alpha-dev", "# Handover\r\nproject copy body\n");
  add(w.store, "alpha-dev", "Plan ☃", "line one\r\nline two \u{1F600}\n\ttab");
  // A receipt and a pending copy with canary text: private bookkeeping that must never be exported.
  w.store.update("alpha-dev", null, (m) => {
    m.receipt = { projectPath: `C:/p/${CANARY.receipt}/RESUME.md`, projectHash: "a".repeat(64), projectId: "p1", vaultPath: `C:/v/${CANARY.receipt}.md`, vaultHash: "b".repeat(64), savedAt: "2026-11-26T00:00:00Z" };
    m.pendingCopies.push({ id: "pc1", kind: "vault", action: "write", path: `C:/v/${CANARY.receipt}.md`, expectHash: null, reason: CANARY.receipt, at: "2026-11-26T00:00:00Z" });
  });
  const result = buildMemoryExport(w.dataRoot, w.plan(), false, WHEN);
  assert.ok(result.ok, JSON.stringify(result));
  const files = await bodyOf(result.bytes);
  assert.deepEqual(Object.keys(files).sort(), ["Latest handover.md", "Plan ☃.md"]);
  assert.equal(files["Plan ☃.md"], "line one\r\nline two \u{1F600}\n\ttab");
  assert.equal(files["Latest handover.md"], "# Handover\r\nproject copy body\n");
  const everything = result.bytes.toString("latin1") + JSON.stringify(files);
  for (const [what, canary] of Object.entries(CANARY)) assert.equal(everything.includes(canary), false, `${what} canary never appears in the export`);
  assert.equal(everything.includes("project: x"), false, "no vault frontmatter wrapper");
  assert.equal(result.files.every((name) => name.endsWith(".md")), true);
});

test("MM export: unsafe, reserved, long, case-only duplicate and empty titles become safe unique names", async () => {
  const w = world();
  const titles = ["../x", "CON", "nul.txt", "trailing dot.", "  spaced  ", "a/b\\c:d*e?f\"g<h>i|j", "Same", "same", "SAME", "x".repeat(80), "...", "C:", "\u202eevil"];
  titles.forEach((title, i) => add(w.store, "alpha-dev", title, `body ${i}`));
  const result = buildMemoryExport(w.dataRoot, w.plan(), false, WHEN);
  assert.ok(result.ok, JSON.stringify(result));
  const files = await bodyOf(result.bytes);
  const names = Object.keys(files);
  assert.equal(names.length, titles.length, "every note exported, none merged");
  for (const name of names) {
    assert.doesNotMatch(name, /[\\/:*?"<>|\u0000-\u001f\u202e]/, name);
    assert.doesNotMatch(name, /[. ]\.md$|^\.\.?(\.md)?$/, name);
    assert.doesNotMatch(name.replace(/\.md$/, "").split(".")[0], /^(con|prn|aux|nul|com\d|lpt\d)$/i, `reserved name ${name}`);
    assert.ok(Buffer.byteLength(name) <= 130, name);
  }
  assert.equal(new Set(names.map((name) => name.toLowerCase())).size, names.length, "unique ignoring case");
  assert.equal(files["Same.md"], "body 6"); assert.equal(files["same (2).md"], "body 7"); assert.equal(files["SAME (3).md"], "body 8");
  assert.equal(files["_CON.md"], "body 1");
  assert.equal(files["_x.md"], "body 0", "../x lost its separator and leading dots, not its text");
  assert.equal(safeFileBase("..."), "Untitled");
  assert.equal(safeFileBase("C:"), "C_");
  for (const [i, title] of titles.entries()) assert.ok(Object.values(files).includes(`body ${i}`), `body of ${JSON.stringify(title)} is present exactly once`);
});

test("MM export: a note titled like the handover cannot overwrite it", async () => {
  const w = world();
  w.handover("alpha-dev", "THE HANDOVER");
  add(w.store, "alpha-dev", "Latest handover", "A NOTE");
  const files = await bodyOf((buildMemoryExport(w.dataRoot, w.plan(), false, WHEN) as any).bytes);
  assert.equal(files["Latest handover.md"], "THE HANDOVER");
  assert.equal(files["Latest handover (2).md"], "A NOTE");
});

test("MM export: a tab whose switch is OFF exports (OFF only limits what the AI is given); a deleted-handover tab exports its notes only", async () => {
  const w = world();
  w.handover("alpha-dev", "HANDOVER");
  add(w.store, "alpha-dev", "Kept", "still exportable");
  w.store.setEnabled("alpha-dev", w.store.currentRevision("alpha-dev"), false);
  assert.equal((w.store.read("alpha-dev") as any).memory.enabled, false);
  const off = await bodyOf((buildMemoryExport(w.dataRoot, w.plan(), false, WHEN) as any).bytes);
  assert.deepEqual(Object.keys(off).sort(), ["Kept.md", "Latest handover.md"]);
  w.store.update("alpha-dev", null, (m) => { m.handoverSuppressed = true; });
  assert.deepEqual(Object.keys(await bodyOf((buildMemoryExport(w.dataRoot, w.plan(), false, WHEN) as any).bytes)), ["Kept.md"]);
});

test("MM export: all tabs get a folder each; an empty export is a refusal with a plain reason, not an empty zip", async () => {
  const w = world(["alpha-dev", "beta-dev", "gamma-dev"]);
  add(w.store, "alpha-dev", "One", "a1"); add(w.store, "beta-dev", "One", "b1"); w.handover("gamma-dev", "g handover");
  const all = await bodyOf((buildMemoryExport(w.dataRoot, w.plan(["alpha-dev", "beta-dev", "gamma-dev"]), true, WHEN) as any).bytes);
  assert.deepEqual(all, { "alpha-dev/One.md": "a1", "beta-dev/One.md": "b1", "gamma-dev/Latest handover.md": "g handover" });
  const none = buildMemoryExport(w.dataRoot, w.plan(["empty-tab"]), false, WHEN);
  assert.deepEqual(none, { ok: false, reason: "Nothing to export: there are no saved notes or handover here." });
});

test("MM export: an unavailable (corrupt) tab refuses the whole export and names the tab; nothing partial is produced", () => {
  const w = world(["alpha-dev", "beta-dev"]);
  add(w.store, "alpha-dev", "Fine", "ok");
  mkdirSync(join(w.dataRoot, "config", "memory"), { recursive: true });
  writeFileSync(join(w.dataRoot, "config", "memory", "tab-beta-dev.json"), "{ not json");
  const result = buildMemoryExport(w.dataRoot, w.plan(["alpha-dev", "beta-dev"]), true, WHEN);
  assert.equal(result.ok, false);
  assert.match((result as any).reason, /Nothing was exported: the saved notes of beta-dev cannot be read/);
  assert.equal("bytes" in result, false);
});

test("MM export: an unreadable handover is skipped with a visible warning, the notes still export", async () => {
  const w = world();
  add(w.store, "alpha-dev", "Note", "n");
  mkdirSync(join(w.folder, ".command-center", "alpha-dev", "RESUME.md"), { recursive: true }); // a folder where the file should be
  const result = buildMemoryExport(w.dataRoot, w.plan(), false, WHEN) as any;
  assert.ok(result.ok);
  assert.deepEqual(Object.keys(await bodyOf(result.bytes)), ["Note.md"]);
  assert.match(result.warnings[0], /latest handover of alpha-dev could not be read/);
});

test("MM export F15: only an unreadable handover is not 'nothing here'; the truly empty reason stays exact; a partial export still ships and says what is missing", async () => {
  const w = world(["alpha-dev", "beta-dev"]);
  const broken = (tabId: string) => mkdirSync(join(w.folder, ".command-center", tabId, "RESUME.md"), { recursive: true }); // a folder where the file should be
  broken("alpha-dev");
  const only = buildMemoryExport(w.dataRoot, w.plan(["alpha-dev"]), false, WHEN);
  assert.deepEqual(only, { ok: false, reason: "Nothing was exported: a latest handover could not be read, and there are no saved notes to export." });
  assert.doesNotMatch((only as any).reason, /no saved notes or handover here/, "an unreadable handover is not reported as absent content");
  const empty = buildMemoryExport(w.dataRoot, w.plan(["beta-dev"]), false, WHEN);
  assert.deepEqual(empty, { ok: false, reason: "Nothing to export: there are no saved notes or handover here." }, "a truly empty tab keeps its exact reason");
  const mixed = buildMemoryExport(w.dataRoot, w.plan(["alpha-dev", "beta-dev"]), true, WHEN);
  assert.equal(mixed.ok, false, "unreadable handover next to an empty tab is still not 'nothing here'");
  assert.match((mixed as any).reason, /could not be read/);
  add(w.store, "beta-dev", "Kept", "k1");
  const partial = buildMemoryExport(w.dataRoot, w.plan(["alpha-dev", "beta-dev"]), true, WHEN) as any;
  assert.ok(partial.ok);
  assert.deepEqual(Object.keys(await bodyOf(partial.bytes)), ["beta-dev/Kept.md"]);
  assert.deepEqual(partial.leftOut, ["the handover for alpha-dev, it could not be read"]);
});

test("MM export F16: the left-out header holds every phrase up to ten; above ten it holds nine and 'and N more' (N = total minus nine)", () => {
  const names = (count: number) => Array.from({ length: count }, (_, i) => `the handover for Tab ${i + 1}, it could not be read`);
  const decoded = (count: number): string[] => JSON.parse(decodeURIComponent(leftOutHeader(names(count))));
  for (const count of [0, 1, 9, 10]) assert.deepEqual(decoded(count), names(count), `${count} omissions: all named, nothing summarised`);
  assert.deepEqual(decoded(11), [...names(11).slice(0, 9), "and 2 more"]);
  assert.deepEqual(decoded(24), [...names(24).slice(0, 9), "and 15 more"]);
  assert.equal(decoded(24).length, 10, "never more than ten phrases");
  assert.equal(JSON.parse(decodeURIComponent(leftOutHeader(["x".repeat(500)])))[0].length, 200, "each phrase stays bounded");
});

// ---- the HTTP route, against a real spawned server (its data folder is a temp copy) -----------------------------------------------
const dataDir = () => join(httpRoot, "data");
const post = (body: unknown, options: { appKey?: string | null; headers?: Record<string, string> } = {}) =>
  request({ method: "POST", path: "/api/memory-export", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json", ...options.headers }, appKey: options.appKey });
function listing(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name), info = statSync(path);
    if (info.isDirectory()) listing(path, out); else out.push(`${path}|${info.size}|${info.mtimeMs}`);
  }
  return out;
}

test("MM export route: unauthenticated, wrong-origin and wrong-host requests are refused and export nothing", async () => {
  const store = createMemoryStore(dataDir());
  add(store, "route-tab", "Secret note", "SECRET BODY");
  for (const attempt of [post({ tab: "route-tab" }, { appKey: null }), post({ tab: "route-tab" }, { appKey: "0".repeat(64) }),
    post({ tab: "route-tab" }, { headers: { Origin: "http://evil.example" } }), post({ tab: "route-tab" }, { headers: { Host: `evil.example:${PORT}` } })]) {
    const response = await attempt;
    assert.equal(response.status, 403);
    assert.equal(response.body.includes("SECRET BODY"), false);
    assert.doesNotMatch(response.contentType, /zip/);
  }
  const get = await request({ method: "GET", path: "/api/memory-export", appKey: null });
  assert.notEqual(get.status, 200, "a GET never returns an export");
  assert.equal(get.body.includes("SECRET BODY"), false);
});

test("MM export route: an authenticated owner gets the zip (OFF tab too), and the route writes nothing on the server", async () => {
  const store = createMemoryStore(dataDir());
  add(store, "route-off", "Off note", "OFF BODY ☃");
  store.setEnabled("route-off", store.currentRevision("route-off"), false);
  const before = listing(join(dataDir(), "config"));
  const one = await post({ tab: "route-off" });
  assert.equal(one.status, 200); assert.match(one.contentType, /^application\/zip/);
  assert.deepEqual(await bodyOf(one.bodyBytes), { "Off note.md": "OFF BODY ☃" });
  const all = await post({ all: true });
  assert.equal(all.status, 200);
  const files = await bodyOf(all.bodyBytes);
  assert.equal(files["route-off/Off note.md"], "OFF BODY ☃"); assert.equal(files["route-tab/Secret note.md"], "SECRET BODY");
  assert.deepEqual(listing(join(dataDir(), "config")), before, "no file under config changed (no export file, no temp file)");
  assert.equal(HOST, "127.0.0.1");
});

test("MM export route: unknown tabs and bad parameters are refused with plain reasons", async () => {
  const cases: Array<[unknown, number, RegExp]> = [[{ tab: "no-such-tab" }, 404, /Unknown tab/], [{ tab: "../x" }, 400, /Unknown tab/], [{ tab: 5 }, 400, /Unknown tab/],
    [{ all: true, tab: "route-tab" }, 400, /one tab/], [{ all: false }, 400, /one tab/], [{ tab: "route-tab", path: "C:/x" }, 400, /one tab/], [[], 400, /object/], ["{bad", 400, /not valid JSON/], [{ tab: "x".repeat(2000) }, 400, /too large/]];
  for (const [body, status, reason] of cases) {
    const response = await post(body);
    assert.equal(response.status, status, JSON.stringify(body).slice(0, 40));
    assert.match(JSON.parse(response.body).error, reason);
  }
  createMemoryStore(dataDir()); // a known tab with nothing in it
  writeFileSync(join(dataDir(), "config", "memory", "tab-route-empty.json"), JSON.stringify({ schemaVersion: 1, revision: 0, enabled: true, notes: [], receipt: null, handoverSuppressed: false, pendingCopies: [] }));
  const empty = await post({ tab: "route-empty" });
  assert.equal(empty.status, 422); assert.match(JSON.parse(empty.body).error, /Nothing to export/);
  assert.equal(readFileSync(join(dataDir(), "config", "memory", "tab-route-empty.json"), "utf8").includes('"revision":0'), true, "the refused export left the file as it was");
});
