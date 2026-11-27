import { taskTitle } from "../fixed-crew/task-title.ts";
export function commitSubject(scope: string, kind: "checkpoint" | "commit", firstScope?: string): string {
  const prefix = kind === "checkpoint" ? "checkpoint: " : "";
  return prefix + taskTitle(firstScope?.trim() || scope, 72 - prefix.length);
}
