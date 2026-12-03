// Test-only preload. No production endpoint or ignore-path command.
import "./pack-b-isolation.ts";
import fs, { type FSWatcher } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import type { Server } from "./pack9-server-helpers.ts";
import { createFolderActivity } from "../server/folder-activity.ts";

let sequence = 0;
export function probe(server: Server, operation: string, folder: string): Promise<any> {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const receive = (message: any) => {
      if (message?.ownWriteReply !== id) return;
      clearTimeout(timer); server.child.off("message", receive);
      if (message.error) reject(new Error(message.error)); else resolve(message.value);
    };
    const timer = setTimeout(() => { server.child.off("message", receive); reject(new Error(`test IPC ${operation} timed out`)); }, 8000);
    server.child.on("message", receive);
    server.child.send({ ownWriteProbe: id, operation, folder });
  });
}

if (process.env.CC_OWN_WRITE_PROBE === "1" && process.send) {
  const events = new Map<string, string[]>(), watchers: FSWatcher[] = [];
  const observers = new Map<string, ReturnType<typeof createFolderActivity>>();
  const open = fs.openSync;
  process.on("exit", () => { for (const watcher of watchers) watcher.close(); for (const observer of observers.values()) observer.closeWatchers(); });
  process.on("message", async (message: any) => {
    if (!message?.ownWriteProbe) return;
    try {
      const { folderActivity } = await import("../server/main/state.ts");
      let value: unknown;
      if (message.operation === "watch") {
        const names: string[] = []; events.set(message.folder, names);
        const watcher = fs.watch(message.folder, { recursive: true, persistent: false }, (_event, name) => names.push(String(name)));
        watchers.push(watcher); value = true;
      } else if (message.operation === "observe") {
        const observer = createFolderActivity({ env: {}, home: message.folder, dataRoot: join(message.folder, ".command-center") });
        observer.watchFolders([message.folder]); observers.set(message.folder, observer); value = true;
      } else if (message.operation === "observedOutside") {
        value = observers.get(message.folder)!.outside(message.folder);
      } else if (message.operation === "events") value = events.get(message.folder) ?? [];
      else if (message.operation === "outside") value = folderActivity.outside(message.folder);
      else if (message.operation === "failRules") {
        fs.openSync = ((path: any, ...args: any[]) => {
          if (String(path) === join(message.folder, "AGENTS.md")) throw Object.assign(new Error("fixture refusal"), { code: "EACCES" });
          return (open as any)(path, ...args);
        }) as any;
        syncBuiltinESMExports(); value = true;
      } else if (message.operation === "restoreRules") { fs.openSync = open; syncBuiltinESMExports(); value = true; }
      else throw new Error("unknown test operation");
      process.send?.({ ownWriteReply: message.ownWriteProbe, value });
    } catch (error) { process.send?.({ ownWriteReply: message.ownWriteProbe, error: (error as Error).message }); }
  });
}
