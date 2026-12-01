export interface NameAssessment {
  ok: boolean;
  reasons: string[];
}

const placeholders = new Set([
  "test", "testing", "tester", "abc", "abcd", "asdf", "asdfgh", "qwerty", "xyz", "name", "customer", "na", "n a", "none",
  "unknown", "fake", "dummy", "demo", "sample", "nil", "no name", "xxx", "aaa", "user", "buyer", "temp",
]);

export function assessName(raw: string | null | undefined): NameAssessment {
  const name = (raw ?? "").trim().replace(/\s+/g, " ");
  const reasons: string[] = [];
  const letters = name.replace(/[^\p{L}]/gu, "");
  if (letters.length < 2) reasons.push("NAME_TOO_SHORT");
  if (/\d/.test(name)) reasons.push("NAME_HAS_DIGITS");
  const lower = name.toLowerCase().replace(/[^\p{L}\d ]/gu, "").trim();
  const words = lower.split(" ").filter(Boolean);
  if (
    placeholders.has(lower) ||
    (words.length > 0 && words.every((word) => placeholders.has(word))) ||
    (letters.length >= 3 && new Set(letters.toLowerCase()).size === 1)
  ) {
    reasons.push("NAME_PLACEHOLDER");
  }
  return { ok: reasons.length === 0, reasons };
}
