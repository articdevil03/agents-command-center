import { Writable } from "node:stream";

// A real writable records bytes and exposes writableEnded after the runner sends EOF.
export class RecordingInput extends Writable {
  chunks: Buffer[] = [];
  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.chunks.push(Buffer.from(chunk));
    callback();
  }
  get text(): string { return Buffer.concat(this.chunks).toString("utf8"); }
}
