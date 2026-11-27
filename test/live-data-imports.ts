import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { stripTypeScriptTypes } from "node:module";

type Token = { value: string; index: number; literal?: boolean };
// Ignore quoted fixture programs, comments and regular expressions. Template
// expressions remain executable code and are scanned, unlike template text.
function tokens(source: string): Token[] {
  const result: Token[] = [];
  const add = (value: string, index: number, literal = false) => result.push({ value, index, literal });
  function scan(i: number, expression = false): number {
    let braces = 0;
    while (i < source.length) {
      const start = i, char = source[i];
      if (/\s/.test(char)) { i++; continue; }
      if (source.startsWith("//", i)) { i = source.indexOf("\n", i); if (i < 0) return source.length; continue; }
      if (source.startsWith("/*", i)) { const end = source.indexOf("*/", i + 2); i = end < 0 ? source.length : end + 2; continue; }
      if (char === "'" || char === '"') {
        let value = ""; i++;
        while (i < source.length && source[i] !== char) {
          if (source[i] === "\\") { value += source.slice(i, i + 2); i += 2; }
          else value += source[i++];
        }
        add(value, start, true); i++; continue;
      }
      if (char === "`") {
        let value = "", interpolated = false; i++;
        while (i < source.length && source[i] !== "`") {
          if (source[i] === "\\") { value += source.slice(i, i + 2); i += 2; }
          else if (source.startsWith("${", i)) { interpolated = true; i = scan(i + 2, true); }
          else value += source[i++];
        }
        add(interpolated ? "template" : value, start, !interpolated); i++; continue;
      }
      const previous = result.at(-1)?.value;
      if (char === "/" && (previous === undefined || /^(?:[=(:,;!?{\[&|+*%^~<>-]|return|throw|case|yield|await)$/.test(previous))) {
        let bracket = false; i++;
        while (i < source.length) {
          if (source[i] === "\\") { i += 2; continue; }
          if (source[i] === "[") bracket = true;
          if (source[i] === "]") bracket = false;
          if (source[i++] === "/" && !bracket) break;
        }
        while (/[a-z]/i.test(source[i] ?? "")) i++;
        add("regex", start); continue;
      }
      const word = /^[\w$]+/.exec(source.slice(i));
      if (word) { add(word[0], start); i += word[0].length; continue; }
      if (expression && char === "}" && braces === 0) return i + 1;
      if (char === "{") braces++;
      if (char === "}") braces--;
      add(char, start); i++;
    }
    return i;
  }
  scan(0); return result;
}

// Runtime imports only. Type-only imports cannot evaluate a data-root module.
export function imports(source: string) {
  const list = tokens(stripTypeScriptTypes(source));
  const entries: { name: string; index: number; dynamic: boolean }[] = [];
  for (let i = 0; i < list.length; i++) {
    const token = list[i], next = list[i + 1];
    if (token.literal || !["import", "export"].includes(token.value) || !next || list[i - 1]?.value === ".") continue;
    if (token.value === "import" && next.value === "(") {
      if (list[i + 2]?.literal) entries.push({ name: list[i + 2].value, index: token.index, dynamic: true });
    } else if (token.value === "import" && next.literal) entries.push({ name: next.value, index: token.index, dynamic: false });
    else if (token.value === "import" && next.value !== "." || token.value === "export" && ["*", "{"].includes(next.value)) {
      for (let j = i + 1; j < list.length && list[j].value !== ";"; j++) {
        if (list[j].value === "from" && list[j + 1]?.literal) {
          entries.push({ name: list[j + 1].value, index: token.index, dynamic: false }); break;
        }
      }
    }
  }
  return entries;
}

export function isolationProblems(root: string) {
  const files = readdirSync(join(root, "test")).filter((name) => name.endsWith(".ts")).sort();
  if (!files.length) throw new Error("Live-data isolation scanned=0 checked=0: scan found zero test files");
  const cache = new Map<string, boolean>();
  const edges = new Map<string, ReturnType<typeof imports>>();
  // These modules capture data paths, or supply the process registry's default
  // root. data-root.ts itself is a filesystem-free resolver with explicit input.
  const seeds = new Set(["server/config.ts", "server/config-files.ts", "server/main/state.ts", "server/first-run/state.ts",
    "server/chat-store.ts", "server/runner.ts", "server/leader-common/process-tree.ts"]);
  const normalized = (file: string) => relative(root, file).replaceAll("\\", "/");
  function isolates(file: string, seen = new Set<string>()): boolean {
    if (normalized(file) === "test/pack-b-isolation.ts") return true;
    if (seen.has(file) || !existsSync(file) || !normalized(file).startsWith("test/")) return false;
    seen.add(file);
    for (const { name, dynamic } of imports(readFileSync(file, "utf8"))) {
      if (dynamic || !name.startsWith(".")) continue;
      const dependency = resolve(dirname(file), name);
      if (isolates(dependency, seen)) return true;
      if (sensitive(dependency)) return false;
    }
    return false;
  }
  function sensitive(file: string, visiting = new Set<string>()): boolean {
    if (seeds.has(normalized(file))) return true;
    if (cache.has(file)) return cache.get(file)!;
    if (visiting.has(file) || !existsSync(file)) return false;
    visiting.add(file);
    if (!edges.has(file)) edges.set(file, imports(readFileSync(file, "utf8")));
    const entries = edges.get(file)!;
    const answer = entries.some(({ name }) => name.startsWith(".")
      && sensitive(resolve(dirname(file), name), visiting));
    // Do not cache a negative reached through a cycle: another path may reach a seed.
    if (answer) cache.set(file, true);
    return answer;
  }
  const problems: string[] = [];
  let checked = 0;
  for (const name of files) {
    const file = join(root, "test", name), source = readFileSync(file, "utf8"), entries = imports(source);
    const sensitiveEntries = entries.filter((entry) => entry.name.startsWith(".") && sensitive(resolve(dirname(file), entry.name)));
    if (!sensitiveEntries.length) continue;
    checked++;
    const isolation = entries.find((entry) => !entry.dynamic && entry.name.startsWith(".") && isolates(resolve(dirname(file), entry.name)));
    const code = tokens(stripTypeScriptTypes(source));
    const assignedBefore = (key: string, index: number) => code.some((token, at) => !token.literal && token.value === "process" && token.index < index
      && code.slice(at, at + 6).map((part) => part.value).join(" ") === `process . env . ${key} =`
      && code[at + 6]?.index < index && !["=", ">"].includes(code[at + 6]?.value)
      && (key !== "CC_TEST_FORCE_PACKAGED" || code[at + 6]?.literal && code[at + 6]?.value.length > 0));
    const wrapped = (index: number) => code.some((token, at) => {
      if (token.literal || token.value !== "importWithTempDataRoot" || code[at + 1]?.value !== "(") return false;
      let depth = 0;
      for (let i = at + 1; i < code.length; i++) {
        if (code[i].literal) continue;
        if (code[i].value === "(") depth++;
        if (code[i].value === ")" && --depth === 0) return token.index < index && index < code[i].index;
      }
      return false;
    });
    if (sensitiveEntries.some((entry) => !(isolation && isolation.index <= entry.index)
      && !(entry.dynamic && assignedBefore("CC_DATA_DIR", entry.index) && assignedBefore("CC_TEST_FORCE_PACKAGED", entry.index))
      && !(entry.dynamic && wrapped(entry.index)))) problems.push(`test/${name}`);
  }
  return { scanned: files.length, checked, problems };
}
