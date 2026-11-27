import { appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, type BigIntStats } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { resolveOwnedRoot, assertOwnedPath } from "../owned-path.js";
import { createGitOperations } from "./git-operations.ts";
import { runGitCommand } from "./git-process.ts";

export type ScratchIgnore = "ignored" | "not ignored" | "not applicable" | "Git unavailable";
export const scratchGitOperations = createGitOperations();
function hasGitMetadata(project: string): boolean {
  for (let folder = project;; folder = dirname(folder)) {
    try { lstatSync(join(folder, ".git")); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (dirname(folder) === folder) return false;
  }
}
function appendExcludeRule(root: ReturnType<typeof resolveOwnedRoot>, file: string, rule: string): void {
  assertOwnedPath(root, file, { allowMissingLeaf: true });
  let previous: BigIntStats | undefined;
  try { previous = lstatSync(file, { bigint: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (previous && (!previous.isFile() || previous.isSymbolicLink() || previous.nlink !== 1n)) throw new Error("Unsafe Git exclude file.");
  const fd = openSync(file, constants.O_RDWR | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0)
    | (previous ? 0 : constants.O_CREAT | constants.O_EXCL));
  try {
    const opened = fstatSync(fd, { bigint: true });
    assertOwnedPath(root, file);
    const current = lstatSync(file, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== current.dev || opened.ino !== current.ino
      || previous && (opened.dev !== previous.dev || opened.ino !== previous.ino)) throw new Error("Git exclude file changed.");
    const before = readFileSync(fd);
    if (!before.toString("utf8").split(/\r?\n/).includes(rule)) appendFileSync(fd,
      (before.length && before.at(-1) !== 10 ? "\n" : "") + rule + "\n");
  } finally { closeSync(fd); }
}
export async function ignoreTaskScratch(project: string, tabId: string, probe: string, operations = scratchGitOperations, unavailable?: (detail: string) => void): Promise<ScratchIgnore> {
  const projectRoot = resolveOwnedRoot(project);
  // Inspect only named .git ancestors. Plain projects need no Git process or
  // dependency on an installed Git CLI.
  const op = operations.register(randomUUID(), tabId, {});
  const run = async (...args: string[]) => {
    assertOwnedPath(projectRoot, project);
    const result = await runGitCommand(op, project, args);
    if (!result.treeEnded || result.reason || result.command === "unknown") throw new Error("Scratch Git discovery did not finish safely.");
    return result;
  };
  try {
    if (!hasGitMetadata(projectRoot.path)) return "not applicable";
    const inside = await run("rev-parse", "--is-inside-work-tree");
    if (inside.code === 128 && /not a git repository/i.test(inside.stderr)) return "not applicable";
    if (inside.code !== 0 || inside.stdout.trim() !== "true") throw new Error("Scratch repository discovery failed.");
    const value = async (...args: string[]) => {
      const result = await run(...args);
      if (result.code !== 0 || !result.stdout.trim()) throw new Error("Scratch Git metadata discovery failed.");
      return result.stdout.trim();
    };
    const top = resolve(await value("rev-parse", "--show-toplevel"));
    const repository = resolveOwnedRoot(top);
    const dotGit = join(top, ".git");
    assertOwnedPath(repository, dotGit);
    const metadata = resolve(await value("rev-parse", "--absolute-git-dir"));
    const common = resolve(await value("rev-parse", "--path-format=absolute", "--git-common-dir"));
    // A linked worktree's gitfile points at common/worktrees/<name>. Pin both
    // sides and require the reverse gitdir link, never accept arbitrary metadata.
    if (lstatSync(dotGit).isFile()) {
      const pointer = readFileSync(dotGit, "utf8").trim();
      if (!pointer.startsWith("gitdir: ") || resolve(top, pointer.slice(8)) !== metadata) throw new Error("Unsafe worktree Git pointer.");
      const commonRoot = resolveOwnedRoot(common);
      assertOwnedPath(commonRoot, metadata);
      if (dirname(dirname(metadata)) !== common || dirname(metadata) !== join(common, "worktrees")) throw new Error("Unsafe worktree metadata.");
      const back = join(metadata, "gitdir"); assertOwnedPath(commonRoot, back);
      if (resolve(metadata, readFileSync(back, "utf8").trim()) !== dotGit) throw new Error("Unsafe worktree reverse pointer.");
    } else if (metadata !== dotGit || common !== dotGit) throw new Error("Unsafe repository metadata.");
    const root = resolveOwnedRoot(common);
    const exclude = resolve(await value("rev-parse", "--path-format=absolute", "--git-path", "info/exclude"));
    if (exclude !== join(common, "info", "exclude")) throw new Error("Unsafe Git exclude destination.");
    assertOwnedPath(root, exclude, { allowMissingLeaf: true });
    mkdirSync(dirname(exclude), { recursive: true });
    const prefix = relative(top, projectRoot.path).replaceAll("\\", "/");
    const rule = "/" + (prefix ? prefix + "/" : "").replace(/[\\!*?\[\] #]/g, "\\$&") + ".command-center-scratch/";
    appendExcludeRule(root, exclude, rule);
    // check-ignore accepts literal filenames, but rejects the runner's global
    // literal-pathspec magic. Override it for this command only.
    const checked = await run("--no-literal-pathspecs", "check-ignore", "-q", "--", probe);
    if (![0, 1].includes(checked.code!)) throw new Error("Scratch ignore verification failed.");
    return checked.code === 0 ? "ignored" : "not ignored";
  } catch (error) {
    unavailable?.((error as Error).message);
    if (error instanceof Error && error.message === "git was not found on PATH") return "Git unavailable";
    console.error(`Scratch Git ignore unavailable: ${(error as Error).message}`);
    return "not ignored";
  } finally {
    op.terminal = true; op.finalized = true; operations.complete(op);
  }
}
