import assert from "node:assert/strict";
import { createServer } from "node:http";

// No filesystem URL resolution. Only the generated manifest and its exact named assets are served.
export function createFeed() {
  let mode = "normal", assets = new Map(), port = 0;
  const requests = [], sockets = new Set();
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://127.0.0.1").pathname.slice(1);
    const row = { path, mode }; requests.push(row);
    if (mode === "404" || mode === "429") { res.writeHead(Number(mode)); res.end("proof failure"); return; }
    const bytes = assets.get(path);
    if (!bytes) { res.writeHead(404); res.end("missing"); return; }
    res.writeHead(200, { "Content-Length": bytes.length, "Content-Type": "application/octet-stream" });
    if (path.endsWith(".exe") && mode === "partial") {
      row.advertised = bytes.length;
      res.flushHeaders();
      const part = bytes.subarray(0, Math.max(1, bytes.length >> 1));
      res.write(part, () => {
        row.flushed = part.length;
        // Yield after flushing so the client can observe the partial response body.
        setTimeout(() => { row.truncated = true; res.destroy(); }, 100);
      });
      return;
    }
    if (path.endsWith(".exe") && mode === "tampered") { const changed = Buffer.from(bytes); changed[0] ^= 1; res.end(changed); return; }
    res.end(bytes);
  });
  server.on("connection", (socket) => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  return {
    requests,
    set(next, nextMode = "normal") { assert.ok(next instanceof Map && next.size > 0, "real feed assets required"); assets = next; mode = nextMode; requests.length = 0; },
    async listen() {
      if (!server.listening) await new Promise((done, reject) => {
        const failed = (error) => { server.off("listening", opened); reject(error); };
        const opened = () => { server.off("error", failed); done(); };
        server.once("error", failed); server.once("listening", opened); server.listen(port, "127.0.0.1");
      });
      port = server.address().port;
      return `http://127.0.0.1:${server.address().port}/`;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise((done, reject) => server.close((error) => error ? reject(error) : done()));
      assert.equal(server.listening, false, "owned feed stopped");
    },
  };
}
