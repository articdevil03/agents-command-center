import test from "node:test";
import assert from "node:assert/strict";
import { withPage, editorTestMs, skipped, click, deliver, J, delay } from "./pack18-editor-harness.ts";
import { chatRequestErrorDetails } from "../server/chat-store.ts";

// Final audit finding 12: every preference control is optimistic, and a refused write must put the control back. Real Chrome, the real page, a fake
// socket whose refusals are delivered the way the server sends them (type error, action updateClientPref, the page's own requestId).
const REFUSED = "Your preferences could not be saved. Your previous choices have been kept.";

test("the server's refusal names the action and the page's request id, which is what the page matches on", () => {
  assert.deepEqual(chatRequestErrorDetails({ type: "updateClientPref", requestId: "abc123" }), { action: "updateClientPref", requestId: "abc123" });
});

type Ev = (expression: string) => Promise<any>;
const sentPrefs = (ev: Ev, key: string): Promise<any[]> => ev(`window.__sent.filter((m)=>m.type==="updateClientPref"&&m.key===${J(key)})`);
const refuse = (ev: Ev, message: any) => deliver(ev, { type: "error", action: "updateClientPref", requestId: message.requestId, message: REFUSED });
const attr = (ev: Ev, selector: string, name: string) => ev(`document.querySelector(${J(selector)}).getAttribute(${J(name)})`);
const settingSwitch = (key: string) => `#setBody [data-setting="${key}"]`;
// The server's state with one client pref set, delivered like a broadcast.
const serverPref = (ev: Ev, key: string, value: unknown) => ev(`(()=>{window.__ccSeed.clientPrefs={...window.__ccSeed.clientPrefs,[${J(key)}]:${J(value)}};__ccDeliver({...structuredClone(window.__ccSeed),type:"state"});return true})()`);
const answerInsideSend = (ev: Ev) => ev(`(()=>{const socket=window.__socket,orig=socket.send;window.__origSend=orig;socket.send=function(raw){orig.call(this,raw);const m=JSON.parse(raw);if(m.type==="updateClientPref")this.deliver({type:"error",action:"updateClientPref",requestId:m.requestId,message:${J(REFUSED)}})};return true})()`);
const answerNormally = (ev: Ev) => ev(`(()=>{window.__socket.send=window.__origSend;return true})()`);

test("a refused switch goes back: the sound popover switch and the Settings switch always agree with the server (async and inside the send)", { timeout: editorTestMs(150_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, waitFor }) => {
    await click(ev, "#setBtn");
    await waitFor(`Boolean(document.querySelector(${J(settingSwitch("bellEnabled"))}))`, "Settings switches");
    const both = async () => [await attr(ev, "#soundSwitch", "aria-checked"), await attr(ev, settingSwitch("bellEnabled"), "aria-checked")];
    assert.deepEqual(await both(), ["false", "false"], "control: the sound starts off in both places");
    // The popover switch: shown on before the server answers, with its own request id.
    await click(ev, "#soundSwitch");
    const [first] = await sentPrefs(ev, "bellEnabled");
    assert.equal(first.value, true);
    assert.equal(typeof first.requestId, "string", "every preference write carries its own request id");
    assert.deepEqual(await both(), ["true", "true"], "pending: the choice shows in both places");
    await refuse(ev, first);
    assert.deepEqual(await both(), ["false", "false"], "refused: the popover switch and the Settings switch both went back");
    // The Settings switch, and a server that refuses inside the send itself.
    await answerInsideSend(ev);
    await click(ev, settingSwitch("bellEnabled"));
    assert.deepEqual(await both(), ["false", "false"], "refused inside the send: the Settings click leaves both switches off");
    await click(ev, "#soundSwitch");
    assert.deepEqual(await both(), ["false", "false"], "refused inside the send: the popover click leaves both switches off");
    await answerNormally(ev);
    // The setting that starts on, from Settings.
    assert.equal(await attr(ev, settingSwitch("notificationsEnabled"), "aria-checked"), "true");
    await click(ev, settingSwitch("notificationsEnabled"));
    const [note] = await sentPrefs(ev, "notificationsEnabled");
    assert.equal(await attr(ev, settingSwitch("notificationsEnabled"), "aria-checked"), "false", "pending: the optimistic choice stays until the server answers");
    await refuse(ev, note);
    assert.equal(await attr(ev, settingSwitch("notificationsEnabled"), "aria-checked"), "true", "refused: the switch is back on");
    // A confirmed write stays, and a refusal that arrives for it later changes nothing.
    await click(ev, settingSwitch("notificationsEnabled"));
    const confirmed = (await sentPrefs(ev, "notificationsEnabled")).at(-1);
    await serverPref(ev, "notificationsEnabled", false);
    assert.equal(await attr(ev, settingSwitch("notificationsEnabled"), "aria-checked"), "false", "confirmed by the server");
    await refuse(ev, confirmed);
    assert.equal(await attr(ev, settingSwitch("notificationsEnabled"), "aria-checked"), "false", "a refusal for a confirmed request is ignored");
  });
});

test("volume: a late refusal of an older send never undoes a newer one, and the newest refusal falls back to what is still pending or saved", { timeout: editorTestMs(150_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev }) => {
    const slide = (value: number) => ev(`(()=>{const el=document.getElementById("soundVol");el.value=${J(String(value))};el.dispatchEvent(new Event("change"));return true})()`);
    const shown = () => ev(`[document.getElementById("soundVol").value,document.getElementById("soundVolOut").textContent]`);
    await slide(50); await slide(30);
    const [v50, v30] = await sentPrefs(ev, "bellVolume");
    assert.notEqual(v50.requestId, v30.requestId, "each send has its own id");
    await refuse(ev, v50);
    assert.deepEqual(await shown(), ["30", "30%"], "the older refusal arrives late: the newer choice is not cleared");
    await refuse(ev, v30);
    assert.deepEqual(await shown(), ["100", "100%"], "the newest refusal: the older one already failed, so the saved volume is back");
    await slide(60); await slide(20);
    const [v60, v20] = (await sentPrefs(ev, "bellVolume")).slice(2);
    await refuse(ev, v20);
    assert.deepEqual(await shown(), ["60", "60%"], "the newest refusal falls back to the older send that is still pending");
    await refuse(ev, v60);
    assert.deepEqual(await shown(), ["100", "100%"], "and when that one is refused too the saved volume is back");
  });
});

test("theme, Details width, Details open and the crew rail are put back when the server refuses them", { timeout: editorTestMs(150_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev }) => {
    const light = () => ev(`document.body.classList.contains("light")`);
    assert.equal(await light(), true, "control: light to start");
    await click(ev, '[data-theme-toggle="dark"]');
    assert.equal(await light(), false, "pending: dark shows at once");
    await refuse(ev, (await sentPrefs(ev, "theme")).at(-1));
    assert.equal(await light(), true, "refused: light is back");
    assert.equal(await attr(ev, '[data-theme-toggle="light"]', "aria-checked"), "true", "and its radio says light");
    assert.equal(await attr(ev, '[data-theme-toggle="dark"]', "aria-checked"), "false");
    // Details open.
    const pressed = () => attr(ev, "#sideBtn", "aria-pressed");
    const before = await pressed();
    await click(ev, "#sideBtn");
    assert.notEqual(await pressed(), before, "pending: Details toggled");
    await refuse(ev, (await sentPrefs(ev, "detailsOpen")).at(-1));
    assert.equal(await pressed(), before, "refused: Details is back");
    // Width (open Details first so the grip is real).
    await serverPref(ev, "detailsOpen", true);
    const width = () => attr(ev, "#sgrip", "aria-valuenow");
    const start = await width();
    await ev(`(()=>{document.getElementById("sgrip").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true,cancelable:true}));return true})()`);
    assert.equal(Number(await width()), Number(start) + 16, "pending: the new width shows");
    await refuse(ev, (await sentPrefs(ev, "rightPanelWidth")).at(-1));
    assert.equal(await width(), start, "refused: the old width is back");
    // Crew rail.
    const rail = () => attr(ev, "#railBtn", "aria-expanded");
    const railBefore = await rail();
    await click(ev, "#railBtn");
    assert.notEqual(await rail(), railBefore, "pending: the rail toggled");
    await refuse(ev, (await sentPrefs(ev, "crewRailOpen")).at(-1));
    assert.equal(await rail(), railBefore, "refused: the rail is back");
  });
});

test("a reconnect forgets every unanswered request: a refusal from before it changes nothing and a new choice still rolls back by itself", { timeout: editorTestMs(150_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, waitFor }) => {
    await click(ev, "#setBtn");
    await waitFor(`Boolean(document.querySelector(${J(settingSwitch("notificationsEnabled"))}))`, "Settings switches");
    await click(ev, settingSwitch("notificationsEnabled"));
    const old = (await sentPrefs(ev, "notificationsEnabled")).at(-1);
    await ev(`(()=>{window.__oldSocket=window.__socket;window.__socket.close();return true})()`);
    await waitFor(`window.__socket!==window.__oldSocket&&window.__socket.readyState===1&&window.__sent.some((m)=>m.type==="hello")`, "the page reconnected", 12_000);
    await delay(100);
    assert.equal(await attr(ev, settingSwitch("notificationsEnabled"), "aria-checked"), "true", "after the reconnect the server's value shows, not the unanswered choice");
    await click(ev, settingSwitch("notificationsEnabled"));
    const next = (await sentPrefs(ev, "notificationsEnabled")).at(-1);
    assert.notEqual(next.requestId, old.requestId);
    await refuse(ev, old);
    assert.equal(await attr(ev, settingSwitch("notificationsEnabled"), "aria-checked"), "false", "the stale refusal does not touch the new choice");
    await refuse(ev, next);
    assert.equal(await attr(ev, settingSwitch("notificationsEnabled"), "aria-checked"), "true", "the new choice's own refusal puts it back");
  });
});

// Audit round 1, finding 5: a request the server already confirmed is never put back as a pending choice.
test("older request confirmed, newest refused: the server's value shows, and another window's later value is not overridden", { timeout: editorTestMs(150_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, waitFor }) => {
    await click(ev, "#setBtn");
    await waitFor(`Boolean(document.querySelector(${J(settingSwitch("bellEnabled"))}))`, "Settings switches");
    const shown = () => attr(ev, settingSwitch("bellEnabled"), "aria-checked");
    await click(ev, settingSwitch("bellEnabled")); await click(ev, settingSwitch("bellEnabled"));
    const [on, off] = await sentPrefs(ev, "bellEnabled");
    assert.deepEqual([on.value, off.value], [true, false], "control: On was sent, then Off, before any answer");
    await serverPref(ev, "bellEnabled", true);
    assert.equal(await shown(), "false", "pending: the newest choice (Off) still shows while the server has only On");
    await refuse(ev, off);
    assert.equal(await shown(), "true", "the newest was refused: the server's confirmed On shows, not a pending copy of it");
    await serverPref(ev, "bellEnabled", false);
    assert.equal(await shown(), "false", "another window's confirmed Off is shown (no stale override keeps On)");
    assert.equal(await attr(ev, "#soundSwitch", "aria-checked"), "false", "the sound popover agrees");
  });
});
