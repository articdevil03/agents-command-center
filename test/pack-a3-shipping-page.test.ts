import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { editorTestMs, withPage, skipped, click, press, deliver, deliverState, J, taskFixture } from "./pack18-editor-harness.ts";

const hostile = '<img src=x onerror="window.__pwned=1">';
const offer = { tabId: "example-development", repository: true, branch: "main", commit: true, push: true, defaults: ["commit"], digest: "a".repeat(64),
  destination: { displayUrl: `https://example.invalid/${hostile}`, remote: "origin", localBranch: "main", destinationBranch: "release" } };

test("first plan shows shipping and destination, sends the owner's choice and refreshes a stale offer", { timeout: editorTestMs(90_000) }, async (t) => {
  if (skipped(t)) return;
  await withPage(async ({ ev, page, waitFor, discovered, fixed, work }) => {
    let version = 0;
    const serve = async (shippingOffer: any, plannedShipping: string[] = [], approved = false, planVersion = 1) => {
      const task = taskFixture(work, fixed.id, approved ? "approved" : "planned");
      task.planVersion = planVersion; if (planVersion > 1) task.scopeWasApproved = true; if (approved) task.ownerScopeApproval.planVersion = planVersion;
      task.recordRevision = ++version; task.plan.shipping = plannedShipping;
      if (approved) task.plan.shippingDestination = shippingOffer.destination;
      const from = await ev('window.__sent.length');
      await deliverState(ev, discovered, `state.projects[0].tabs[0].fixedTask=${J({ taskId: task.id, planVersion, detailRevision: task.recordRevision })}`);
      await waitFor(`window.__sent.slice(${from}).some(m=>m.type==='getFixedTask')`, "task read");
      const request = await ev(`window.__sent.slice(${from}).find(m=>m.type==='getFixedTask')`);
      await deliver(ev, { type: "fixedTask", requestId: request.requestId, tabId: fixed.id, task, shippingOffer });
    };
    const values = () => ev(`[...document.querySelectorAll('[data-fct-shipping]')].map(e=>[e.value,e.checked,e.labels[0].textContent])`);
    const label = () => ev(`document.querySelector('[data-fct-approve=plan]')?.textContent`);
    await serve(offer);
    assert.deepEqual((await values()).map((row: any[]) => row.slice(0, 2)), [["local", false], ["commit", true], ["push", false]], "card must expose all three choices and commit default");
    assert.match((await values())[2][2], /Commit and push to https:.*origin, branch release/);
    const guidanceSource = readFileSync(new URL("../server/fixed-crew/task-shipping.ts", import.meta.url), "utf8");
    const guidance = guidanceSource.match(/export const SHIPPING_GUIDANCE = "(.*)";/)?.[1];
    assert.ok(guidance, "SHIPPING_GUIDANCE must be FOUND");
    assert.doesNotMatch(guidance, /stays local|Keep the work local\. No commit or push/, "empty shipping must not promise local-only work");
    assert.match(guidance, /server default: a local commit to the current branch when Git can commit/);
    assert.match(guidance, /choose what ships on the plan card/);
    assert.equal((await values()).find((row: any[]) => row[1])?.[2], "Commit to main", "preselected radio text matches the guidance's current-branch commit default");
    assert.equal(await label(), "Approve plan and commit");
    assert.deepEqual(await ev(`({images:document.querySelectorAll('#fixedView img').length,pwned:window.__pwned??null})`), { images: 0, pwned: null });
    assert.ok((await values())[2][2].includes(hostile), "destination stays literal text");
    await click(ev, '[data-fct-shipping][value=local]'); assert.equal(await label(), "Approve plan, keep local");
    await ev(`document.querySelector('[data-fct-shipping][value=push]').focus()`); await press(page, " " ); assert.equal(await label(), "Approve plan, commit and push");
    const from = await ev('window.__sent.length');
    await click(ev, '[data-fct-approve=plan]');
    const sent = await ev(`window.__sent.slice(${from}).filter(m=>m.type==='approveFixedPlan')`);
    assert.equal(sent.length, 1); assert.deepEqual(sent[0].shipping, ["commit", "push"], "click must send owner selection, not the default"); assert.equal(sent[0].offerDigest, offer.digest);
    const refreshFrom = await ev('window.__sent.length');
    await deliver(ev, { type: "error", action: "approveFixedPlan", tabId: fixed.id, requestId: sent[0].requestId, message: "The shipping offer changed. Refresh the plan card before approving." });
    assert.match(await ev(`document.querySelector('[data-fct-status=plan]').textContent`), /shipping offer changed/);
    assert.equal(await ev(`document.querySelector('[data-fct-approve=plan]').disabled`), true, "stale offer cannot be approved while it refreshes");
    await waitFor(`window.__sent.slice(${refreshFrom}).some(m=>m.type==='getFixedTask')`, "stale offer refresh");
    const request = await ev(`window.__sent.slice(${refreshFrom}).find(m=>m.type==='getFixedTask')`);
    // Answer the refresh before advancing the summary again.
    const task = taskFixture(work, fixed.id, "planned"); task.recordRevision = version; task.plan.shipping = [];
    await deliver(ev, { type: "fixedTask", requestId: request.requestId, tabId: fixed.id, task, shippingOffer: { ...offer, digest: "b".repeat(64) } });
    assert.equal(await label(), "Approve plan and commit", "new offer clears old choice");
    for (const [repository, reason] of [[false, "Not a Git folder"], [true, "No remote is set up"], [true, "More than one remote"]]) {
      await serve({ ...offer, repository, commit: repository, push: false, defaults: repository ? ["commit"] : [], unavailable: reason, digest: String(version).repeat(64) }, ["push"]);
      assert.equal((await values()).some((row: any[]) => row[0] === "push"), false, "unavailable push is hidden even when Planner requested it");
      assert.match(await ev(`document.querySelector('[data-fct-card=plan]').textContent`), new RegExp(reason as string));
      assert.equal(await label(), repository ? "Approve plan and commit" : "Approve plan, keep local");
    }
    await serve({ ...offer, destination: { ...offer.destination, displayUrl: "https://example.invalid/team/project.git" }, digest: "c".repeat(64) }, ["commit", "push"]);
    assert.equal(await label(), "Approve plan, commit and push", "allowed Planner choice is preselected");
    if (process.env.CC_A3_SHOTS) {
      // Command Center is a desktop app: capture the card at a normal desktop window size too.
      await page("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      for (const theme of ["light", "dark"]) {
        await ev(`document.body.classList.toggle("light", ${J(theme)} === "light")`);
        await new Promise((ok) => setTimeout(ok, 1000)); const shot = await page("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        writeFileSync(`${process.env.CC_A3_SHOTS}-desktop-${theme}.png`, Buffer.from(shot.result.data, "base64"));
      }
    }
    await click(ev, ".rtg");
    await page("Emulation.setDeviceMetricsOverride", { width: 360, height: 1400, deviceScaleFactor: 1, mobile: false });
    await waitFor(`getComputedStyle(document.querySelector("#stage")).gridTemplateColumns.startsWith("60px ")`, "compact crew rail");
    for (const theme of ["light", "dark"]) {
      await ev(`document.body.classList.toggle("light", ${J(theme)} === "light")`);
      assert.equal(await ev(`document.querySelector('[data-fct-card=plan]').scrollWidth <= document.querySelector('[data-fct-card=plan]').clientWidth`), true, "card fits 360px");
      if (process.env.CC_A3_SHOTS) {
        await new Promise((ok) => setTimeout(ok, 1000)); const shot = await page("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        writeFileSync(`${process.env.CC_A3_SHOTS}-${theme}.png`, Buffer.from(shot.result.data, "base64"));
      }
    }
    await serve({ ...offer, commit: false, defaults: [], digest: "d".repeat(64) }, ["push"]);
    assert.equal(await label(), "Approve plan, keep local", "no commit support cannot preselect a push-only plan");
    await serve(offer, ["push"], false, 2);
    assert.deepEqual(await values(), [], "revised plans retain their saved shipping, without first-plan choices");
    assert.equal(await label(), "Approve plan", "revised plan approval does not promise destination consent");
    assert.match(await ev(`document.querySelector('[data-fct-card=plan]').textContent`), /Push asks you to confirm the destination when it runs\./);
    await page("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    for (const theme of ["light", "dark"]) {
      await ev(`document.body.classList.toggle("light", ${J(theme)} === "light")`);
      assert.equal(await ev(`document.querySelector('[data-fct-card=plan]').scrollWidth <= document.querySelector('[data-fct-card=plan]').clientWidth`), true, "revised desktop card fits in both themes");
      if (process.env.CC_A3_SHOTS) {
        const shot = await page("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        writeFileSync(`${process.env.CC_A3_SHOTS}-revised-${theme}.png`, Buffer.from(shot.result.data, "base64"));
      }
    }
    await serve(offer, ["commit", "push"], true, 2);
    assert.deepEqual(await values(), [], "approved plan has text only");
    assert.match(await ev(`document.querySelector('[data-fct-card=plan-approved]').textContent`), /Commit to the current branch when it runs\. Push asks you to confirm the destination when it runs\./);
    assert.deepEqual(await ev('window.__ccErrors'), []);
  }, { fixture: "fixed" });
});
