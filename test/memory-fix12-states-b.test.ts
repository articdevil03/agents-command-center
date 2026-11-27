import "./pack-b-isolation.ts";
import test from "node:test";
import { withPage } from "./pack18-editor-harness.ts";
import { fix12Events, runCell, setUp, type State } from "./memory-draft-states.ts";

// Fix round 10, class test (rule 6): the draft table with the two new events (notes unreadable then readable; Save pending, undo, Esc), states 4 to 6.
const STATES: State[] = ["note deleted elsewhere", "refused, known draft", "refused, unknown draft"];
for (const state of STATES) for (const event of fix12Events(state)) {
  test(`MM fix12 table: ${state} x ${event}`, async () => { await withPage(async (page) => { await setUp(page, state); await runCell(page, state, event); }); });
}
