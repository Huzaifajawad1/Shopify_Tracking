import { canonicalCity } from "../../order-risk/cities";
import { normalizeCity } from "./city-match";

export class RuleInputError extends Error {}

export const riskLevels = ["LOW", "MEDIUM", "HIGH"] as const;
export type RuleRiskLevel = (typeof riskLevels)[number];
export type RulePayment = "COD" | "PREPAID" | "ANY";

export type RuleConditions = {
  paymentMethod: RulePayment;
  citiesInclude: string[];
  citiesExclude: string[];
  minTotalMinor: bigint | null;
  maxTotalMinor: bigint | null;
  maxRiskLevel: RuleRiskLevel | null;
  requireCodConfirmed: boolean;
};

export type StoredConditions = {
  paymentMethod: RulePayment; citiesInclude: string[]; citiesExclude: string[];
  minTotalMinor: string | null; maxTotalMinor: string | null; maxRiskLevel: RuleRiskLevel | null; requireCodConfirmed: boolean;
};

const knownKeys = new Set([
  "paymentMethod", "citiesInclude", "citiesExclude", "minTotalMinor", "maxTotalMinor", "maxRiskLevel", "requireCodConfirmed",
]);
const maxCities = 50;

function cityList(value: unknown, field: string) {
  if (value === undefined || value === null) return [];
  const items = typeof value === "string" ? value.split(/[,\n]/) : value;
  if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) {
    throw new RuleInputError(`${field} must be a list of city names.`);
  }
  const cleaned = [...new Set((items as string[]).map((item) => item.trim()).filter(Boolean))];
  if (cleaned.length > maxCities || cleaned.some((item) => item.length > 60)) {
    throw new RuleInputError(`${field} accepts up to ${maxCities} city names of at most 60 characters.`);
  }
  return cleaned;
}

function minor(value: unknown, field: string): bigint | null {
  if (value === undefined || value === null || value === "") return null;
  const text = typeof value === "number" ? (Number.isSafeInteger(value) ? String(value) : "") : typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,15}$/.test(text)) throw new RuleInputError(`${field} must be a whole number of paisa.`);
  return BigInt(text);
}

/** Validate untrusted JSON (a form or the database) into rule conditions. Unknown keys are rejected. */
export function parseRuleConditions(input: unknown): RuleConditions {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new RuleInputError("Rule conditions must be an object.");
  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!knownKeys.has(key)) throw new RuleInputError(`Unknown condition "${key.slice(0, 40)}".`);
  }
  const payment = record.paymentMethod ?? "ANY";
  if (payment !== "COD" && payment !== "PREPAID" && payment !== "ANY") throw new RuleInputError("Payment method must be COD, PREPAID or ANY.");
  const risk = record.maxRiskLevel ?? null;
  const maxRiskLevel = risk === "" ? null : risk;
  if (maxRiskLevel !== null && !riskLevels.includes(maxRiskLevel as RuleRiskLevel)) throw new RuleInputError("Maximum risk must be LOW, MEDIUM or HIGH.");
  const required = record.requireCodConfirmed ?? false;
  if (typeof required !== "boolean") throw new RuleInputError("Require COD confirmation must be true or false.");
  const minTotalMinor = minor(record.minTotalMinor, "Minimum total");
  const maxTotalMinor = minor(record.maxTotalMinor, "Maximum total");
  if (minTotalMinor !== null && maxTotalMinor !== null && minTotalMinor > maxTotalMinor) {
    throw new RuleInputError("The minimum total cannot exceed the maximum total.");
  }
  const citiesInclude = cityList(record.citiesInclude, "Include cities");
  const citiesExclude = cityList(record.citiesExclude, "Exclude cities");
  return {
    paymentMethod: payment, citiesInclude, citiesExclude, minTotalMinor, maxTotalMinor,
    maxRiskLevel: maxRiskLevel as RuleRiskLevel | null, requireCodConfirmed: required,
  };
}

export function serializeConditions(conditions: RuleConditions): StoredConditions {
  return {
    ...conditions,
    minTotalMinor: conditions.minTotalMinor?.toString() ?? null,
    maxTotalMinor: conditions.maxTotalMinor?.toString() ?? null,
  };
}

export type RuleOrder = {
  paymentMethod: string;
  city: string | null;
  totalMinor: bigint;
  /** Null when the order has no risk assessment. */
  riskLevel: RuleRiskLevel | null;
  /** True when the latest COD confirmation is CONFIRMED for the current order revision. */
  codConfirmed: boolean;
};

export type BookingRuleDef = {
  id: string; priority: number; enabled: boolean; name: string; conditions: RuleConditions; accountId: string; autoBook: boolean;
};

const cityKey = (value: string | null | undefined) => normalizeCity(canonicalCity(value) ?? value);

export function conditionsMatch(conditions: RuleConditions, order: RuleOrder): boolean {
  if (conditions.paymentMethod !== "ANY" && order.paymentMethod !== conditions.paymentMethod) return false;
  const city = cityKey(order.city);
  if (conditions.citiesInclude.length && !conditions.citiesInclude.some((entry) => cityKey(entry) === city)) return false;
  if (city && conditions.citiesExclude.some((entry) => cityKey(entry) === city)) return false;
  if (conditions.minTotalMinor !== null && order.totalMinor < conditions.minTotalMinor) return false;
  if (conditions.maxTotalMinor !== null && order.totalMinor > conditions.maxTotalMinor) return false;
  if (conditions.maxRiskLevel !== null) {
    if (!order.riskLevel) return false; // No assessment is never treated as safe.
    if (riskLevels.indexOf(order.riskLevel) > riskLevels.indexOf(conditions.maxRiskLevel)) return false;
  }
  if (conditions.requireCodConfirmed && order.paymentMethod === "COD" && !order.codConfirmed) return false;
  return true;
}

/** First enabled rule by priority (then id) whose conditions all hold, or null. */
export function evaluateRules(rules: readonly BookingRuleDef[], order: RuleOrder): BookingRuleDef | null {
  const ordered = rules.filter((rule) => rule.enabled)
    .sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return ordered.find((rule) => conditionsMatch(rule.conditions, order)) ?? null;
}
