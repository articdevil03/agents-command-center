import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync, rmdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { importWithTempDataRoot, scratchDir } from "./temp-root.ts";
const { modules: { loadFixed, connect, tick, waitFor } } = await importWithTempDataRoot(() => import("./round2-helpers.ts"));
const { modules: [chat, metadata, claude, rules] } = await importWithTempDataRoot(() => Promise.all([
  import("../server/chat-store.ts"), import("../server/main/attachment-metadata.ts"),
  import("../server/leader/claude-options.ts"), import("../server/leader-opencode/rules.ts"),
]));
const { ChatStore } = chat;
const { attachmentName, attachmentNames, imageSignatureMatches } = metadata;
const { buildLeaderOptions } = claude;
const { opencodeRules, decideByRules, opencodePermissionVerdict } = rules;

test("B5 names round trip through send, queued delivery, steer, replay, Clear/Undo and reload without changing paths", async () => {
  const f = await loadFixed({ skipHealth: true, leaderDelayMs: 100 }), ws = connect(f);
  const folder = join(f.testRoot, "scratch"); mkdirSync(folder, { recursive: true });
  const image = join(folder, `paste-${randomUUID()}.png`), file = join(folder, `file-${randomUUID()}.txt`);
  writeFileSync(image, "uploaded"); writeFileSync(file, "content");
  const extra = { images: [image], files: [file], imageNames: ["summer picture.png"], fileNames: ["../display-only.txt"] };
  try {
    ws.message({ type: "chat", tabId: "alpha-dev", text: "send", requestId: "named-send", ...extra });
    f.leaders.get("alpha-dev").steer = () => true;
    ws.message({ type: "steer", tabId: "alpha-dev", text: "steer", requestId: "named-steer", ...extra });
    await waitFor(() => !f.activeLeaderTurns.has("alpha-dev"), "reply ends");
    ws.message({ type: "chat", tabId: "alpha-dev", text: "queued delivery", requestId: "named-queue", ...extra });
    await waitFor(() => !f.activeLeaderTurns.has("alpha-dev"), "queued reply ends");
    const users = f.chatStore.snapshot("alpha-dev").messages.filter((m: any) => m.role === "user");
    assert.equal(users.length, 3);
    for (const message of users) {
      assert.deepEqual(message.images, [image]); assert.deepEqual(message.files, [file]);
      assert.deepEqual(message.imageNames && [...message.imageNames], extra.imageNames); assert.deepEqual(message.fileNames && [...message.fileNames], extra.fileNames);
    }
    for (const id of ["named-send", "named-steer", "named-queue"]) {
      const echo = ws.messages.find((m: any) => m.type === "chatMessage" && m.requestId === id);
      assert.deepEqual(echo.fileNames, extra.fileNames, `${id} must publish name metadata`);
    }
    ws.message({ type: "selectTab", tabId: "alpha-dev" });
    const history = ws.messages.findLast((m: any) => m.type === "chatHistory");
    assert.deepEqual(history.messages.find((m: any) => m.requestId === "named-steer").imageNames, extra.imageNames);
    ws.message({ type: "clear", tabId: "alpha-dev" }); assert.equal(f.chatStore.snapshot("alpha-dev").messages.length, 0);
    ws.message({ type: "undoClear", tabId: "alpha-dev" });
    const reloaded = new ChatStore(join(f.testRoot, "chats")).snapshot("alpha-dev");
    for (const id of ["named-send", "named-steer", "named-queue"]) {
      const message = reloaded.messages.find((m) => m.requestId === id)!;
      assert.deepEqual(message.imageNames, extra.imageNames); assert.deepEqual(message.fileNames, extra.fileNames);
      assert.deepEqual(message.files, [file], "a display name NEVER becomes a stored path");
    }
  } finally { f.stopLeaderSession("alpha-dev", true); await f.flush(); }
});

test("B5 name validation refuses controls, bidi, excessive lengths and array mismatches; old chats retain their shape", async () => {
  for (const name of ["", "x".repeat(121), "bad\nname", "bad\u202ename", "bad\u2066name", "bad\u0085name"]) assert.throws(() => attachmentName(name));
  assert.equal(attachmentName("x".repeat(120)).length, 120);
  assert.throws(() => attachmentNames({ imageNames: ["name"] }, [], []));
  const f = await loadFixed({ skipHealth: true }), ws = connect(f);
  ws.message({ type: "chat", tabId: "alpha-dev", text: "refused metadata", fileNames: ["invalid"] });
  assert.equal(f.leaders.size, 0); assert.match(ws.messages.at(-1).message, /must match/);
  f.chatStore.appendMessage("alpha-dev", "user", "old chat");
  const message = new ChatStore(join(f.testRoot, "chats")).snapshot("alpha-dev").messages[0];
  assert.equal(Object.hasOwn(message, "imageNames"), false); assert.equal(Object.hasOwn(message, "fileNames"), false);
});

test("B5 PNG JPEG and WebP signatures accept matching headers, refuse mismatches, empty bytes and GIF", () => {
  const signatures = {
    "image/png": Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    "image/jpeg": Buffer.from([255, 216, 255, 224]),
    "image/webp": Buffer.from("RIFF\x04\x00\x00\x00WEBP", "binary"),
  };
  for (const [mime, bytes] of Object.entries(signatures)) {
    assert.equal(imageSignatureMatches(bytes, mime), true, mime);
    assert.equal(imageSignatureMatches(Buffer.from("broken image"), mime), false, `${mime} corrupt`);
    assert.equal(imageSignatureMatches(Buffer.alloc(0), mime), false, `${mime} empty`);
    for (const other of Object.keys(signatures).filter((value) => value !== mime)) assert.equal(imageSignatureMatches(bytes, other), false, `${mime} cannot claim ${other}`);
  }
  assert.equal(imageSignatureMatches(Buffer.from("GIF89a"), "image/gif"), false);
});

test("B5 real upload entry rejects mismatched bytes and invalid names before writing; original names stay display metadata", async () => {
  const f = await loadFixed({ skipHealth: true });
  const { modules: [state, { handleHttpRequest }, { setAppKey, setAllowedPort }] } = await importWithTempDataRoot(() => Promise.all([
    import("../server/main/state.ts"), import("../server/main/http.ts"), import("../server/security.ts"),
  ]));
  const key = randomUUID(); setAppKey(key); setAllowedPort(4317);
  state.setDataRoot(f.testRoot); state.setScratchDir(join(f.testRoot, "scratch")); state.setSettingsService(f.settingsService);
  const upload = async (mime: string, body: Buffer, name = "original image.png", route = "/api/paste-image") => {
    const req: any = Readable.from([body]);
    Object.assign(req, { method: "POST", url: route, headers: { host: "127.0.0.1:4317", "content-type": mime, "x-app-key": key, "x-request-id": randomUUID(), "x-file-name": encodeURIComponent(name) } });
    let status = 0, response = "";
    const res: any = { setHeader() {}, writeHead(value: number) { status = value; }, end(value: string) { response = value; } };
    await handleHttpRequest(req, res); return { status, data: JSON.parse(response) };
  };
  for (const mime of ["image/png", "image/jpeg", "image/webp"]) {
    const result = await upload(mime, Buffer.from("invalid bytes"));
    assert.equal(result.status, 415, `${mime}: real HTTP caller refuses wrong signature`); assert.match(result.data.error, /bytes do not match/);
  }
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const accepted = await upload("image/png", png);
  assert.equal(accepted.status, 200); assert.equal(accepted.data.name, "original image.png");
  assert.match(accepted.data.path, /paste-[a-f0-9-]+\.png$/); assert.equal(accepted.data.path.includes("original"), false);
  for (const name of ["x\u202ename.png", "x".repeat(121) + ".png"]) {
    const result = await upload("image/png", png, name);
    assert.equal(result.status, 200); assert.equal(Object.hasOwn(result.data, "name"), false, "invalid display name is omitted");
  }
  const padded = await upload("text/plain", Buffer.from("text"), " ".repeat(121) + "name.txt", "/api/paste-file");
  assert.equal(padded.status, 200); assert.equal(padded.data.name, "name.txt");
  for (const length of [121, 255]) {
    const name = "x".repeat(length - 4) + ".txt";
    const result = await upload("text/plain", Buffer.from("text"), name, "/api/paste-file");
    assert.equal(result.status, 200, "legitimate file name " + length);
    assert.equal(result.data.name, name.slice(0, 120));
    assert.equal(result.data.path.includes(name), false);
  }
  const holder = scratchDir(), target = join(holder, "config"), junction = join(holder, "scratch");
  mkdirSync(target); writeFileSync(join(target, "owner.json"), "KEEP");
  const original = readdirSync(target).map((name) => [name, readFileSync(join(target, name)).toString("base64")]);
  symlinkSync(target, junction, "junction");
  state.setDataRoot(holder); state.setScratchDir(junction);
  try {
    for (const route of ["/api/paste-image", "/api/paste-file"]) {
      const result = await upload(route.endsWith("image") ? "image/png" : "text/plain", route.endsWith("image") ? png : Buffer.from("text"), route.endsWith("image") ? "photo.png" : "report.pdf", route);
      assert.equal(result.status, 400, route + " refuses an in-root scratch junction");
      assert.match(result.data.error, /links or junctions/);
      assert.deepEqual(readdirSync(target).map((name) => [name, readFileSync(join(target, name)).toString("base64")]), original, "upload wrote NOTHING through the junction");
    }
  } finally { rmdirSync(junction); state.setDataRoot(f.testRoot); state.setScratchDir(join(f.testRoot, "scratch")); }
  assert.deepEqual(readdirSync(target).map((name) => [name, readFileSync(join(target, name)).toString("base64")]), original, "junction removal kept target intact");
});

test("B5 Crew-only denies edit tools in all modes through Claude hook, SDK flags and canUseTool; OFF retains previous permissions", async () => {
  const tools = ["Edit", "Write", "MultiEdit", "NotebookEdit", "edit", "write", "apply_patch", "Bash", "PowerShell"];
  const dedicated = ["submit_handover", "propose_work_rule_change"].map((name) => `mcp__tab-crew__${name}`);
  for (const mode of ["ask", "accept", "bypass", "plan"] as const) {
    const on = buildLeaderOptions({ model: "test", effort: "low" }, process.cwd(), null, { mcpServers: {}, allowedTools: dedicated }, mode, async () => true, undefined, undefined, undefined, null, undefined, () => true);
    for (const tool of tools) {
      const hook: any = await on.hooks!.PreToolUse![0].hooks[0]({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: {}, permission_mode: mode } as any, "x", {} as any);
      assert.equal(hook.hookSpecificOutput?.permissionDecision, "deny", `${mode}/${tool}: hook denial`);
      assert.equal((await on.canUseTool!(tool, {}, {} as any)).behavior, "deny", `${mode}/${tool}: callback denial`);
      if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(tool)) assert.ok(on.disallowedTools!.includes(tool));
    }
    for (const tool of dedicated) assert.equal((await on.canUseTool!(tool, {}, {} as any)).behavior, "allow", `${mode}/${tool}`);
    const off = buildLeaderOptions({ model: "test", effort: "low" }, process.cwd(), null, undefined, mode, async () => true, undefined, undefined, undefined, null, undefined, () => false);
    assert.equal(off.disallowedTools, undefined);
    for (const tool of ["Edit", "Write", "MultiEdit", "NotebookEdit"]) assert.equal((await off.canUseTool!(tool, {}, {} as any)).behavior, "allow", `${mode}/${tool}: OFF`);
    const rules = opencodeRules(mode, null, true);
    for (const tool of ["edit", "write", "patch", "apply_patch", "multiedit", "notebookedit", "bash"]) {
      assert.equal(decideByRules(rules, tool, ["*"]), "deny", `${mode}/${tool}: OpenCode rules`);
      for (const subagent of [false, true]) assert.equal(opencodePermissionVerdict(mode, subagent, tool, ["*"], null, true), "deny");
    }
    for (const tool of ["tab-crew_submit_handover", "tab-crew_propose_work_rule_change"]) assert.equal(decideByRules(rules, tool, ["*"]), "allow");
    assert.equal(decideByRules(opencodeRules("accept", null, false), "edit", ["*"]), "allow");
  }
});
