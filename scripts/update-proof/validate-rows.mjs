import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";
import { updateMutations, updateControlMutations } from "../mutations/updates.mjs";

// Read-only validation. Does not import or execute the mutation runner.
export function validateRows(root) {
  const map = JSON.parse(readFileSync(join(root, "scripts/mutations/catch-map.json"), "utf8"));
  const rows = [...updateMutations, ...updateControlMutations], names = new Set();
  assert.ok(rows.length >= 40, `update mutation inventory FOUND=${rows.length}`);
  return rows.map(([name, file, from, to, catching]) => {
    assert.equal(names.has(name), false, `unique row: ${name}`); names.add(name);
    assert.ok(from && from !== to, `${name}: nonempty changing target`);
    const count = readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n").split(from).length - 1;
    assert.equal(count, 1, `${name}: target FOUND=${count} in ${file}`);
    const tests = readFileSync(join(root, catching), "utf8");
    assert.match(tests, /\btest\(/, `${name}: real catching test file FOUND`);
    assert.equal(map[name], catching, `${name}: runner catch map agrees`);
    return { name, file, count, catching };
  });
}
if (isMain(import.meta.url)) for (const row of validateRows(fileURLToPath(new URL("../..", import.meta.url)))) console.log(`${row.name} | ${row.file} | FOUND=${row.count} | ${row.catching}`);
