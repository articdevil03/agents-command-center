// Mutation rows for audit findings 15, 16 and 18 (memory export reasons and summary, removed-tab text). Each `from` text occurs exactly once in its target.
export const afMemoryExportMutations = [
  ["af-memexport-unreadable-only-reason", "server/memory/export.ts",
    "leftOut.length ? UNREADABLE_ONLY :",
    "false ? UNREADABLE_ONLY :"],
  ["af-memexport-header-more-count", "server/main/memory-export.ts",
    "`and ${leftOut.length - (MAX_LEFT_OUT - 1)} more`",
    "`and ${leftOut.length - MAX_LEFT_OUT} more`"],
  ["af-memexport-header-nine-names", "server/main/memory-export.ts",
    "...leftOut.slice(0, MAX_LEFT_OUT - 1)",
    "...leftOut.slice(0, MAX_LEFT_OUT)"],
  ["af-memexport-removed-empty-text", "public/memory/view.js",
    "m.removed ? EMPTY_REMOVED : EMPTY)",
    "EMPTY)"],
  ["af-memexport-removed-intro-chat-footer", "public/memory/view.js",
    "m.removed ? null : h(\"p\", { class: \"settings-help mm-chat\" }, CHAT_LINE)",
    "h(\"p\", { class: \"settings-help mm-chat\" }, CHAT_LINE)"],
];
// mutation name -> the test file that must go red
export const afMemoryExportCatchMap = {
  "af-memexport-unreadable-only-reason": "test/memory-export.test.ts",
  "af-memexport-header-more-count": "test/memory-export.test.ts",
  "af-memexport-header-nine-names": "test/memory-export.test.ts",
  "af-memexport-removed-empty-text": "test/memory-fix17-page.test.ts",
  "af-memexport-removed-intro-chat-footer": "test/memory-fix17-page.test.ts",
};
