// Git Bash, from the repo folder:
// export TEMP=D:/CCT TMP=D:/CCT TMPDIR=D:/CCT CC_NO_CRASH_CATCHER=1
// CC_UPDATE_NATIVE=1 node --import ./test/crash-catcher-self.ts --test --test-concurrency=1 test/update-packaged.test.ts
// No opt-in: skip without copying, opening a feed, building or installing.
import test, { before, after } from "node:test";
import { fileURLToPath } from "node:url";
import { allocateScratch } from "./temp-root.ts";
import { nativeProof } from "../scripts/update-proof/native.mjs";
import { closeBeforeRemoval } from "../scripts/update-proof/files.mjs";

const enabled = process.env.CC_UPDATE_NATIVE === "1";
let root: string, proof: ReturnType<typeof nativeProof>;
if (enabled) {
  root = allocateScratch("cc-update-native-"); // no removal hook of its own: the one below runs after the proof has ended its processes
  // Registered before the first awaited setup, including failed builds.
  after(async () => { await closeBeforeRemoval(proof, root); });
  before(async () => { proof = nativeProof(root, fileURLToPath(new URL("..", import.meta.url))); await proof.build(); });
}
const cases = [
  ["update found and downloaded with matching hash", "normal", async () => { await proof.downloaded(); }],
  ["real successful install and saved data preservation", "normal", async () => { await proof.downloaded(); await proof.upgrade(); }],
  ["ordinary idle Quit installs closed and manual launch preserves saved data", "normal", async () => { await proof.downloaded(); await proof.ordinaryQuit(); }],
  ["tampered installer checksum rejection", "tampered", async () => { await proof.failure(["integrity-failed"]); }],
  ["equal version has no update or download", "normal", async () => { await proof.noUpdate(); }, "0.0.101"],
  ["older feed version has no update or download", "normal", async () => { await proof.noUpdate(); }, "0.0.101", "0.0.102"],
  ["offline leaves old app usable", "normal", async () => { await proof.offline(); }],
  ["real busy work refuses install then succeeds after work ends", "normal", async () => { await proof.downloaded(); await proof.upgrade(true); }],
  ["partial download never ready or installed", "partial", async () => { await proof.partial(); }],
  ["missing metadata never ready or installed", "404", async () => { await proof.failure(["metadata-missing"]); }],
  ["rate limit never ready or installed", "429", async () => { await proof.failure(["rate-limited"]); }],
] as const;
for (const [name, mode, body, version, baseVersion] of cases) test(`ccupdate native: ${name}`, { skip: !enabled, timeout: 600000 }, async () => {
  // The case's own failure is the one reported; its cleanup failure must never replace it.
  let failure: unknown;
  try { await proof.reset(mode, version, baseVersion); await body(); } catch (error) { failure = error; }
  try { await proof.endCase(failure !== undefined); } catch (error) { if (failure === undefined) failure = error; else console.error(`cleanup also failed: ${(error as Error).message}`); }
  if (failure !== undefined) throw failure;
});
