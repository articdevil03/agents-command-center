import type { Writable } from "node:stream";

// Buffer length is bytes, not JS characters. end(buffer) sends the entire brief
// with backpressure and closes stdin after the last byte has been queued.
export function deliverBrief(input: Writable | null, prompt: string, fail: (error: Error) => void): void {
  let failed = false;
  const onError = (error: Error): void => {
    if (failed) return;
    failed = true;
    fail(new Error(`Could not deliver Claude brief through stdin: ${error.message}`, { cause: error }));
  };
  if (!input) { onError(new Error("stdin pipe is unavailable")); return; }
  input.on("error", onError);
  try { input.end(Buffer.from(prompt, "utf8"), (error?: Error | null) => { if (error) onError(error); }); }
  catch (error) { onError(error instanceof Error ? error : new Error(String(error))); }
}
