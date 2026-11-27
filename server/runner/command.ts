import { isValidModel, isValidEffort } from "../config.ts";
import type { RunnerRun } from "../runner.ts";

const CLAUDE_READ_ONLY_FLAGS = "--permission-mode plan --permission-prompts none --disallowedTools Bash,PowerShell,Edit,MultiEdit,Write,NotebookEdit";
const CLAUDE_WRITE_FLAGS = "--permission-mode acceptEdits";
const CLAUDE_CHECK_FLAGS = "--permission-mode default --allowedTools Bash,PowerShell --disallowedTools Edit,MultiEdit,Write,NotebookEdit";


// The folder and the brief path travel in the environment, never on the command line: cmd expands %NAME% once and treats the result as plain
// text, so ( ) & ^ % in a path need no escaping at all. ponytail: a path holding !x! is wrong, not unsafe, if cmd's DelayedExpansion registry flag is on.
const BRIEF_VAR = "CC_BRIEF_PATH";
const DIR_VAR = "CC_RUN_DIR";
// A trailing backslash (a drive root such as D:\) is doubled so it cannot escape the closing quote of --dir "...".
export function commandEnv(run: RunnerRun, briefPath: string): NodeJS.ProcessEnv {
  return { ...(run.scratchTemp ? { TEMP: run.scratchTemp, TMP: run.scratchTemp, TMPDIR: run.scratchTemp } : {}), ...(run.cli === "claude" ? {} : { [BRIEF_VAR]: briefPath }), ...(run.cli === "opencode" ? { [DIR_VAR]: run.folder.replace(/\\+$/, (slashes) => slashes + slashes) } : {}) };
}
export function buildCommand(run: RunnerRun, briefPath: string): string {
  if (!run.runId || !/^[A-Za-z0-9._-]+$/.test(run.runId)) throw new Error("buildCommand: unsafe run id");
  if (!/^[A-Za-z0-9._-]+$/.test(run.seatKey)) throw new Error("buildCommand: unsafe seat key");
  if (!isValidModel(run.cli, run.model)) throw new Error(`buildCommand: refusing invalid model for the ${run.name} position: ${run.model}`);
  if (!isValidEffort(run.cli, run.effort, run.model)) throw new Error(`buildCommand: refusing invalid effort for the ${run.name} position: ${run.effort}`);
  if (typeof run.canWrite !== "boolean") throw new Error("buildCommand: slot permission is required");
  if (/[\u0000-\u001f\u007f"]/.test(run.folder)) throw new Error("buildCommand: refusing unsafe folder path");
  if (/[\u0000-\u001f\u007f"]/.test(briefPath)) throw new Error("buildCommand: refusing unsafe brief path");
  const instruction = `"Read the file at %${BRIEF_VAR}% and follow it exactly as your instructions."`;
  switch (run.cli) {
    case "claude": {
      // Only a Claude run takes an advisor; a value that is not a Claude model throws, it is never put on the command line.
      if (run.advisor !== undefined && !isValidModel("claude", run.advisor)) throw new Error(`buildCommand: refusing invalid advisor for the ${run.name} position: ${run.advisor}`);
      const advisor = run.advisor !== undefined ? ` --advisor ${run.advisor}` : "";
      const mode = run.canWrite ? CLAUDE_WRITE_FLAGS : run.executionCapability === "run-commands" ? CLAUDE_CHECK_FLAGS : CLAUDE_READ_ONLY_FLAGS;
      const search = run.webSearch ? " --allowedTools WebSearch,WebFetch" : "";
      return `claude -p --model ${run.model} --effort ${run.effort}${advisor} ${mode}${search} --output-format stream-json --verbose`;
    }
    case "codex": {
      // --skip-git-repo-check: a tab folder that is not a git repo would otherwise make every Codex run stop at once ("Not inside a trusted directory").
      return `codex ${run.webSearch ? "--search " : ""}exec --skip-git-repo-check --model ${run.model} -c model_reasoning_effort=${run.effort} --sandbox ${run.canWrite || run.executionCapability === "run-commands" ? "workspace-write" : "read-only"} ${instruction}`;
    }
    case "opencode":
      return `opencode run --dir "%${DIR_VAR}%" -m ${run.model}${run.effort ? ` --variant ${run.effort}` : ""} --auto --print-logs ${instruction}`;
    // An ACP CLI never gets a shell command (runSeat starts it as a process with an argument list); any other kind never gets a command made up for it.
    default:
      throw new Error(`No start command is available for the ${run.name} position. Choose its CLI in Settings.`);
  }
}

