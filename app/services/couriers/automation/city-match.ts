import { canonicalCity } from "../../order-risk/cities";

/** Lowercase, strip diacritics and punctuation, collapse spaces. "D.G. Khan" becomes "d g khan". */
export function normalizeCity(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export type MatchableCity = { code: string; name: string; normalized: string };
export type CityMatchKind = "exact" | "alias" | "variant" | "prefix";

export type CityMatch =
  | { status: "matched"; kind: CityMatchKind; city: MatchableCity }
  | { status: "unmatched"; reason: "empty" | "none" | "ambiguous"; candidates: MatchableCity[] };

/** Spelling variants seen on Shopify addresses. Keys and values are normalized. */
const variants = new Map<string, string>([
  ["pindi", "rawalpindi"], ["rwp", "rawalpindi"], ["rawal pindi", "rawalpindi"],
  ["isb", "islamabad"], ["islambad", "islamabad"], ["isloo", "islamabad"],
  ["lyallpur", "faisalabad"], ["fsd", "faisalabad"],
  ["khi", "karachi"], ["lhr", "lahore"],
  ["d g khan", "dera ghazi khan"], ["dg khan", "dera ghazi khan"], ["dgk", "dera ghazi khan"],
  ["d i khan", "dera ismail khan"], ["di khan", "dera ismail khan"],
]);

/** Directional or administrative words some address forms append to a city. */
const qualifiers = new Set(["east", "west", "north", "south", "central", "city", "district", "cantt", "cantonment", "division"]);

function stripQualifiers(key: string) {
  const words = key.split(" ");
  while (words.length > 1 && qualifiers.has(words[words.length - 1])) words.pop();
  return words.join(" ");
}

export function toMatchable(city: { code?: string | null; name: string }): MatchableCity | null {
  const name = city.name.trim();
  const normalized = normalizeCity(name);
  if (!normalized) return null;
  return { code: (city.code ?? "").trim() || name, name, normalized };
}

function distinct(cities: MatchableCity[]) {
  return [...new Map(cities.map((city) => [city.code, city])).values()];
}

/**
 * Match a Shopify city to a courier's city list. Order: exact, merchant alias, spelling variant,
 * unique prefix, then the base city with a directional word removed ("Karachi East" to "Karachi").
 * More than one candidate at any step is ambiguous and never guessed.
 */
export function matchCity(
  input: string | null | undefined, cities: readonly MatchableCity[], aliases: ReadonlyMap<string, string> = new Map(),
): CityMatch {
  const key = normalizeCity(input);
  if (!key) return { status: "unmatched", reason: "empty", candidates: [] };
  const exactIn = (value: string) => distinct(cities.filter((city) => city.normalized === value));
  let ambiguous: MatchableCity[] = [];
  const attempt = (found: MatchableCity[], kind: CityMatchKind): CityMatch | undefined => {
    if (found.length === 1) return { status: "matched", kind, city: found[0] };
    if (found.length > 1) ambiguous = found;
    return undefined;
  };

  const exact = attempt(exactIn(key), "exact");
  if (exact) return exact;
  if (ambiguous.length) return { status: "unmatched", reason: "ambiguous", candidates: ambiguous };

  const aliasCode = aliases.get(key);
  if (aliasCode) {
    const hit = distinct(cities.filter((city) => city.code === aliasCode));
    if (hit.length === 1) return { status: "matched", kind: "alias", city: hit[0] };
  }

  const synonyms = [variants.get(key), normalizeCity(canonicalCity(input))]
    .filter((value): value is string => Boolean(value) && value !== key);
  for (const synonym of synonyms) {
    const found = attempt(exactIn(synonym), "variant");
    if (found) return found;
  }
  if (ambiguous.length) return { status: "unmatched", reason: "ambiguous", candidates: ambiguous };

  if (key.length >= 3) {
    const prefixed = distinct(cities.filter((city) => city.normalized.startsWith(`${key} `) || (key.length >= 4 && city.normalized.startsWith(key))));
    const found = attempt(prefixed, "prefix");
    if (found) return found;
    if (ambiguous.length) return { status: "unmatched", reason: "ambiguous", candidates: ambiguous };
  }

  // Only when nothing closer exists in the courier's list.
  const base = stripQualifiers(key);
  if (base !== key) {
    const found = attempt(exactIn(base), "variant");
    if (found) return found;
    if (ambiguous.length) return { status: "unmatched", reason: "ambiguous", candidates: ambiguous };
  }
  return { status: "unmatched", reason: "none", candidates: [] };
}
