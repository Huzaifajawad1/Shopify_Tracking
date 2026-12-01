import { parseCsv } from "./csv";
import { FinanceInputError, parseMinor } from "./finance";

export const SKU_COST_HEADERS = ["sku", "currency", "effective_date", "unit_cost_minor"] as const;
const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;

export function pakistanOrderDay(date: Date) {
  return new Date(date.getTime() + PKT_OFFSET_MS).toISOString().slice(0, 10);
}

function costDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") {
    throw new FinanceInputError("Use a date in YYYY-MM-DD format.");
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new FinanceInputError("Use a valid date.");
  }
  return date;
}

export function pakistanOrderDateRange(from: string, to: string) {
  const start = costDay(from).getTime();
  const end = costDay(to).getTime();
  if (start > end || end - start > 91 * 86_400_000) throw new FinanceInputError("Choose an order period of 92 days or fewer.");
  return { gte: new Date(start - PKT_OFFSET_MS), lt: new Date(end - PKT_OFFSET_MS + 86_400_000) };
}

export function parseCostCurrency(currency: string) {
  if (!/^[A-Z]{3}$/.test(currency)) throw new FinanceInputError("Use a three-letter uppercase currency code.");
  return currency;
}

export function parseSkuUnitCost(sku: string, currency: string, effective: string, unitCost: string) {
  const code = sku.trim();
  if (!code || code.length > 120 || /[\p{Cc}\p{Cf}]/u.test(sku)) {
    throw new FinanceInputError("SKU must contain 1–120 visible characters.");
  }
  const effectiveDate = costDay(effective);
  return { sku: code, currency: parseCostCurrency(currency), effectiveDate, unitCostMinor: parseMinor(unitCost, 0n) };
}

export type SkuCostInput = ReturnType<typeof parseSkuUnitCost>;

export function skuCostKey(input: Pick<SkuCostInput, "sku" | "currency" | "effectiveDate">) {
  return JSON.stringify([input.sku, input.currency, input.effectiveDate.toISOString().slice(0, 10)]);
}

export function parseSkuCostsCsv(content: string) {
  const keys = new Set<string>();
  return parseCsv(content, SKU_COST_HEADERS).map(([sku, currency, effective, unitCost], index) => {
    const sourceRecord = index + 2;
    try {
      const input = parseSkuUnitCost(sku, currency, effective, unitCost);
      const key = skuCostKey(input);
      if (keys.has(key)) throw new FinanceInputError("A SKU, currency, and effective date can appear once per file.");
      keys.add(key);
      return { ...input, sourceRecord };
    } catch (error) {
      if (error instanceof FinanceInputError) throw new FinanceInputError(`CSV record ${sourceRecord}: ${error.message}`);
      throw error;
    }
  });
}

export function summarizeOrderContribution(order: {
  cancelled: boolean;
  paymentStatus: string;
  hasReturn: boolean;
  lines: readonly { sku: string | null; quantity: number; currentQuantity: number; unitPriceMinor: bigint; skuCostMinor: bigint | null }[];
}) {
  const restrictions: string[] = [];
  if (order.cancelled) restrictions.push("Cancelled order");
  if (["REFUNDED", "PARTIALLY_REFUNDED", "VOIDED", "EXPIRED"].includes(order.paymentStatus)) {
    restrictions.push("Refunded, voided or expired payment");
  }
  if (order.hasReturn) restrictions.push("Recorded return or return-to-origin");
  if (order.lines.some((line) => line.quantity !== line.currentQuantity)) restrictions.push("Changed item quantities");

  let grossItemsMinor = 0n;
  let knownSkuCostMinor = 0n;
  let activeLines = 0;
  let costedLines = 0;
  const missingSkus = new Set<string>();
  for (const line of order.lines) {
    if (line.currentQuantity <= 0) continue;
    activeLines += 1;
    const quantity = BigInt(line.currentQuantity);
    grossItemsMinor += line.unitPriceMinor * quantity;
    if (line.skuCostMinor === null) {
      missingSkus.add(line.sku?.trim() || "Line without a SKU");
    } else {
      costedLines += 1;
      knownSkuCostMinor += line.skuCostMinor * quantity;
    }
  }
  if (activeLines === 0) restrictions.push("No current item lines");
  if (missingSkus.size) restrictions.push("Incomplete SKU cost coverage");
  return {
    grossItemsMinor: activeLines ? grossItemsMinor : null,
    knownSkuCostMinor: costedLines ? knownSkuCostMinor : null,
    estimatedContributionMinor: restrictions.length ? null : grossItemsMinor - knownSkuCostMinor,
    activeLines,
    costedLines,
    missingSkus: [...missingSkus],
    restrictions,
  };
}
