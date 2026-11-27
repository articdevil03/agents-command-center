import assert from "node:assert/strict";

// The block a Leader or a worker receives from the Memory manager: its header names the revision and the JSON sits between a fresh BEGIN and END line.
// Pure text, no server import, so a fixture that must load the server in its own order can use it.
export function memoryBlock(text: string) {
  // At the start of a line: the chat history a Leader is handed back is escaped JSON, where no line can start with this header.
  if (!/^Saved notes for this tab \(revision /m.test(text)) return null;
  const match = /^Saved notes for this tab \(revision (\d+)\)[^\n]*BEGIN-([0-9a-f]{24}) and END-\2\.\nBEGIN-\2\n([^\n]*)\nEND-\2$/m.exec(text);
  assert.ok(match, "the block has the exact framing");
  return { revision: Number(match![1]), marker: match![2], raw: match![3], data: JSON.parse(match![3]) };
}
