import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { withPage, click, delay, deliver } from "./pack18-editor-harness.ts";
import { installMemory, openMemory, typeInto } from "./memory-page-helpers.ts";
import { setUp } from "./memory-draft-states.ts";
import { settle } from "./memory-draft-invariants.ts";

// Fix round 14. THE RULE: whenever any message on the Memory page names Reload, exactly ONE enabled Reload control is on the page, and pressing it
// sends a new read and removes the message. The first test reads the REAL list of messages that name Reload from the page's own source (so a new one
// fails the test until it is covered); the others drive each reachable one to the page.
const HANDOVER_DROPPED = "The connection dropped. Reload to see what was saved, then Save again if needed.";
const CHECK_LATE = "Could not check the saved note yet. Press Reload.";
const UNCLEAR = "Not confirmed: the answer was not understood. Reload to see what was saved.";
const MISSING = "The saved note could not be checked yet. Reload to check.";
const STALE_PIECE = " Reload to see the new notes";
const HANDOVER = { state: "present", source: "own", path: "C:\\work\\RESUME.md", content: "Saved handover text", hash: "a".repeat(64), revision: 1 };
const RELOAD = '#s-memory [data-mm="reload"]';
const STATUS = "#s-memory [data-mm-status]";

/** Every string (and template piece) of a source file, comments and regular expressions skipped; the scan must end in plain code. */
function pieces(src: string): string[] {
  const out: string[] = [], stack: Array<{ t: "code" | "tpl"; d: number }> = [{ t: "code", d: 0 }];
  let i = 0, cur = "", last = "";
  while (i < src.length) {
    const top = stack[stack.length - 1], c = src[i], n = src[i + 1];
    if (top.t === "tpl") {
      if (c === "\\") { cur += n; i += 2; } else if (c === "`") { out.push(cur); cur = ""; stack.pop(); last = "`"; i++; } else if (c === "$" && n === "{") { out.push(cur); cur = ""; stack.push({ t: "code", d: 0 }); i += 2; } else { cur += c; i++; }
      continue;
    }
    if (c === "/" && n === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && n === "*") { i = src.indexOf("*/", i + 2) + 2; continue; }
    if (c === '"' || c === "'") {
      let text = ""; i++;
      while (src[i] !== c) { if (src[i] === "\\") i++; text += src[i]; i++; }
      out.push(text); i++; last = c; continue;
    }
    if (c === "`") { stack.push({ t: "tpl", d: 0 }); cur = ""; i++; continue; }
    if (c === "/" && (last === "" || "(,=:[!&|?{};".includes(last))) {
      i++; let inClass = false;
      while (src[i] !== "/" || inClass) { if (src[i] === "\\") i++; else if (src[i] === "[") inClass = true; else if (src[i] === "]") inClass = false; i++; }
      i++; last = "/"; continue;
    }
    if (c === "{") top.d++;
    else if (c === "}") { if (top.d === 0 && stack.length > 1) { stack.pop(); i++; last = "}"; continue; } top.d--; }
    if (!/\s/.test(c)) last = c;
    i++;
  }
  assert.equal(stack.length, 1, "the scan ended inside a string or template: the scanner is lost");
  return out;
}

const COVERED: Record<string, string> = { // message -> the scenario below that drives it
  [`editor.js|${HANDOVER_DROPPED}`]: "dropped handover save", [`editor.js|${CHECK_LATE}`]: "late check", [`editor.js|${UNCLEAR}`]: "unclear answer",
  [`view.js|${MISSING}`]: "missing note, failed check", [`view.js|${STALE_PIECE}`]: "stale refusal", "view.js|Reload": "the three Reload buttons (stale box, note form, status line)",
};

// W0 covers ONLY the literal string pieces of public/memory/*.js (a template literal counts as its pieces). It does not scan public/app, server replies, or a
// message built by joining pieces (a concatenation is not reconstructed). It lists the pieces naming Reload and, in the same scan, the pieces naming "Check again".
const CHECK_AGAIN = ["editor.js|Could not read the notes yet. Press Check again.", "view.js|Check again"]; // the late-read line, and the unreadable view's button

test("MM fix16 W0: the string pieces in public/memory/*.js that name Reload (or Check again) are exactly the covered sets", () => {
  const found: string[] = [], again: string[] = [];
  for (const file of readdirSync("public/memory").filter((name) => name.endsWith(".js"))) {
    const all = pieces(readFileSync(`public/memory/${file}`, "utf8"));
    assert.ok(all.length > 30 || file === "draft-link.js", `${file}: the scan found its strings (${all.length})`);
    for (const piece of all) { if (piece.includes("Reload")) found.push(`${file}|${piece}`); if (piece.includes("Check again")) again.push(`${file}|${piece}`); }
  }
  const expected = [...Object.keys(COVERED), "view.js|Reload", "view.js|Reload"].sort();
  assert.deepEqual(found.sort(), expected, "a new message or button that names Reload must be added to COVERED and driven below");
  assert.deepEqual(again.sort(), [...CHECK_AGAIN].sort(), "a new piece naming Check again must be added to CHECK_AGAIN and driven in memory-fix17-page (A3)");
});

const reads = (ev: any) => ev("window.__mem.served.filter((m)=>m.type==='getMemory').length");
const textAt = (ev: any, selector: string) => ev(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
const enabledReloads = async (ev: any) => JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(RELOAD)})].filter((b)=>!b.disabled).map((b)=>b.dataset.focusKey))`)) as string[];

/** The message is shown, exactly one enabled Reload is on the page, pressing it sends a new read, and afterwards the message is gone. */
async function proveOne(page: any, where: string, shown: { selector: string; text: string }, gone: { selector: string; text: string | null }, key?: string | string[]) {
  const { ev, waitFor } = page;
  assert.ok(String(await textAt(ev, shown.selector)).includes(shown.text), `${where}: the message is shown (${await textAt(ev, shown.selector)})`);
  const keys = await enabledReloads(ev);
  assert.equal(keys.length, 1, `${where}: exactly one enabled Reload (${keys.join(",")})`);
  if (key) assert.ok([key].flat().includes(keys[0]), `${where}: it is the ${[key].flat().join(" or ")} control (${keys[0]})`);
  const mid = (await reads(ev)) as number;
  await click(ev, RELOAD);
  await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${mid}`, `FOUND ${where}: Reload sent a new read`);
  await ev("window.__mem.holdReads=false;window.__mem.release();true"); await settle(ev);
  const after = await textAt(ev, gone.selector);
  assert.ok(gone.text === null ? after === null : !String(after ?? "").includes(gone.text), `${where}: the message is gone after Reload (${after})`);
}

const waitStatus = (page: any, text: string, where: string) => page.waitFor(`document.querySelector('#s-memory [data-mm-status]')?.textContent===${JSON.stringify(text)}`, `FOUND ${where}: the line is up`, 20_000);
/** Save is pressed and held, the connection drops before any reply, and the page reconnects and reads again. */
async function dropAfterSave(page: any, type: string) {
  const { ev, waitFor } = page;
  await ev("window.__mem.hold=true;true");
  await click(ev, '#s-memory [data-mm="save"]');
  await waitFor(`window.__mem.held.some(([m])=>m.type===${JSON.stringify(type)})`, "FOUND the save is held");
  const before = (await reads(ev)) as number;
  await ev("window.__socket.close();window.__mem.held=[];window.__mem.hold=false;true");
  await waitFor(`connState==='on'&&window.__mem.served.filter(m=>m.type==='getMemory').length>${before}`, "FOUND the automatic read after the reconnect", 20_000);
}
async function handoverPage(page: any) {
  const { ev, waitFor, fixed } = page;
  await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", handover: HANDOVER }]);
  await openMemory(ev, waitFor);
  await click(ev, '#s-memory [data-mm="hedit"]'); await typeInto(ev, "hbody", "changed handover");
}

test("MM fix16 W1: a dropped HANDOVER save names Reload, the automatic read shows the unchanged notes, and there is one Reload", async () => {
  await withPage(async (page) => {
    await handoverPage(page);
    await dropAfterSave(page, "editMemoryHandover");
    await waitStatus(page, HANDOVER_DROPPED, "dropped handover");
    assert.equal(await page.ev("document.querySelector('#s-memory [data-mm-stale]')"), null, "no stale banner: the read returned the same revision");
    await proveOne(page, "dropped handover save", { selector: STATUS, text: HANDOVER_DROPPED }, { selector: STATUS, text: HANDOVER_DROPPED }, "mm-reload-late");
  });
});

test("MM fix16 W2: a dropped NOTE save does not name Reload, and the page does not add a pointless one", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n1", title: "One", body: "b" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]'); await typeInto(ev, "title", "Fresh"); await typeInto(ev, "body", "text");
    await dropAfterSave(page, "addMemoryNote");
    await waitStatus(page, "The connection dropped. Press Save again. A note that was already saved will not be added twice.", "dropped note");
    assert.deepEqual(await enabledReloads(ev), [], "the text names no Reload, so none is offered");
  });
});

test("MM fix16 W3: an answer the page does not understand names Reload and has exactly one", async () => {
  await withPage(async (page) => {
    const { ev } = page;
    await handoverPage(page);
    await ev(`window.__mem.handoverReply={outcome:"mystery",changeResult:{ok:true,project:{status:"saved",path:"x",reason:null},vault:{status:"skipped",path:null,reason:"No vault copy."}}};true`);
    await click(ev, '#s-memory [data-mm="save"]');
    await waitStatus(page, UNCLEAR, "unclear answer");
    await proveOne(page, "unclear answer", { selector: STATUS, text: UNCLEAR }, { selector: STATUS, text: UNCLEAR }, "mm-reload-late");
  });
});

test("MM fix16 W4: the late check line has exactly one Reload (linked edit), and so does the missing note whose check never answered", async () => {
  await withPage(async (page) => {
    const { ev, waitFor } = page;
    await ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
    await setUp(page, "linked edit");
    const before = (await reads(ev)) as number;
    await ev("window.__mem.holdReads=true;window.__socket.close();true");
    await waitFor(`window.__mem.served.filter((m)=>m.type==='getMemory').length>${before}`, "FOUND the automatic read is held");
    await delay(1500);
    await proveOne(page, "late check", { selector: STATUS, text: CHECK_LATE }, { selector: STATUS, text: CHECK_LATE }, "mm-reload-late");
  });
  await withPage(async (page) => {
    const { ev, waitFor } = page;
    await ev("window.CC_MEMORY.CHECK_DEADLINE_MS=300;true");
    await setUp(page, "sent, reply lost");
    await ev("window.__mem.refuse='Plain refusal.';window.__mem.holdReads=true;true");
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("window.__mem.held.some(([m])=>m.type==='getMemory')", "FOUND the check is held");
    await delay(1500);
    assert.equal(await textAt(ev, "#s-memory [data-mm-gone]"), MISSING, "the form says the saved note could not be checked");
    await proveOne(page, "missing note, failed check", { selector: STATUS, text: CHECK_LATE }, { selector: STATUS, text: CHECK_LATE }, ["mm-reload", "mm-reload-note"]);
  });
});

test("MM fix16 W5: a stale refusal has exactly one Reload, the stale box's", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await installMemory(ev, [{ tabId: fixed.id, tabName: "Development", notes: [{ id: "n1", title: "One", body: "b" }] }]);
    await openMemory(ev, waitFor, "[data-mm-row]");
    await click(ev, '#s-memory [data-mm="add"]'); await typeInto(ev, "title", "Fresh"); await typeInto(ev, "body", "text");
    await ev(`(()=>{window.__mem.tabs[${JSON.stringify(fixed.id)}].revision+=5;return true})()`);
    await click(ev, '#s-memory [data-mm="save"]');
    await waitFor("document.querySelector('#s-memory [data-mm-stale]') !== null", "FOUND the stale box");
    assert.equal(await textAt(ev, STATUS), "Not saved: these notes changed somewhere else.");
    await proveOne(page, "stale refusal", { selector: "#s-memory [data-mm-stale]", text: STALE_PIECE.trim() }, { selector: "#s-memory [data-mm-stale]", text: null }, "mm-reload");
    assert.equal(await textAt(ev, STATUS), "", "the refusal line is gone too");
  });
});

test("MM fix16 W6: a message that names Reload while the stale box is up still has exactly one Reload, the stale box's", async () => {
  await withPage(async (page) => {
    const { ev, waitFor, fixed } = page;
    await handoverPage(page);
    await dropAfterSave(page, "editMemoryHandover");
    await waitStatus(page, HANDOVER_DROPPED, "dropped handover, then stale");
    await deliver(ev, { type: "memoryChanged", tabId: fixed.id, available: true, revision: 99 });
    await waitFor("document.querySelector('#s-memory [data-mm-stale]') !== null", "FOUND the stale box");
    assert.equal(await textAt(ev, STATUS), HANDOVER_DROPPED, "the line that names Reload is still up");
    await proveOne(page, "dropped handover while stale", { selector: STATUS, text: HANDOVER_DROPPED }, { selector: STATUS, text: HANDOVER_DROPPED }, "mm-reload");
    assert.equal(await textAt(ev, "#s-memory [data-mm-stale]"), null, "the stale box is gone after Reload");
  });
});
