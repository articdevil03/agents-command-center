import test from "node:test";
import assert from "node:assert/strict";
import { fixedServer } from "./fixed-crew-execution-helpers.ts";

test("Codex crew fixture with Crew-only left ON refuses the same Leader startup", async () => {
  const h = await fixedServer({ crewOnly: true });
  try {
    const { createGateStore } = await import("../server/workflow-gates/store.ts");
    const read = createGateStore(h.server.data).read("fixed");
    assert.equal(read.available, true);
    assert.equal(read.policy.gates["crew-only"], true);
    assert.equal(read.settings?.tabs.fixed?.["crew-only"], undefined, "no fixture OFF override");
    await h.c.chat("fixed", "Read the current crew task");
    const error = h.c.messages.find((message) => message.type === "chatError" && message.tabId === "fixed");
    assert.ok(error, "startup refusal reaches the owner");
    assert.match(error.error ?? error.message, /Crew-only is ON.*Claude or OpenCode as the Leader, or switch Crew-only OFF in Settings > Gates/);
    assert.equal(h.children().length, 0, "refusal starts no Leader or worker child");
  } finally { await h.close(); }
});
