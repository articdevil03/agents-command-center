import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { setup, state, askLeaderApproval } from "./pack-a-fix8-fixture.ts";
import { handleMessage } from "../server/main/messages/index.ts";

const reason = "Plan only refused this change. Switch the tab out of Plan only, then ask the Leader again.";

test("P2 Allow refusal reaches the real page handler and stays visible after the card clears; Ask still allows", async (t) => {
  const f = await setup(t);
  const tab: any = { id: "tab1", pendingApprovals: [] };
  const nodes = new Map<string, any>(), toasts: string[] = [], notes: string[] = [], sent: any[] = [];
  let now = 1000;
  const page = vm.createContext({
    window: {},
    findTab: (id: string) => id === tab.id ? tab : null,
    addPageNote: (_id: string, text: string) => notes.push(text), recordActivity() {}, renderSide() {},
    currentTab: () => tab, $: (id: string) => { if (!nodes.has(id)) nodes.set(id, { dataset: {}, hidden: false }); return nodes.get(id); },
    performance: { now: () => now }, setTimeout: () => 0, clearTimeout() {},
    syncComposerVisibility() {}, cap: (value: string) => value, leaderName: () => "Leader", actionStateFor: () => null,
    fixedCrewUi: null, gatesUi: null, refreshState: null, showToast: (text: string) => toasts.push(text),
    newRequestId: () => `page-${sent.length}`, send: (message: any) => { sent.push(message); handleMessage(f.ws, JSON.stringify(message)); return true; },
  });
  for (const file of ["09a-permissions.js", "05-layers-approvals.js", "04-messages.js"]) vm.runInContext(readFileSync(new URL(`../public/app/${file}`, import.meta.url), "utf8"), page);
  for (const mode of ["plan", "ask"]) {
    await state.settingsService.setPermissionMode("tab1", `p2-${mode}`, mode, undefined, async () => true, () => false);
    const allowed = askLeaderApproval("tab1", f.actor.instance, "Write", {});
    const card = [...state.pendingApprovals.values()][0]; assert.ok(card, "real card FOUND");
    tab.pendingApprovals = [{ ...card, createdAt: 1, summary: "Change a file" }];
    vm.runInContext("renderToolApproval()", page); now += 1000;
    const before = f.replies.length;
    vm.runInContext("answerToolApproval(true, {detail: 0})", page);
    for (const message of f.replies.slice(before).filter((r) => r.type === "error" || r.type === "actionResult")) {
      page.reply = message; vm.runInContext("onMessage(reply)", page);
    }
    assert.equal(await allowed, mode === "ask", "saved mode controls authorization");
    assert.equal(state.pendingApprovals.size, 0, "card is settled and cleared");
    if (mode === "plan") {
      assert.equal(nodes.get("approvalError").textContent, reason, "real approval renderer shows refusal text");
      assert.equal(vm.runInContext("[...approvalAnswers.values()].at(-1).status", page), "failed");
      tab.pendingApprovals = []; vm.runInContext("renderToolApproval()", page);
      assert.equal(nodes.get("approvalPanel").hidden, true);
      assert.equal(toasts.at(-1), reason, "refusal remains visible when state removes the card");
      assert.ok(notes.includes(reason), "refusal also remains in the tab's page notes");
    } else assert.equal(vm.runInContext("[...approvalAnswers.values()].at(-1).status", page), "done");
  }
});

test("P3 every shared Plan tool is refused in lowercase and mixed case by the real answer handler", async (t) => {
  const f = await setup(t);
  await state.settingsService.setPermissionMode("tab1", "p3-plan", "plan", undefined, async () => true, () => false);
  const tools = ["Edit", "MultiEdit", "Write", "NotebookEdit", "Bash", "PowerShell"];
  for (const name of tools) for (const tool of [name, name.toLowerCase(), [...name].map((char, i) => i % 2 ? char.toUpperCase() : char.toLowerCase()).join("")]) {
    const allowed = askLeaderApproval("tab1", f.actor.instance, tool, {});
    const card = [...state.pendingApprovals.values()][0]; assert.ok(card, `${tool}: card FOUND`);
    const requestId = `p3-${tool}`;
    handleMessage(f.ws, JSON.stringify({ type: "answerApproval", requestId, tabId: "tab1", approvalId: card.approvalId, allow: true }));
    assert.equal(await allowed, false, `${tool}: saved Plan must refuse every shared mutating tool`);
    assert.ok(f.replies.some((r) => r.requestId === requestId && r.type === "error" && r.message === reason), `${tool}: visible refusal FOUND`);
  }
});
