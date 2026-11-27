import { taskNextStep } from "../fixed-crew/task-gates.ts";
import type { Task } from "../fixed-crew/task-types.ts";
import type { FixedExecution } from "../fixed-crew/task-execution.ts";

// Only the tool view is compacted. Gates and storage retain the complete record.
export function taskToolOutput(task: Task | null, executions: FixedExecution[], runId?: string, fieldPath?: string[], offset = 0) {
  const full = { task, executions };
  if (fieldPath) {
    let value: any = full;
    for (const key of fieldPath) {
      if (!value || !Object.hasOwn(value, key)) throw new Error("Unknown task field path.");
      value = value[key];
    }
    return boundedRead({ fieldPath, value }, offset);
  }
  if (runId) {
    const execution = executions.find((run) => run.id === runId);
    const taskExecution = task?.executions.find((run) => run.id === runId) ?? null;
    if (!execution && !taskExecution) throw new Error("Unknown execution in this tab.");
    return boundedRead({ execution: execution ?? null, taskExecution }, offset);
  }
  const nextStep = task ? taskNextStep(task) : null;
  const initialView = task ? { ...full, nextStep } : full;
  if (JSON.stringify(initialView).length < 38_000) return initialView;
  const view: any = structuredClone(initialView);
  const storedIndexes = new Map<string, number[]>();
  const latest = new Set<string>();
  for (const runs of [executions, task?.executions ?? []]) {
    const kinds = new Set<string>();
    for (const run of [...runs].reverse()) if (!kinds.has(run.kind)) { latest.add(run.id); kinds.add(run.kind); }
  }
  const summary = (run: any) => Object.fromEntries(["id", "kind", "role", "status", "processEnded", "processEnd", "consumed", "revision", "resultRevision", "verified", "planVersion"]
    .filter((key) => Object.hasOwn(run, key)).map((key) => [key, run[key]]));
  const recentHistory = (runs: any[], path: string) => {
    const indexes = runs.flatMap((run, index) => latest.has(run.id) || index >= runs.length - 12 ? [index] : []);
    storedIndexes.set(path, indexes);
    return indexes.map((index) => latest.has(runs[index].id) ? structuredClone(runs[index]) : summary(runs[index]));
  };
  view.executions = recentHistory(executions, "executions");
  if (task) {
    view.task.executions = recentHistory(task.executions, "task.executions");
    view.task.requests = { count: task.requests.length, cut: "History cut. Read get_fixed_task with fieldPath ['task','requests']." };
    view.task.revisions = task.revisions.length <= 12 ? task.revisions.map((revision) => ({ digest: revision.digest }))
      : { count: task.revisions.length, latest: task.revisions.slice(-12).map((revision) => ({ digest: revision.digest })), fieldPath: ["task", "revisions"] };
    view.task.revision.files = { count: Object.keys(task.revision.files).length, fieldPath: ["task", "revision", "files"] };
    view.task.reviews = view.task.reviews.map((review: any, index: number) => ({ ...review, unchanged: review.unchanged.length > 12
      ? { count: review.unchanged.length, shown: review.unchanged.slice(0, 12), fieldPath: ["task", "reviews", String(index), "unchanged"] } : review.unchanged }));
  }
  // Clip evidence only. Check names, finding IDs and revision identities remain exact.
  if (task) for (const key of ["checks", "reviews", "checkpoints"] as const) {
    const indexes: number[] = [];
    const currentChecks = new Map(task.checks.flatMap((row, index) => row.revision === task.revision.digest ? [[row.name, index] as const] : []));
    view.task[key] = view.task[key].map((row: any, index: number) => ({ ...row, evidence: row.evidence.map((value: string, evidenceIndex: number) => value.length <= 64 ? value
      : value.slice(0, 64) + ` [CUT: ${value.length - 64} characters. Read get_fixed_task with fieldPath ${JSON.stringify(["task", key, String(index), "evidence", String(evidenceIndex)])}.]`) }))
      .filter((row: any, index: number) => {
        if (key !== "checks" || index >= task[key].length - 12) { indexes.push(index); return true; }
        // Keep the last current result for each named check, even after returning to an earlier revision.
        if (currentChecks.get(row.name) !== index) return false;
        indexes.push(index); return true;
      });
    storedIndexes.set(`task.${key}`, indexes);
  }
  view.historyCounts = { executions: executions.length, taskExecutions: task?.executions.length ?? 0, checks: task?.checks.length ?? 0 };
  view.compacted = "History cut. Read get_fixed_task with runId or fieldPath; large reads return JSON text pages with nextOffset.";
  view.nextStep = nextStep;
  fitOutput(view, full, storedIndexes);
  view.pagedFields.sort((a: Candidate, b: Candidate) => b.size - a.size);
  return view;
}

const READ_PAGE = 8_000;
function readSelection(full: any, path: string[], storedIndexes: Map<string, number[]>) {
  const fieldPath = [...path];
  for (const [prefix, indexes] of storedIndexes) {
    const keys = prefix.split(".");
    if (keys.every((key, i) => fieldPath[i] === key) && /^\d+$/.test(fieldPath[keys.length] ?? ""))
      fieldPath[keys.length] = String(indexes[Number(fieldPath[keys.length])]);
  }
  // Remove display-only array wrappers and retain the original element position.
  if (fieldPath[0] === "task" && fieldPath[1] === "revisions" && fieldPath[2] === "latest") {
    fieldPath.splice(2, 1);
    if (/^\d+$/.test(fieldPath[2] ?? "")) fieldPath[2] = String(Math.max(0, full.task.revisions.length - 12) + Number(fieldPath[2]));
  }
  const shown = fieldPath.indexOf("shown");
  if (shown > 0 && fieldPath[shown - 1] === "unchanged") fieldPath.splice(shown, 1);
  let value = full;
  for (const key of fieldPath) value = value?.[key];
  const run = fieldPath[0] === "executions" ? full.executions[Number(fieldPath[1])]
    : fieldPath[0] === "task" && fieldPath[1] === "executions" ? full.task.executions[Number(fieldPath[2])] : null;
  return { fieldPath, ...(run?.id ? { runId: run.id } : {}), value };
}
function boundedRead(value: any, offset: number) {
  const text = JSON.stringify(value);
  if (!offset && text.length <= READ_PAGE) return value;
  if (offset >= text.length) throw new Error("Offset is outside this task field.");
  const end = pageEnd(text, offset, Math.min(offset + READ_PAGE, text.length));
  return { text: text.slice(offset, end), offset, totalLength: text.length,
    nextOffset: end < text.length ? end : null,
    cut: "CUT: JSON text page. Repeat the same runId or fieldPath with nextOffset as offset; concatenate text pages to read the full value." };
}

// Do not split UTF-16 pairs or JSON escapes, including escaped backslashes.
function pageEnd(text: string, start: number, end: number): number {
  if (end === text.length) return end;
  if (text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff
    && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end--;
  for (let i = start; i < end; i++) if (text[i] === "\\") {
    const escapeEnd = i + (text[i + 1] === "u" ? 6 : 2);
    if (escapeEnd > end) return i;
    i = escapeEnd - 1;
  }
  return end;
}

type Candidate = { parent: any; key: string; path: string[]; size: number };
const CORE = new Set(["schemaVersion", "id", "tabId", "stage", "planVersion", "planDigest", "recordRevision",
  "roughRevision", "ownerScopeApproval", "ownerRoughApproval", "policySnapshot", "policyMismatch", "policyPublication"]);

// Size each node once. Sorting candidates once avoids serializing the whole view for each cut.
function sizedFields(value: any, accept: (field: Candidate) => boolean) {
  const fields: Candidate[] = [];
  const visit = (value: any, path: string[] = [], parent?: any, key = ""): number => {
    let size: number;
    if (value && typeof value === "object") {
      const entries = Object.entries(value);
      size = 2 + Math.max(0, entries.length - 1);
      for (const [child, entry] of entries) size += (Array.isArray(value) ? 0 : JSON.stringify(child).length + 1)
        + visit(entry, [...path, child], value, child);
    } else size = JSON.stringify(value)?.length ?? 4;
    const field = { parent, key, path, size };
    if (parent && accept(field)) fields.push(field);
    return size;
  };
  return { size: visit(value), fields: fields.sort((a, b) => b.size - a.size) };
}

// Last resort pages oversized decision fields too. Storage and all gate inputs stay complete.
function fitOutput(view: any, full: any, storedIndexes: Map<string, number[]>): void {
  const selection = (path: string[]) => readSelection(full, path, storedIndexes);
  view.pagedFields = [];
  const strings = sizedFields(view, ({ parent, key, path }) => typeof parent[key] === "string" && parent[key].length > 256
    && !parent[key].includes("[CUT:") && !["id", "revision", "resultRevision", "digest", "planDigest", "roughRevision", "name", "kind", "role", "status", "outcome"].includes(key)
    && !(path[0] === "task" && ["plan", "triage", ...CORE].includes(path[1])));
  let size = strings.size;
  for (const field of strings.fields) {
    if (size < 38_000) return;
    const { value, ...read } = selection(field.path);
    const head = String(value).slice(0, 64);
    const replacement = head + ` [CUT: total ${field.size} JSON characters. Read get_fixed_task with ${JSON.stringify(read)} and offset pages.]`;
    field.parent[field.key] = replacement;
    size += JSON.stringify(replacement).length - field.size;
  }
  const compact = (fields: Candidate[]) => {
    const replaced: string[][] = [];
    for (const field of fields) {
      if (size < 38_000) break;
      if (replaced.some((path) => path.every((key, i) => field.path[i] === key))) continue;
      const value = field.parent[field.key];
      const text = JSON.stringify(value);
      const { value: stored, ...read } = selection(field.path), original = JSON.stringify(stored);
      const replacement = { size: original.length, count: Array.isArray(stored) ? stored.length : stored && typeof stored === "object" ? Object.keys(stored).length : undefined,
        head: original.slice(0, pageEnd(original, 0, Math.min(160, original.length))), ...read, offset: 0,
        cut: `CUT: ${read.fieldPath.join(".")}. Read get_fixed_task with this selection and offset pages for the complete value.` };
      const delta = JSON.stringify(replacement).length - text.length;
      const hint = { size: original.length, ...read, offset: 0 };
      const hintSize = JSON.stringify(hint).length + (view.pagedFields.length ? 1 : 0);
      if (delta + hintSize >= 0) continue;
      field.parent[field.key] = replacement; size += delta + hintSize; replaced.push(field.path);
      view.pagedFields.push(hint);
    }
  };
  const history = sizedFields(view, ({ parent, key, path }) => {
    const value = parent[key];
    const runField = path[0] === "executions" ? path[2] : path[0] === "task" && path[1] === "executions" ? path[3] : undefined;
    const payload = runField !== undefined && !["id", "taskId", "planVersion", "kind", "role", "status", "processEnded", "processEnd", "consumed", "revision", "resultRevision", "verified", "assignment", "findings", "batch", "sessionId"].includes(runField);
    return value && typeof value === "object" && (payload || ["files", "evidence", "unchanged", "paths", "consumers", "sharedInputs", "blocks", "revisions", "reviews", "checkpoints", "policyHistory", "gateSkips", "coordinatorSessions"].includes(key));
  });
  size = history.size; compact(history.fields);
  if (size < 38_000) return;
  const decisions = sizedFields(view, ({ path }) => path[0] === "task" && (path.length === 2 && !CORE.has(path[1]) && !["revision", "plan"].includes(path[1])
    || path.length === 3 && path[1] === "plan"));
  size = decisions.size;
  compact(decisions.fields);
  if (size < 38_000) return;
  // Final cut when retained metadata itself fills the budget. The core decision facts stay exact.
  const remainder = sizedFields(view, ({ path }) => path.length === 1 && path[0] === "executions"
    || path[0] === "task" && path.length === 2 && !CORE.has(path[1]) && path[1] !== "revision");
  size = remainder.size;
  compact(remainder.fields);
}
