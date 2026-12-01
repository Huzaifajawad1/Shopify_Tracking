import { reasonLabels as addressReasonLabels } from "./address";
import type { DuplicateMatch } from "./duplicates";
import { defaultDuplicateWindowHours } from "./duplicates";
import type { BuyerHistory } from "./history";
import type { PhoneAssessment } from "./phone";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH";

export interface OrderRiskSettingsValues {
  duplicateWindowHours: number;
  highRiskReturnRatio: number;
  minOrdersForRatio: number;
  autoHoldHigh: boolean;
}

export const defaultRiskSettings: OrderRiskSettingsValues = {
  duplicateWindowHours: defaultDuplicateWindowHours,
  highRiskReturnRatio: 0.5,
  minOrdersForRatio: 2,
  autoHoldHigh: false,
};

export const riskReasonLabels: Record<string, string> = {
  ...addressReasonLabels,
  PHONE_MISSING: "No phone number",
  PHONE_INVALID: "Phone number is not a valid Pakistani number",
  PHONE_FAKE: "Phone number looks made up",
  PHONE_LANDLINE: "Landline number, so a COD confirmation call or WhatsApp may fail",
  NAME_TOO_SHORT: "Name is too short",
  NAME_HAS_DIGITS: "Name contains digits",
  NAME_PLACEHOLDER: "Name looks like placeholder text",
  ADDRESS_POOR: "Address quality is poor",
  ADDRESS_FAIR: "Address quality is only fair",
  DUPLICATE_ORDER: "Same buyer or address ordered the same items recently",
  BLOCKLISTED: "Phone number is on the store blocklist",
  REPEAT_REFUSER: "Buyer has a high return or refusal rate at this store",
  PRIOR_RETURN: "Buyer has a returned order and no delivered order at this store",
  TRUSTED_BUYER: "Buyer has several delivered orders at this store",
  FIRST_TIME_BUYER: "First order from this buyer",
};

export interface RiskInput {
  phone: PhoneAssessment;
  nameReasons: string[];
  address: { score: number; quality: "GOOD" | "FAIR" | "POOR"; reasons: string[] };
  duplicates: DuplicateMatch[];
  /** Outcomes of this buyer's earlier orders at this store, excluding the order being assessed. */
  history: BuyerHistory | null;
  blocked: boolean;
  /** Shopify customer.numberOfOrders when available. */
  customerOrders?: number | null;
}

export interface RiskResult {
  score: number;
  level: RiskLevel;
  reasons: string[];
  /** The lead can apply this to order readiness (HOLD) when the merchant enabled auto-hold. */
  holdRecommended: boolean;
}

export const riskThresholds = { medium: 30, high: 60 } as const;

export function riskLevel(score: number): RiskLevel {
  return score >= riskThresholds.high ? "HIGH" : score >= riskThresholds.medium ? "MEDIUM" : "LOW";
}

export function evaluateRisk(input: RiskInput, settings: OrderRiskSettingsValues = defaultRiskSettings): RiskResult {
  const reasons: string[] = [];
  let score = 0;
  const add = (code: string, points: number) => {
    reasons.push(code);
    score += points;
  };

  if (input.blocked) add("BLOCKLISTED", 100);

  switch (input.phone.kind) {
    case "missing": add("PHONE_MISSING", 40); break;
    case "invalid": add("PHONE_INVALID", 40); break;
    case "fake": add("PHONE_FAKE", 50); break;
    case "landline": add("PHONE_LANDLINE", 15); break;
    default: break;
  }

  for (const reason of input.nameReasons) add(reason, 10);

  for (const reason of input.address.reasons) reasons.push(reason);
  if (input.address.quality === "POOR") add("ADDRESS_POOR", 35);
  else if (input.address.quality === "FAIR") add("ADDRESS_FAIR", 15);

  if (input.duplicates.length) add("DUPLICATE_ORDER", 35);

  const history = input.history;
  if (history && history.orders > 0) {
    const resolved = history.delivered + history.returned;
    if (
      resolved >= settings.minOrdersForRatio &&
      history.returned > 0 &&
      history.returned / resolved >= settings.highRiskReturnRatio
    ) {
      add("REPEAT_REFUSER", 45);
    } else if (history.returned > 0 && history.delivered === 0) {
      add("PRIOR_RETURN", 15);
    } else if (history.delivered >= 3 && history.returned === 0 && !input.blocked) {
      add("TRUSTED_BUYER", -15);
    }
  } else if (input.customerOrders !== undefined && input.customerOrders !== null && input.customerOrders <= 1) {
    add("FIRST_TIME_BUYER", 5);
  }

  score = Math.max(0, Math.min(100, score));
  const level = riskLevel(score);
  return { score, level, reasons, holdRecommended: settings.autoHoldHigh && level === "HIGH" };
}

export function validateRiskSettings(values: {
  duplicateWindowHours: unknown;
  highRiskReturnRatio: unknown;
  minOrdersForRatio: unknown;
  autoHoldHigh: unknown;
}): OrderRiskSettingsValues {
  const hours = Number(values.duplicateWindowHours);
  const ratio = Number(values.highRiskReturnRatio);
  const min = Number(values.minOrdersForRatio);
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) throw new Error("Duplicate window must be 1 to 720 hours.");
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) throw new Error("Return ratio must be above 0 and at most 1.");
  if (!Number.isInteger(min) || min < 1 || min > 100) throw new Error("Minimum orders must be 1 to 100.");
  return {
    duplicateWindowHours: hours,
    highRiskReturnRatio: ratio,
    minOrdersForRatio: min,
    autoHoldHigh: values.autoHoldHigh === true || values.autoHoldHigh === "on" || values.autoHoldHigh === "true",
  };
}

export function describeReason(code: string): string {
  return riskReasonLabels[code] ?? code;
}
