import assert from "node:assert/strict";

type Client = { messages: any[]; send: (message: any) => void; wait: (predicate: (message: any) => boolean, from?: number) => Promise<any> };

export async function assertReleasedChatAdmission(client: Client, tabId: string, from: number): Promise<void> {
  let reply = await client.wait((message) => ["error", "chatError", "folderBusy"].includes(message.type), from);
  if (reply.type === "folderBusy") {
    const confirmed = client.messages.length;
    client.send({ type: "chat", tabId, text: "check released admission", confirmBusy: true });
    reply = await client.wait((message) => message.type === "error" || message.type === "chatError", confirmed);
  }
  assert.doesNotMatch(reply.message, /Launch safety is held/);
}
