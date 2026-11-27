// Fix round 7: shared hooks for the memory fix-9 tests. The store of the server's data root is already open when a test starts, so a failing creation is made the way it really fails:
// a store for a root with no open store yet is built, and opening that root's folder is denied with a Windows path in the message.
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const WU = ["C:", "Users"].join("\\");
export const SECRET = WU + "\\private-owner\\AppData\\command-center\\config\\memory\\tab-alpha-dev.json";
/** Every text a page could see must be free of a path, a system code and the raw message. */
export const PLAIN = /[\\/]|\bC:|private-owner|EACCES|EPERM|permission denied/;
/** While set, creating the data root's store fails with `code`. `times` limits how many creations fail (default: all of them). Returns the restore function and the count of failed creations. */
export function failStoreCreation(root: string, code: string, times = Infinity): { restore: () => void; failures: () => number } {
  const realResolve = path.resolve, realLstat = fs.lstatSync, key = root.toLowerCase();
  let failed = 0, armed = false;
  (path as any).resolve = (...args: string[]) => {
    // Only the memory store's own calls see the hook (other code resolves the same root and must not).
    if (args.length === 1 && String(args[0]).toLowerCase() === key && failed < times && /memory[\/]store\.ts/.test(new Error().stack ?? "")) { armed = true; return `${realResolve(root)}${path.sep}fresh-store-key`; }
    return realResolve(...args);
  };
  (fs as any).lstatSync = (target: any, ...rest: any[]) => {
    if (armed && String(target).toLowerCase().includes("fresh-store-key")) { failed += 1; armed = false; throw Object.assign(new Error(`${code}: permission denied, lstat '${SECRET}'`), { code }); }
    return (realLstat as any)(target, ...rest);
  };
  syncBuiltinESMExports();
  return { restore: () => { (path as any).resolve = realResolve; (fs as any).lstatSync = realLstat; syncBuiltinESMExports(); }, failures: () => failed };
}
