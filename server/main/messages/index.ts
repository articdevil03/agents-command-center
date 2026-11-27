import { workRuleMessages } from "../work-rule-messages.ts";
import { memoryMessages } from "../memory-messages.ts";
import { taskPassAuditMessages } from "../task-pass-audit-messages.ts";
import { taskGateMessages } from "../task-gate-messages.ts";
import { taskRecoveryMessages } from "../task-recovery-messages.ts";
import { taskContinuationMessages } from "../task-continuation.ts";
import type { WebSocket } from "ws";
import { chatRequestErrorDetails } from "../../chat-store.ts";
import { sendError } from "../broadcast.ts";
import { approvalMessages } from "./approvals.ts";
import { chatMessages } from "./chat.ts";
import { processMessages } from "./process.ts";
import { projectMessages } from "./projects.ts";
import { cliLoginMessages } from "./cli-login.ts";
import { settingsMessages } from "./settings.ts";
import { setupMessages } from "./setups-runs.ts";
import type { MessageHandler } from "./types.ts";
import { describeError } from "../state.ts";
import { assertFixedCrewMessageAllowed } from "../fixed-crew.ts";
import { fixedCrewMessages } from "./fixed-crew.ts";
import { fixedTaskMessages } from "./fixed-tasks.ts";
import { fixedTaskDiscardMessages } from "./fixed-task-discard.ts";
import { firstRunMessages } from "../../first-run/messages.ts";
import { catalogMessages } from "../catalog-tools.ts";

// The handlers by message type. Built on first use: a module cycle must not make the groups read each other while they load.
// A Map, never a plain object: the type comes from the page, and "constructor" or "toString" must not find a function on Object.prototype.
let handlers: Map<string, MessageHandler> | undefined;
function messageHandlers(): Map<string, MessageHandler> {
  handlers ??= new Map([...workRuleMessages(), ...memoryMessages(), ...taskPassAuditMessages(), ...approvalMessages(), ...settingsMessages(), ...cliLoginMessages(), ...projectMessages(), ...setupMessages(), ...chatMessages(), ...processMessages(), ...fixedCrewMessages(), ...fixedTaskMessages(), ...fixedTaskDiscardMessages(), ...taskGateMessages(), ...taskRecoveryMessages(), ...taskContinuationMessages(), ...firstRunMessages(), ...catalogMessages()]);
  return handlers;
}
export function handleMessage(ws: WebSocket, raw: string): void | Promise<void> {
  let message: any;
  try { message = JSON.parse(raw); } catch { sendError(ws, "message must be valid JSON"); return; }
  if (!message || typeof message !== "object" || Array.isArray(message) || typeof message.type !== "string") { sendError(ws, "expected an object with a string type"); return; }
  try {
    assertFixedCrewMessageAllowed(message);
    const handler = messageHandlers().get(message.type);
    if (!handler) throw new Error(`unknown message type: ${message.type}`);
    return Promise.resolve(handler(ws, message)).catch((err) => sendError(ws, describeError(err), chatRequestErrorDetails(message)));
  } catch (err) {
    // Name the refused request and its target so the client only rolls back the action this error is about.
    sendError(ws, describeError(err), chatRequestErrorDetails(message));
  }
}
