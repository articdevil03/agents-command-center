import { rulesDigestFields } from "../work-rules/schema.ts";
import { realpathSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { digest } from "./task-revision.ts";
import { createGitOperations } from "./git-operations.ts";
import { runGitCommand } from "./git-process.ts";
import { safeGitText } from "./git-log.ts";
import type { Task } from "./task-types.ts";

export type ShippingDestination = {
  repository: string; localBranch: string | null; remote: string | null;
  destinationBranch: string | null; displayUrl: string | null; pushIdentity: string | null;
};
export type ShippingOffer = {
  tabId: string; project: string; repository: boolean | null; unavailable?: string; branch: string | null; commit: boolean; push: boolean;
  destination: ShippingDestination | null; defaults: ("commit" | "push")[]; digest: string;
};
// Read-only discoveries use the same absolute-native Git runner and tree tracking as shipping.
export const shippingDiscoveries = createGitOperations();
export async function taskShippingOffer(tabId: string, folder: string, operations = shippingDiscoveries): Promise<ShippingOffer> {
  try { return await shippingOffer(tabId, folder, operations); }
  catch (error) {
    const facts = { tabId, project: digest(folder), repository: null, branch: null, commit: false, push: false,
      destination: null, defaults: [] };
    return { ...facts, digest: digest(facts), unavailable: `Shipping choices unavailable: ${(error as Error).message}. Keep local is still possible.` };
  }
}
export async function shippingOffer(tabId: string, folder: string, operations = shippingDiscoveries): Promise<ShippingOffer> {
  const projectPath = realpathSync(folder), projectInfo = statSync(projectPath);
  const project = digest({ path: projectPath, dev: projectInfo.dev, ino: projectInfo.ino, born: projectInfo.birthtimeMs });
  const op = operations.register(randomUUID(), tabId, {});
  const run = async (...args: string[]) => {
    const result = await runGitCommand(op, folder, args);
    if (!result.treeEnded || result.reason || result.command === "unknown") throw new Error("Git shipping discovery did not finish safely.");
    if (result.command !== "success") {
      if ([1, 128].includes(result.code!)) return null;
      throw new Error("Git shipping discovery failed.");
    }
    return result.stdout.trim();
  };
  try {
    const repository = await run("rev-parse", "--is-inside-work-tree") === "true";
    let branch: string | null = null, destination: ShippingDestination | null = null;
    let commit = false, push = false;
    let unavailable = "Not a Git folder";
    if (repository) {
      unavailable = "Push destination is unavailable";
      const root = await run("rev-parse", "--show-toplevel");
      const metadata = await run("rev-parse", "--absolute-git-dir");
      if (!root || !metadata) throw new Error("Git repository identity is unavailable.");
      const identity = (file: string) => { const name = realpathSync(file), info = statSync(name); return { name, dev: info.dev, ino: info.ino, born: info.birthtimeMs }; };
      const branchRef = await run("symbolic-ref", "--quiet", "HEAD");
      branch = branchRef?.startsWith("refs/heads/") ? branchRef.slice(11) : null;
      const head = await run("rev-parse", "--verify", "HEAD");
      // A first commit is possible on an unborn branch. An empty folder has nothing to commit.
      const pending = head ? null : await run("--no-optional-locks", "status", "--porcelain=v1", "-z");
      commit = !!head || !!pending;
      destination = { repository: digest({ project: identity(folder), root: identity(root), metadata: identity(metadata) }),
        localBranch: branch, remote: null, destinationBranch: null, displayUrl: null, pushIdentity: null };
      if (branch) {
        let remote = "", target = "";
        const upstream = await run("rev-parse", "@{upstream}");
        if (upstream === null) {
          const configured = await run("for-each-ref", "--format=%(upstream)", `refs/heads/${branch}`);
          const remotes = (await run("remote"))?.split(/\r?\n/).filter(Boolean) ?? [];
          unavailable = configured ? "The saved remote branch is unavailable" : remotes.length === 0 ? "No remote is set up" : "More than one remote";
          if (!configured && remotes.length === 1) { remote = remotes[0]; target = `refs/heads/${branch}`; }
        } else {
          const parts = (await run("for-each-ref", "--format=%(upstream:remotename)%00%(upstream:remoteref)", `refs/heads/${branch}`))?.split("\0");
          if (parts?.length === 2) [remote, target] = parts;
        }
        if (remote && !remote.startsWith("-") && !/[\s\x00-\x1f\x7f]/.test(remote) && target.startsWith("refs/heads/")) {
          // --all includes multiple push URLs and applies Git's insteadOf/pushInsteadOf rules.
          const urls = (await run("remote", "get-url", "--push", "--all", "--", remote))?.split(/\r?\n/).filter(Boolean) ?? [];
          unavailable = "More than one push URL, or no push URL";
          if (urls.length === 1) {
            push = true;
            destination = { ...destination, remote, destinationBranch: target.slice(11),
              displayUrl: safeGitText(urls[0]).replace(/^[^/@\s]+@(?=[^/]+:)/, ""), pushIdentity: digest(urls) };
          }
        }
      }
    }
    const facts = { tabId, project, repository, branch, commit, push, ...(push ? {} : { unavailable }), destination, defaults: commit ? ["commit" as const] : [] };
    return { ...facts, digest: digest(facts) };
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "git was not found on PATH") throw error;
    const facts = { tabId, project, repository: null, branch: null, commit: false, push: false, destination: null,
      defaults: [], unavailable: "Git was not found on PATH. Shipping is unavailable." };
    return { ...facts, digest: digest(facts) };
  } finally {
    op.terminal = true; op.finalized = true; operations.complete(op);
  }
}
export function validateShippingSelection(selected: unknown): asserts selected is ("commit" | "push")[] {
  if (!Array.isArray(selected) || selected.some((kind) => !["commit", "push"].includes(kind)) || new Set(selected).size !== selected.length) throw new Error("Select only commit and push shipping kinds.");
}
export function assertShippingDestination(approved: ShippingDestination, offer: ShippingOffer): void {
  const current = offer.destination;
  const changed = !current || approved.repository !== current.repository ? "repository"
    : approved.localBranch !== current.localBranch ? "local branch"
    : approved.remote !== current.remote ? "remote"
    : approved.destinationBranch !== current.destinationBranch ? "destination branch"
    : approved.displayUrl !== current.displayUrl || approved.pushIdentity !== current.pushIdentity ? "push URL or configuration"
    : !offer.push ? "push availability" : null;
  if (changed) throw new Error(`The ${changed} changed. Push refused. The owner must approve the new destination in a new plan revision.`);
}
export function selectInitialShipping(task: Task, selected: unknown, offerDigest: string, offer: ShippingOffer): void {
  validateShippingSelection(selected);
  if (offer.tabId !== task.tabId || offer.digest !== offerDigest) throw new Error("The shipping offer changed. Refresh the plan card before approving.");
  const virgin = !task.scopeWasApproved && task.stage === "planned" && !task.ownerScopeApproval && !task.ownerRoughApproval && !task.roughRevision
    && !task.executions.length && !task.checks.length && !task.reviews.length && !task.checkpoints.length && !task.findings.length && !Object.keys(task.triage).length;
  if (!virgin) throw new Error("Shipping selection requires an untouched first plan approval (any version). Ask the Planner for a plan revision.");
  if (selected.includes("commit") && !offer.commit || selected.includes("push") && !offer.push) throw new Error("Selected shipping is unavailable in this project.");
  task.plan.shipping = ["commit", "push"].filter((kind) => selected.includes(kind)) as ("commit" | "push")[];
  if (selected.length && offer.destination) task.plan.shippingDestination = structuredClone(offer.destination);
  else delete task.plan.shippingDestination;
  task.planDigest = digest({ plan: task.plan, seats: task.seats, ...rulesDigestFields(task.rulesSnapshot) });
}
export const SHIPPING_GUIDANCE = "Every plan card awaiting its FIRST approval, including plan revisions, shows what ships and preselects the server default: a local commit to the current branch when Git can commit, and no shipping outside Git or when Git cannot commit. Empty plan.shipping before first approval does not determine the card selection. The owner can choose Keep local, Commit, or Commit and push on the card and approves the plan and shipping ONCE. Before approval, plan text and the Leader must say: choose what ships on the plan card. Do not promise local-only work, a commit or a push. An earlier owner pick on the card is retained while valid. Server defaults do not prove the current owner pick, so do not claim what is currently selected before approval. When the owner mentioned commit or push, describe delivery in plain words in the plan scope or criteria. Never ask for a shipping re-plan or a second plan approval merely to ship the saved selection, unless the owner changes what ships; that real change requires a new plan version. Other material plan changes and gate-policy changes still clear approvals.";
