import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { retryPending } from "../server/memory/handovers.ts";
import { plainReason } from "../server/memory/plain-reason.ts";
import { file, setup } from "./memory-fix1-helpers.ts";

// Fix round 2, G4: every error text a handover result, a Leader outcome or a stored pending reason carries goes through the one plain-reason helper.
const WU = ["C:", "Users"].join("\\");
const PATH_MESSAGE = (code: string) => `${code}: operation failed, open '${WU}\\owner\\Private Notes\\.handover-9f3a.tmp' -> 'D:/vault/Command Center/Alpha/Dev RESUME.md'`;
const withCode = (code: string, message = PATH_MESSAGE(code)) => Object.assign(new Error(message), { code });
const failingWrites = (x: ReturnType<typeof setup>, make: () => Error, onWrite = 1) => { let writes = 0; return { ...x.ctx, io: { writeFileSync: (fd: number, text: string, enc: "utf8") => { if (++writes === onWrite) throw make(); writeFileSync(fd, text, enc); } } }; };
const plain = (text: string | null | undefined) => { assert.ok(text, "a reason is there"); assert.equal(/[\\/]|\b[A-Za-z]:/.test(text!), false, `no path in: ${text}`); assert.equal(/operation failed|open '|\.tmp|EACCES|EBUSY|ENOSPC/.test(text!), false, `no raw system text in: ${text}`); return text!; };
const CASES: Array<[string, () => Error, string]> = [
  ["EACCES", () => withCode("EACCES"), "Permission to write the file was denied."],
  ["EBUSY", () => withCode("EBUSY"), "The file is locked or in use by another program."],
  ["ENOSPC", () => withCode("ENOSPC"), "The disk is full."],
  ["a Windows path in a message with no code", () => new Error(PATH_MESSAGE("write failed")), "The file could not be written."],
  ["an unknown code", () => withCode("EWHATEVER"), "The file could not be written."],
];

test("MM fix3 G4: the helper maps errno codes and path-carrying messages to plain sentences, and passes our own refusals through unchanged", () => {
  for (const [name, make, expected] of CASES) assert.equal(plainReason(make()), expected, name);
  for (const own of ["These notes changed since you opened them. Reload and try again.", "The vault copy was changed outside the app, left in place", "The Leader was stopped or the tab changed, so this change was not written", "The user denied this action"]) assert.equal(plainReason(new Error(own)), own);
  assert.equal(plainReason(new SyntaxError("Unexpected token } in JSON at position 4")), "The file could not be written.");
  assert.equal(plainReason("C:\\x\\y"), "The file could not be written.", "a non-Error value with a path is not echoed");
});

test("MM fix3 G4: a project publication failure, a vault publication failure and its stored pending reason carry no path and no raw message", async () => {
  for (const [name, make, expected] of CASES) {
    const project = setup(); await project.saveLike("v1");
    const first = await project.edit("v2", failingWrites(project, make, 1));
    assert.equal(first.project.status, "failed", name); assert.equal(plain(first.project.reason), expected, name);
    const vault = setup(); await vault.saveLike("v1");
    const second = await vault.edit("v2", failingWrites(vault, make, 2));
    assert.equal(second.vault.status, "failed", name); assert.equal(plain(second.vault.reason), expected, name);
    const stored = vault.memory().pendingCopies;
    assert.equal(stored.length, 1); assert.equal(plain(stored[0].reason), expected, `${name}: the persisted pending reason is plain too`);
  }
});

test("MM fix3 G4: a delete that fails per file, and the pending reasons it stores, are plain", async () => {
  for (const [name, make, expected] of CASES) {
    const x = setup(); await x.saveLike("v1");
    const done = await x.remove({ ...x.ctx, remove: () => { throw make(); } });
    assert.equal(done.project.status, "failed", name); assert.equal(plain(done.project.reason), expected, name);
    assert.equal(done.vault.status, "failed"); assert.equal(plain(done.vault.reason), expected, name);
    const reasons = x.memory().pendingCopies.map((e: any) => e.reason);
    assert.deepEqual(reasons, [expected, expected], `${name}: both stored reasons are plain`);
  }
});

test("MM fix3 G4: a retry that fails again returns and stores a plain reason", async () => {
  const x = setup(); await x.saveLike("v1");
  const first = await x.edit("v2", failingWrites(x, () => withCode("EIO", "EIO write"), 2)); // leaves one pending vault write
  assert.equal(first.vault.status, "failed");
  for (const [name, make, expected] of CASES) {
    const retried = await retryPending({ ...x.ctx, io: { writeFileSync: () => { throw make(); } } }, { expectedRevision: x.memory().revision });
    assert.equal(retried.results[0].status, "failed", name); assert.equal(plain(retried.results[0].reason), expected, name);
    assert.deepEqual(x.memory().pendingCopies.map((e: any) => e.reason), [expected], `${name}: the stored reason is plain`);
  }
  assert.equal(file(x.vaultPath).includes("v2"), false, "the vault copy never changed");
});
