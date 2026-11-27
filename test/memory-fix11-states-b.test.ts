import "./pack-b-isolation.ts";
import test from "node:test";
import { withPage } from "./pack18-editor-harness.ts";
import { NEW_EVENTS, runCell, setUp, type State } from "./memory-draft-states.ts";

// Fix round 9, class test (rule 6): the same draft table with the three new events (Esc then resume, another tab and back, deleted then Esc then resume), states 4 to 6.
const STATES: State[] = ["note deleted elsewhere", "refused, known draft", "refused, unknown draft"];
for (const state of STATES) for (const event of NEW_EVENTS) {
  test(`MM fix11 table: ${state} x ${event}`, async () => { await withPage(async (page) => { await setUp(page, state); await runCell(page, state, event); }); });
}
