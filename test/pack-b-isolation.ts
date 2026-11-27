import { after } from "node:test";
import { lstatSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { insideTemp, removeOwnedRoot, removeOwnedRootAtExit } from "./owned-root.ts";

// Evaluated before server imports, including transitive imports in browser fixtures.
const ROOT_PREFIX = "pack-b-data-";
// Names the data root of the test process (or of the server a test started) for every process it starts. The server strips CC_DATA_DIR from the
// environment of the CLIs it launches, so a fake CLI that preloads a test helper would otherwise make a root of its OWN and be killed by the test before
// any exit hook could remove it (22 folders per full run). A process that finds the marker borrows that root and never creates or removes one.
const OWNER_ROOT = "CC_TEST_OWNER_ROOT";
const previous = process.env.CC_DATA_DIR, previousOwner = process.env[OWNER_ROOT];
const parent = tmpdir(); // a test may change TEMP later: the cleanup checks the root against the folder it was made in
// Preloaded server fixtures already carry their own temp data root. Keep it:
// replacing it here would detach the server from the workspace the test seeded.
const inherited = previous ? insideTemp(resolve(previous), parent) : null;
const marked = !inherited && previousOwner ? insideTemp(resolve(previousOwner), parent) : null;
const borrowed = inherited ?? (marked && lstatSync(marked, { throwIfNoEntry: false })?.isDirectory() ? marked : null);
const owned = borrowed === null;
const root = borrowed ?? mkdtempSync(join(parent, ROOT_PREFIX));
if (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) throw new Error("Refusing linked or invalid test data root");
process.env.CC_DATA_DIR = root;
process.env.CC_TEST_FORCE_PACKAGED = "1";
process.env[OWNER_ROOT] = root;
// A late writer (a server queue that drains after this hook) can re-create files in the root: the same removal runs again when the process exits.
removeOwnedRootAtExit(root, owned, ROOT_PREFIX, parent);
// The environment is NOT put back. This process is about to end, and its exit hooks (a process-tree registry flush, a late server write) resolve the data
// root from the environment: restored, they would resolve to the repo's own logs/ and leave a .children-<pid>.json there (seen in a full run); left pointing
// at the removed root, the same late write fails safe (the registry writer never re-creates a missing data root).
after(() => {
  if (!removeOwnedRoot(root, owned, ROOT_PREFIX, parent)) throw new Error("Test data root was not removed");
});
