import { exactKeys } from "../fixed-crew/preferences.ts";
import { broadcast, stateMessage } from "../main/broadcast.ts";
import type { MessageHandler } from "../main/messages/types.ts";
import { requiredRequestId } from "../main/workspace.ts";
import { assertFirstRunPending, completeFirstRun } from "./complete.ts";
import { finishFirstRun } from "./state.ts";
import { validateFirstRunFolder } from "./folder-validation.ts";

export function firstRunMessages(): Array<[string, MessageHandler]> {
  return [
    ["validateFirstRunFolder", (ws, message) => {
      exactKeys(message, ["type", "requestId", "folder"]);
      const requestId = requiredRequestId(message.requestId);
      let folder = typeof message.folder === "string" ? message.folder.trim() : "";
      try {
        assertFirstRunPending();
        folder = validateFirstRunFolder(message.folder);
        ws.send(JSON.stringify({ type: "firstRunFolderValidation", requestId, ok: true, folder }));
      } catch (error) {
        ws.send(JSON.stringify({ type: "firstRunFolderValidation", requestId, ok: false, folder, reason: (error as Error).message }));
      }
    }],
    ["completeFirstRun", (ws, message) => {
      exactKeys(message, ["type", "requestId", "name", "folder", "cli", "projectOnly", "acpConsent", "permissionMode", "confirmBypass"]);
      const requestId = requiredRequestId(message.requestId);
      if (message.projectOnly !== undefined && typeof message.projectOnly !== "boolean") throw new Error("projectOnly must be true or false");
      if (message.acpConsent !== undefined && typeof message.acpConsent !== "boolean") throw new Error("acpConsent must be true or false");
      if (message.confirmBypass !== undefined && typeof message.confirmBypass !== "boolean") throw new Error("confirmBypass must be true or false");
      completeFirstRun(ws, message);
      ws.send(JSON.stringify({ type: "actionResult", action: message.type, requestId }));
    }],
    ["skipFirstRun", (ws, message) => {
      exactKeys(message, ["type", "requestId"]);
      const requestId = requiredRequestId(message.requestId);
      assertFirstRunPending(); finishFirstRun(); broadcast(stateMessage());
      ws.send(JSON.stringify({ type: "actionResult", action: message.type, requestId }));
    }],
  ];
}
