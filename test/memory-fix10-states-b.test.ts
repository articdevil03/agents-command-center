import "./pack-b-isolation.ts";
import test from "node:test";
import { withPage } from "./pack18-editor-harness.ts";
import { EVENTS, runCell, setUp, type State } from "./memory-draft-states.ts";

// Fix round 8, class test (rule 6): the draft-to-note link as a table, states 4 to 6 (the table and its driver: memory-draft-states.ts).
const STATES: State[] = ["note deleted elsewhere", "refused, known draft", "refused, unknown draft"];
for (const state of STATES) for (const event of EVENTS) {
  test(`MM fix10 table: ${state} x ${event}`, async () => { await withPage(async (page) => { await setUp(page, state); await runCell(page, state, event); }); });
}
