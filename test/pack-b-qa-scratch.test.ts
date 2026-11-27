import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync, unlinkSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { importWithTempDataRoot } from "./temp-root.ts";
const { modules: { fixedServer } } = await importWithTempDataRoot(() => import("./fixed-crew-execution-helpers.ts"));
const { scratchRows, readTaskScratch } = await import("../server/fixed-crew/task-scratch.ts");
const { retryScratchCleanup, queueScratchCleanup } = await import("../server/fixed-crew/task-scratch-cleanup.ts");
test("QA real uploads coexist with three real crew launches and startup cleanup", async () => {
  const f = await fixedServer();
  try {
    const attachments = [];
    for (const [name, mime, bytes, route] of [["notes.md","text/markdown",Buffer.from("markdown"),"paste-file"], ["notes.txt","text/plain",Buffer.from("text"),"paste-file"], ["photo.png","image/png",Buffer.from([137,80,78,71,13,10,26,10]),"paste-image"]]) {
      const response = await fetch('http://127.0.0.1:' + f.server.port + '/api/' + route, {method:"POST", headers:{"X-App-Key":f.server.key,"X-Request-Id":"upload-"+name.replace(".","-"),"Content-Type":mime,"X-File-Name":encodeURIComponent(name)},body:bytes});
      assert.equal(response.status,200,"real upload " + name); attachments.push(await response.json());
    }
    await f.c.chat("fixed","Hello");
    for (let i=0;i<3;i++) {
      f.worker({}); let result;
      await assert.doesNotReject(async () => {result=await f.assist("helper");}, "launch " + (i+1) + " must ignore attachment files");
      await f.ended(result.runId);
    }
    const rows = scratchRows(f.server.data); assert.ok(rows.length>=3);
    const row=rows[0]; queueScratchCleanup(f.server.data,row,"QA retained receipt",true);
    const messages=[]; const original=console.error; console.error=(...args)=>messages.push(args.join(" "));
    try { retryScratchCleanup(f.server.data); } finally {console.error=original;}
    assert.deepEqual(messages,[],"startup cleanup with attachments logs nothing");
    assert.equal(readTaskScratch(f.server.data,row.tabId,row.runId,false).cleanup.pending,false,"kept receipt cleaned");
    for(const attachment of attachments) assert.ok(existsSync(attachment.path),"cleanup preserves " + attachment.path);
    await f.restart();
    assert.doesNotMatch(f.server.log(), /Scratch cleanup inventory unavailable/, "startup retry ignores attachments quietly");
    const corrupt = rows[1]; writeFileSync(join(f.server.data,"scratch",corrupt.tabId,corrupt.runId+".json"),"{bad");
    assert.throws(()=>scratchRows(f.server.data), /JSON|Unexpected|property/,"own corrupt ledger stays refused");
    const ledger=join(f.server.data,"scratch",corrupt.tabId,corrupt.runId+".json");unlinkSync(ledger);mkdirSync(ledger);
    assert.throws(()=>scratchRows(f.server.data), /EISDIR|EPERM|directory/i,"own ledger replaced by a directory is refused, never silently ignored");
  } finally {await f.close();}
});
