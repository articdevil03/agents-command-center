import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// These fixtures exercise crew execution and adapter behavior, not Leader restrictions.
// Use the real persisted tab setting so production startup reads the explicit OFF choice.
export function disableFixtureCrewOnly(dataRoot: string, tabIds: string[]): void {
  // Seed settings before startup without importing config-files ahead of temp-root isolation.
  mkdirSync(join(dataRoot, "config"), { recursive: true });
  writeFileSync(join(dataRoot, "config", "workflow-gates.json"), JSON.stringify({
    version: 1, revision: 1, defaults: {},
    tabs: Object.fromEntries(tabIds.map((tabId) => [tabId, { "crew-only": false }])),
    offChoices: tabIds.map((tabId) => ({ gate: "crew-only", scope: "tab", tabId,
      at: new Date().toISOString(), ownerNote: "Crew execution fixture explicitly permits its Leader adapter." })),
  }));
}

// Legacy permission tests isolate the approval policy with the same injected reader as A4b.
export function fixtureLeaderOptions(build: typeof import("../server/leader.ts").buildLeaderOptions): typeof build {
  return (...args) => { args[11] = () => false; return build(...args); };
}

// Fakes play the owner's steps while their logs retain the complete production prompt.
// The normal turn wrapper is outside Current message; steers carry raw owner text.
export function fixtureOwnerText(text: string): string {
  return text.split("Current message:\n").at(-1)!;
}
