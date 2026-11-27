import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir, importWithTempDataRoot } from "./temp-root.ts";
const { modules: { fixedServer, modules, fixedTab, plan } } = await importWithTempDataRoot(() => import("./fixed-crew-execution-helpers.ts"));
const { createWorkRulesStore } = await import("../server/work-rules/store.ts");
const { FIXED_CREW } = await import("../server/fixed-crew/roster.ts");
const { createTaskStore } = await import("../server/fixed-crew/task-store.ts");

test("B1 real worker prompt path filters every position and retains contracts with an empty list", async () => {
  const root = scratchDir(), folder = join(root, "work with spaces"); mkdirSync(folder); writeFileSync(join(folder, "owned.txt"), "before");
  const store = createWorkRulesStore(root), snapshot = () => store.requireSnapshot("fixed");
  for (const rule of snapshot().rules) store.delete(snapshot().revision, rule.id);
  for (const { slot } of FIXED_CREW) store.add(snapshot().revision, { title: slot, text: `RULE_MARKER_${slot}_END`, enabled: true, positions: [slot] });
  store.add(snapshot().revision, { title: "Disabled", text: "DISABLED_MARKER", enabled: false, positions: FIXED_CREW.map(({ slot }) => slot) });
  const tab = fixedTab(folder);
  modules.state.setDataRoot(root); modules.state.setWorkspaces({ projects: [{ id: "project", name: "Project", folder, tabs: [tab] }] });
  const tasks = createTaskStore(root, () => folder); modules.state.setFixedTasks(tasks);
  const seats = Object.fromEntries(FIXED_CREW.map(({ slot, preferred }) => [slot, { ...preferred }]));
  const task = tasks.create("fixed", plan(), seats, tasks.actor("planner"));
  for (const { slot, preferred } of FIXED_CREW) {
    const run = { id: `run-${slot}`, tabId: "fixed", taskId: task.id, planVersion: 1, role: slot, selectedSlot: slot, assignment: { ...preferred },
      selectionReason: "Assigned", kind: "assist" as const, status: "reserved" as const, processEnded: false, consumed: false, logPath: null };
    modules.journal.saveJournal(root, "fixed", { version: 1, activeExecutionId: run.id, executions: [run] });
    const { allocateTaskScratch } = await import("../server/fixed-crew/task-scratch.ts");
    const scratch = await allocateTaskScratch(root, folder, "fixed", run.id, task.id);
    const prompt = modules.fixed.fixedWorkerPrompt("fixed", run.id, "Read and report", undefined, scratch);
    assert.ok(prompt.includes(scratch.root), slot + " receives its usable scratch path with spaces");
    for (const instruction of ["--headless=new", "ABSOLUTE", "--no-first-run", "--no-default-browser-check", "never open a visible window", "a defect to report"]) {
      assert.ok(prompt.includes(instruction), slot + " receives " + instruction);
    }
    assert.ok(prompt.includes('--user-data-dir="' + scratch.browser), slot + " quoted absolute profile");
    assert.ok(prompt.includes('Evidence files: "' + scratch.evidence + '"'), slot + " quoted evidence path");
    assert.ok(prompt.includes('Browser profiles: "' + scratch.browser + '"'), slot + " quoted browser path");
    assert.equal(prompt.includes("RELATIVE paths without spaces"), false);
    if (!FIXED_CREW.find(s => s.slot === slot)?.canWrite) {
      assert.ok(prompt.includes("Do not run a browser"), slot + " browser forbidden for scratch read-only role");
      assert.equal(prompt.includes("screenshots in ./evidence"), false);
    }
    assert.equal(scratch.browser.split(/[\\/]/).at(-1), "b", slot + " uses the short browser folder");
    assert.ok(scratch.browser.length <= 180, slot + " browser path stays under 180 for this space-containing Windows project");
    const typicalProject = (["C:", "Users"].join("\\") + "\\owner\\Documents\\Project with spaces").padEnd(60, "x");
    const typicalBrowser = (await import("node:path")).win32.join(typicalProject, ".command-center-scratch", "demo-development", "a".repeat(36), "b");
    assert.ok(typicalBrowser.length <= 160, slot + " browser path is at most 160 for a 60-character Windows project path");
    for (const other of FIXED_CREW) assert.equal(prompt.includes(`RULE_MARKER_${other.slot}_END`), other.slot === slot, `${slot} receiving ${other.slot}`);
    assert.equal(prompt.includes("DISABLED_MARKER"), false); assert.ok(prompt.includes("CC_REPORT_BEGIN"));
  }
  // Use a new task in a second root so the live prompt reads the empty captured list through the task service.
  const emptyRoot = scratchDir(), emptyRules = createWorkRulesStore(emptyRoot);
  emptyRules.read(); emptyRules.setTabOverride(1, "fixed", []);
  const emptyTasks = createTaskStore(emptyRoot, () => folder); modules.state.setDataRoot(emptyRoot); modules.state.setFixedTasks(emptyTasks);
  emptyTasks.create("fixed", plan(), seats, emptyTasks.actor("planner"));
  const run = { id: "empty", tabId: "fixed", taskId: emptyTasks.get("fixed")!.id, planVersion: 1, role: "coder" as const, selectedSlot: "coder" as const,
    assignment: seats.coder, selectionReason: "Assigned", kind: "build" as const, status: "reserved" as const, processEnded: false, consumed: false, logPath: null };
  modules.journal.saveJournal(emptyRoot, "fixed", { version: 1, activeExecutionId: run.id, executions: [run] });
  const prompt = modules.fixed.fixedWorkerPrompt("fixed", run.id, "Build");
  assert.equal(prompt.includes("Work rules (editable"), false); assert.ok(prompt.includes("CC_REPORT_BEGIN"));
  assert.ok(prompt.includes("You may edit only files authorized"));
});

test("B1 fake CLI receives captured planning rules, stable task rules, across plan versions", async () => {
  const f = await fixedServer({ high: true });
  try {
    const rules = createWorkRulesStore(f.server.data), first = rules.requireSnapshot("fixed");
    rules.add(first.revision, { title: "Captured", text: "CAPTURED_PLANNER_RULE", enabled: true, positions: ["planner", "coder", "leader"] });
    rules.add(rules.requireSnapshot("fixed").revision, { title: "Disabled", text: "DISABLED_CLI_MARKER", enabled: false, positions: ["planner", "coder", "leader"] });
    const captured = rules.requireSnapshot("fixed");
    f.worker({ plan: plan(true) });
    const begin = await f.tool("begin_planning", { expected: null, brief: "Inspect and plan" }); assert.equal(begin.ok, true, begin.text);
    await f.ended(begin.value.runId);
    assert.ok(f.observation(begin.value.runId).brief.includes("CAPTURED_PLANNER_RULE"));
    assert.equal(f.observation(begin.value.runId).brief.includes("DISABLED_CLI_MARKER"), false);
    const added = captured.rules.find((rule) => rule.title === "Captured")!; const { id: _, ...input } = added;
    rules.edit(captured.revision, added.id, { ...input, text: "NEW_LIVE_RULE" });
    const accepted = await f.tool("accept_planner_report", { expected: null, runId: begin.value.runId }); assert.equal(accepted.ok, true, accepted.text);
    assert.deepEqual(f.task().rulesSnapshot, { ...captured, digestVersion: 2 }, "acceptance must use the planning run snapshot, never a later read");
    await f.approve("fixed", []);
    f.worker({}); const build = await f.action("build"); assert.equal(build.ok, true, build.text); await f.ended(build.value.runId);
    const prompt = f.observation(build.value.runId).brief;
    assert.ok(prompt.includes("CAPTURED_PLANNER_RULE")); assert.equal(prompt.includes("NEW_LIVE_RULE"), false);
    assert.equal((await f.verify(build.value.runId)).ok, true);
    for (const kind of ["check", "review", "final"]) {
      f.worker({}); const run = await f.action(kind); assert.equal(run.ok, true, run.text); await f.ended(run.value.runId);
      assert.ok(f.observation(run.value.runId).brief.includes("CC_REPORT_BEGIN"));
      const verified = await f.verify(run.value.runId, kind === "check" ? "focused" : null); assert.equal(verified.ok, true, verified.text);
    }
    let leaderStart = readFileSync(join(f.server.temp, "fake-leader.log"), "utf8").length;
    await f.c.chat("fixed", "Use the active task rules");
    let leaderTurn = readFileSync(join(f.server.temp, "fake-leader.log"), "utf8").slice(leaderStart);
    assert.ok(leaderTurn.includes("CAPTURED_PLANNER_RULE"), "active task Leader uses the snapshot");
    assert.ok(leaderTurn.includes("This task follows the rules it started with") && leaderTurn.includes("not to this one"), "a running task's Leader is told the task keeps its rules");
    assert.equal(leaderTurn.includes("NEW_LIVE_RULE"), false, "active task Leader never uses changed live rules");
    const oldDigest = f.task().planDigest;
    const replanned = await f.planning(); assert.equal(replanned.planVersion, 2);
    assert.equal(replanned.ownerScopeApproval, null, "material shipping change still clears approval");
    assert.notEqual(replanned.planDigest, oldDigest); assert.equal(replanned.rulesSnapshot.rules.find((rule: any) => rule.title === "Captured").text, "CAPTURED_PLANNER_RULE");
    leaderStart = readFileSync(join(f.server.temp, "fake-leader.log"), "utf8").length;
    await f.c.chat("fixed", "Use the revised task rules");
    const leaderLog = readFileSync(join(f.server.temp, "fake-leader.log"), "utf8").slice(leaderStart);
    assert.ok(leaderLog.includes("CAPTURED_PLANNER_RULE"), "replanned task Leader receives the captured snapshot");
    assert.equal(leaderLog.includes("NEW_LIVE_RULE"), false, "replanning and Leader keep the original snapshot");
  } finally { await f.close(); }
});

test("B1 taskless Leader uses current rules; unavailable rules report a notice without a task", async () => {
  const f = await fixedServer();
  try {
    const store = createWorkRulesStore(f.server.data), rules = store.requireSnapshot("fixed");
    store.add(rules.revision, { title: "Live", text: "TASKLESS_LIVE_RULE", enabled: true, positions: ["leader"] });
    await f.c.chat("fixed", "Taskless chat");
    const log = readFileSync(join(f.server.temp, "fake-leader.log"), "utf8");
    assert.ok(log.includes("TASKLESS_LIVE_RULE"), "chat without a task uses current rules");
    assert.equal(log.includes("not to this one"), false, "with no task the Leader is never told a rule change misses 'this' task");
    assert.equal(log.includes("This task follows the rules it started with"), false, "no running task, so no running-task sentence");
    assert.ok(log.includes("applies to the next task"), "with no task the Leader is told a change applies to the next task");
    writeFileSync(join(f.server.data, "config", "work-rules.json"), "{malformed");
    const start = f.c.messages.length; await f.c.chat("fixed", "Still taskless");
    assert.ok(f.c.messages.slice(start).some((message: any) => message.type === "chatNotice" && /Work rules are unavailable/.test(message.message)));
  } finally { await f.close(); }
});

test("B1 unavailable live rules refuse new work but an active Leader retains its snapshot without a false notice", async () => {
  const f = await fixedServer();
  try {
    await f.planning(); await f.approve("fixed", []);
    const file = join(f.server.data, "config", "work-rules.json"); writeFileSync(file, "{malformed"); const before = readFileSync(file);
    const messages = f.c.messages.length;
    assert.ok(await f.c.chat("fixed", "Hello"));
    assert.ok(f.c.messages.slice(messages).every((message: any) => message.type !== "chatNotice" || !/Work rules are unavailable/.test(message.message)));
    const planning = await f.tool("begin_planning", { expected: f.expected(), brief: "Plan" });
    assert.equal(planning.ok, false); assert.match(planning.text, /Work rules unavailable:/);
    const build = await f.action("build"); assert.equal(build.ok, false); assert.match(build.text, /Work rules unavailable:/);
    assert.deepEqual(readFileSync(file), before);
    const log = readFileSync(join(f.server.temp, "fake-leader.log"), "utf8"); assert.ok(log.includes("Current message:"));
  } finally { await f.close(); }
});
