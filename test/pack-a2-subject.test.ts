import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitSubject } from "../server/main/commit-subject.ts";
import { taskTitle } from "../server/fixed-crew/task-title.ts";
import { setup } from "./pack-a-fix8-fixture.ts";
import { executeFixedGit } from "../server/main/fixed-task-actions.ts";
import { verifyFixedEvidence } from "../server/main/fixed-task-tools.ts";
import { setEnv } from "./temp-root.ts";

test("S2 commit subject table: prefix, quotes, sentences, whitespace, boundaries and Unicode", () => {
  for (const [scope, expected] of [
    ['Owner request verbatim: "Rename the "Save" button."', 'Rename the "Save" button.'],
    ['"Plain quoted request"', "Plain quoted request"],
    ['"Fix the panel", then rebuild.', "Fix the panel"],
    ["No quotes", "No quotes"],
    ["Owner request, verbatim: \"Make the switch work. No launch is authorized.\"", "Make the switch work."],
    ["  OWNER REQUEST, VERBATIM: 'Fix the panel'  ", "Fix the panel"],
    ['Owner request, verbatim: "Fix the panel." Keep the full plan in the body.', "Fix the panel."],
    ["\n\t\"Many\n lines\t here\"\n", "Many lines here"], ["", "Pack work"], ["Owner request, verbatim: ''", "Pack work"],
    ["x".repeat(72), "x".repeat(72)], ["x".repeat(73), "x".repeat(71) + "…"],
    ["word ".repeat(30), "word ".repeat(13) + "word…"],
    ["改善页面。保留完整记录", "改善页面。"], ["🚀".repeat(73), "🚀".repeat(71) + "…"],
    ["Repair \u2014 keep history", "Repair - keep history"],
    ['Owner request verbatim: "Add dark mode" This revision adds a helper file.', "Add dark mode"],
    ["Owner's words: \"Add dark mode.\" Plan revision paragraph follows.", "Add dark mode."],
    // F-158 (QA run 11): the stored first scope of the revised demo task, real text. The closing quote is followed by its own full stop.
    ['Owner request: "Add a footer line with the current year and change the page title to My Demo". Change index.html browser title to My Demo. Assumption: the singular page title means the main page.', "Add a footer line with the current year and change the page title to…"],
    ['Owner request: "Rename the Save button". Keep history.', "Rename the Save button"],
    ['Add a footer to My Demo". Keep history.', "Add a footer to My Demo"],
    // F-160 (QA run 12): the real stored first scope of the shipped demo task. The Planner wrote the lead-in in the PLURAL, with a comma.
    ['Owner requests, verbatim: "Change the page title to My Demo and make the footer grey." Then: "Yes, add the footer with the current year and make it grey." Earlier footer wording: "Add a footer line with the current year to the demo page". Change index.html only: set its document title to My Demo and add a semantic footer after main containing Demo Notes and the current year.', "Change the page title to My Demo and make the footer grey."],
    ['Owner request, verbatim: "Change the Settings page heading to Preferences." Change only settings.html:5 from <h1>Settings</h1> to <h1>Preferences</h1>. Heading means the visible h1 only.', "Change the Settings page heading to Preferences."],
    ["Owner request: \"Add a footer line with the current year to the demo page\". Add the footer only to index.html, the Notes demo page.", "Add a footer line with the current year to the demo page"],
    ["The owner’s requests, verbatim: \"Rename the Save button\". Keep history.", "Rename the Save button"],
    ['Owner requests verbatim: "Add dark mode" This revision adds a helper file.', "Add dark mode"],
    ["The owner's words exactly: \"Fix the panel\". More plan text.", "Fix the panel"],
    ['Owner ask, as written: "Fix the panel". More plan text.', "Fix the panel"],
    ['Owner asks: fix the footer', "fix the footer"],
    ['Owner requests, verbatim: "' + "Make the footer grey and add the copyright symbol next to the year ".repeat(2).trim() + '". Keep history.', "Make the footer grey and add the copyright symbol next to the year…"],
  ]) {
    assert.equal(commitSubject(scope, "commit"), expected, JSON.stringify(scope));
    const checkpoint = commitSubject(scope, "checkpoint");
    assert.ok([...checkpoint].length <= 72, "checkpoint prefix fits inside subject limit");
    if ([...expected].length <= 60) assert.equal(checkpoint, `checkpoint: ${expected}`);
    else assert.ok(checkpoint.startsWith("checkpoint: "));
  }
});

test("S2 F-158 the Finished title has no stray quote and full stop and keeps the whole request that fits 80 characters", () => {
  const scope = 'Owner request: "Add a footer line with the current year and change the page title to My Demo". Change index.html browser title to My Demo. Assumption: x.';
  assert.equal(taskTitle(scope), "Add a footer line with the current year and change the page title to My Demo");
  assert.equal(taskTitle('Add a footer to My Demo".'), "Add a footer to My Demo", "a stray quote and full stop pair is dropped");
  assert.equal(taskTitle('Rename the "Save" button.'), 'Rename the "Save" button.', "balanced quotes and a real full stop stay");
  assert.equal(taskTitle('Say "hi".'), 'Say "hi".', "a quote that closes a quoted word keeps its full stop");
});

test("S2 real Git checkpoint, shipping and empty shipping keep a short body without plan paragraphs", async (t) => {
  t.after(setEnv({ CC_TEST_FAKE_CLI: "1" }));
  const scope = 'Owner request verbatim: "Make the task panel show the actual latest verified run." This revision adds a helper file and retains planVersion 1 while proposing revision 2.';
  const f = await setup(t, { scope, shipping: ["commit"] });
  for (const [slot, assignment] of Object.entries(f.seats)) f.tab.fixedCrew!.preferences[slot].assignment = assignment;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: f.project, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  git("init"); git("config", "user.name", "Pack test"); git("config", "user.email", "pack@example.com");
  git("add", "a.txt"); git("commit", "-m", "Initial state");
  f.approve(); f.run("build"); f.run("check", { checkName: "unit" });
  f.run("review");
  const commit = async (kind: "checkpoint" | "commit") => {
    let result: Awaited<ReturnType<typeof executeFixedGit>>;
    await assert.doesNotReject(async () => {
      result = await executeFixedGit(f.actor, f.get(), { kind, route: "normal", change: "none" }, (_folder, args) => git(...args));
    }, "short checkpoint and shipping subjects must pass real Git verification");
    verifyFixedEvidence(f.actor, f.expected(), result!.runId, null);
    const subject = git("log", "-1", "--format=%s").trim();
    assert.equal(subject, commitSubject(scope, kind), "Git subject must be the short scope, not the plan text");
    assert.ok([...subject].length <= 72, "complete commit subject including checkpoint prefix is at most 72 characters");
    assert.equal(subject, kind === "checkpoint" ? "checkpoint: Make the task panel show the actual latest verified run." : "Make the task panel show the actual latest verified run.");
    assert.doesNotMatch(git("log", "-1", "--format=%B"), /Owner request|This revision|planVersion/, "plan paragraph is never a commit body");
  };
  writeFileSync(join(f.project, "a.txt"), "checkpoint change");
  f.run("check", { checkName: "unit" });
  await commit("checkpoint");
  writeFileSync(join(f.project, "a.txt"), "shipping change");
  f.run("check", { checkName: "unit" }); f.run("review");
  await commit("commit");
  await commit("commit");
});

test("S2 real Git refuses a checkpoint whose stored subject differs from the expected name", async (t) => {
  t.after(setEnv({ CC_TEST_FAKE_CLI: "1" }));
  const f = await setup(t, { shipping: ["commit"] });
  for (const [slot, assignment] of Object.entries(f.seats)) f.tab.fixedCrew!.preferences[slot].assignment = assignment;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: f.project, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  git("init"); git("config", "user.name", "Pack test"); git("config", "user.email", "pack@example.com");
  git("add", "a.txt"); git("commit", "-m", "Initial state");
  f.approve(); f.run("build"); f.run("check", { checkName: "unit" }); f.run("review");
  writeFileSync(join(f.project, "a.txt"), "checkpoint change"); f.run("check", { checkName: "unit" });
  const changedSubject = "Unexpected checkpoint subject";
  let rewrites = 0;
  await assert.rejects(() => executeFixedGit(f.actor, f.get(), { kind: "checkpoint", route: "normal", change: "none" }, (_folder, args) => {
    if (args[0] !== "commit") return git(...args);
    const rewritten = [...args], subjectIndex = rewritten.indexOf("-m") + 1;
    assert.equal(rewritten[subjectIndex], commitSubject(f.plan.scope, "checkpoint"), "real action must request the expected subject");
    rewritten[subjectIndex] = changedSubject; rewrites++;
    return git(...rewritten);
  }), /Git did not verify the checkpoint name\./, "a committed checkpoint with the wrong subject must be refused");
  assert.equal(rewrites, 1, "the real commit boundary must have been reached exactly once");
  assert.equal(git("log", "-1", "--format=%s").trim(), changedSubject, "Git must actually store the different subject");
  assert.notEqual(changedSubject, commitSubject(f.plan.scope, "checkpoint"));
  assert.equal(f.get().executions.at(-1)!.verified, false, "a wrong checkpoint name cannot become verified evidence");
});
