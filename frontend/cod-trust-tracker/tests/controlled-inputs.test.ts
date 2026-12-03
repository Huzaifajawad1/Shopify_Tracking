import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// Polaris TextField is controlled-only: without value + onChange it discards keystrokes.

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? tsxFiles(path) : path.endsWith(".tsx") ? [path] : [];
  });
}

/** Returns the attribute text of each `<tag ...>` element, tracking braces, strings and template literals. */
function elementAttributes(source: string, tag: string): { attrs: string; line: number }[] {
  const found: { attrs: string; line: number }[] = [];
  const opener = new RegExp(`<${tag}(?=[\\s/>])`, "g");
  for (let match = opener.exec(source); match; match = opener.exec(source)) {
    let depth = 0;
    let quote = "";
    let i = match.index + match[0].length;
    const start = i;
    for (; i < source.length; i++) {
      const ch = source[i];
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (ch === ">" && depth === 0) break;
    }
    found.push({ attrs: source.slice(start, i), line: source.slice(0, match.index).split("\n").length });
  }
  return found;
}

/** Names of attributes written at the top level of the element (not inside {...} expressions). */
function topLevelAttributeNames(attrs: string): Set<string> {
  const names = new Set<string>();
  let depth = 0;
  let quote = "";
  let buffer = "";
  const flush = () => { const m = /^([A-Za-z][\w-]*)/.exec(buffer.trim()); if (m) names.add(m[1]); buffer = ""; };
  for (let i = 0; i < attrs.length; i++) {
    const ch = attrs[i];
    if (quote) { if (ch === "\\") i++; else if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; if (depth === 0) buffer += "x"; continue; }
    if (ch === "{") { depth++; continue; }
    if (ch === "}") { depth--; continue; }
    if (depth > 0) continue;
    if (/\s/.test(ch)) { flush(); continue; }
    buffer += ch;
  }
  flush();
  return names;
}

test("every Polaris TextField is controlled with value and onChange", () => {
  const offenders: string[] = [];
  for (const file of tsxFiles("app")) {
    const source = readFileSync(file, "utf8");
    if (!source.includes("@shopify/polaris")) continue;
    for (const { attrs, line } of elementAttributes(source, "TextField")) {
      const names = topLevelAttributeNames(attrs);
      if (!names.has("value") || !names.has("onChange")) offenders.push(`${file}:${line}`);
    }
  }
  assert.deepEqual(offenders, [], "TextField needs value and onChange or it drops keystrokes");
});

test("the scanner reads multi-line elements and ignores nested expressions", () => {
  const sample = `<TextField\n label={a > b ? "x" : \`y\${1}\`}\n value={v}\n onChange={set} />\n<TextField name="n" />`;
  const hits = elementAttributes(sample, "TextField").map(({ attrs }) => [...topLevelAttributeNames(attrs)].sort());
  assert.deepEqual(hits, [["label", "onChange", "value"], ["name"]]);
});
