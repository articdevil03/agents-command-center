// Final audit fixes 2 and 4 (two windows). Each row is [name, file, from, to]: `from` is found exactly once and the catching test (afWindowsCatch) must fail on a real assertion.
const MSG = "server/main/memory-messages.ts", CHAT = "server/main/messages/chat.ts", STORE = "server/chat-store.ts";
export const afWindowsMutations = [
  ["afw-draft-add-revision-setter", MSG, "saved.notes[saved.notes.length - 1].id, saved.revision);", "saved.notes[saved.notes.length - 1].id, 0);"],
  ["afw-draft-retry-revision-setter", MSG, "draftIds.remember(draftScope(tabId), draftId, known, saved.revision);", "void saved;"],
  ["afw-draft-other-window-guard", MSG, "|| current.memory.revision === remembered.revision;", "|| true;"],
  ["afw-undo-revision-guard", CHAT, "if (chatStore.counters(tabId).revision !== undo.snapshot.revision + 1) {", "if (false) {"],
  ["afw-clear-revision-setter", STORE, "const revision = current.revision + 1;", "const revision = current.revision + 2;"],
];
export const afWindowsCatch = {
  "afw-draft-add-revision-setter": "test/memory-fix7-server.test.ts",
  "afw-draft-retry-revision-setter": "test/memory-fix7-server.test.ts",
  "afw-draft-other-window-guard": "test/memory-fix7-server.test.ts",
  "afw-undo-revision-guard": "test/af-chat.test.ts",
  "afw-clear-revision-setter": "test/round2-seats-clear.test.ts",
};
