export interface StockItem { itemId: string; sku: string | null; label: string; quantity: number }
export interface UnitCost { unitCostMinor: bigint; source: "PURCHASE" | "SKU_COST" }

/** Stock value is on-hand quantity × the latest known unit cost. Items with no known cost are listed apart and never valued at zero. */
export function valuateStock(items: readonly StockItem[], costFor: (item: StockItem) => UnitCost | null) {
  const valued: (StockItem & UnitCost & { valueMinor: bigint })[] = [];
  const unknownCost: StockItem[] = [];
  for (const item of items) {
    if (item.quantity <= 0) continue;
    const cost = costFor(item);
    if (!cost) unknownCost.push(item);
    else valued.push({ ...item, ...cost, valueMinor: BigInt(item.quantity) * cost.unitCostMinor });
  }
  return {
    valued: valued.sort((a, b) => (b.valueMinor > a.valueMinor ? 1 : b.valueMinor < a.valueMinor ? -1 : a.label.localeCompare(b.label))),
    unknownCost: unknownCost.sort((a, b) => a.label.localeCompare(b.label)),
    totalMinor: valued.reduce((sum, row) => sum + row.valueMinor, 0n),
    unitsValued: valued.reduce((sum, row) => sum + row.quantity, 0),
    unitsUnknown: unknownCost.reduce((sum, row) => sum + row.quantity, 0),
  };
}

/**
 * Stock on hand with no sale in the last `days` days. Sales are matched by SKU, so an item without a SKU cannot be checked
 * and is returned separately instead of being called dead.
 */
export function findDeadStock(items: readonly StockItem[], lastSoldAt: ReadonlyMap<string, Date>, now: Date, days: number) {
  const cutoff = now.getTime() - days * 86_400_000;
  const dead: (StockItem & { lastSoldAt: Date | null; daysSinceSale: number | null })[] = [];
  const unmatched: StockItem[] = [];
  for (const item of items) {
    if (item.quantity <= 0) continue;
    if (!item.sku) { unmatched.push(item); continue; }
    const last = lastSoldAt.get(item.sku) ?? null;
    if (last && last.getTime() > cutoff) continue;
    dead.push({ ...item, lastSoldAt: last, daysSinceSale: last ? Math.floor((now.getTime() - last.getTime()) / 86_400_000) : null });
  }
  dead.sort((a, b) => b.quantity - a.quantity || a.label.localeCompare(b.label));
  return { dead, unmatched, units: dead.reduce((sum, row) => sum + row.quantity, 0) };
}

export function parseDeadStockDays(value: string | null) {
  const days = Number(value ?? "90");
  return Number.isInteger(days) && days >= 7 && days <= 730 ? days : 90;
}

export const businessReportKinds = ["receivables", "payables", "cash", "expenses", "stock", "dead-stock"] as const;
export type BusinessReportKind = (typeof businessReportKinds)[number];
