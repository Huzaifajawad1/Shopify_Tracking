// Pure cash book rules: day-wise running balances per account, with daily and monthly totals.
export const cashAccounts = ["CASH", "BANK", "WALLET"] as const;
export const cashCategories = ["SALES", "COURIER_REMITTANCE", "RIDER_HANDOVER", "SUPPLIER_PAYMENT", "EXPENSE", "OWNER_DRAW", "OTHER"] as const;
/** Categories a merchant can pick by hand. RIDER_HANDOVER is posted only by the rider handover flow. */
export const manualCashCategories = cashCategories.filter((value) => value !== "RIDER_HANDOVER");
export type CashAccountName = (typeof cashAccounts)[number];
export type CashCategoryName = (typeof cashCategories)[number] | "OPENING";

export interface CashLike {
  account: CashAccountName;
  direction: "IN" | "OUT";
  amountMinor: bigint;
  category: CashCategoryName;
  occurredOn: string;
}

export const signedCash = (entry: Pick<CashLike, "direction" | "amountMinor">) =>
  entry.direction === "IN" ? entry.amountMinor : -entry.amountMinor;

export interface CashDay {
  date: string;
  openingMinor: bigint;
  inMinor: bigint;
  outMinor: bigint;
  closingMinor: bigint;
}

/**
 * Day-wise running balance for one account. An OPENING entry sets the starting balance on its day: it is part of
 * that day's opening and closing figures but is not counted as money in or out. Days with no activity are omitted.
 * Entries must be given in posting order (the order only matters between days, which this sorts).
 */
export function dailyCashbook(entries: readonly CashLike[], account: CashAccountName): CashDay[] {
  const own = entries.filter((entry) => entry.account === account)
    .sort((left, right) => left.occurredOn.localeCompare(right.occurredOn));
  const days: CashDay[] = [];
  let balance = 0n;
  for (const entry of own) {
    let day = days[days.length - 1];
    if (!day || day.date !== entry.occurredOn) {
      day = { date: entry.occurredOn, openingMinor: balance, inMinor: 0n, outMinor: 0n, closingMinor: balance };
      days.push(day);
    }
    if (entry.category === "OPENING") {
      day.openingMinor += signedCash(entry);
    } else if (entry.direction === "IN") {
      day.inMinor += entry.amountMinor;
    } else {
      day.outMinor += entry.amountMinor;
    }
    balance += signedCash(entry);
    day.closingMinor = balance;
  }
  return days;
}

export interface CashMonth { month: string; inMinor: bigint; outMinor: bigint; byCategory: Partial<Record<CashCategoryName, bigint>> }

/** Monthly totals across all accounts. Money moved between accounts is not modelled, so every row is real in/out. */
export function monthlyCashTotals(entries: readonly CashLike[]): CashMonth[] {
  const months = new Map<string, CashMonth>();
  for (const entry of entries) {
    if (entry.category === "OPENING") continue;
    const month = entry.occurredOn.slice(0, 7);
    const row = months.get(month) ?? { month, inMinor: 0n, outMinor: 0n, byCategory: {} };
    months.set(month, row);
    if (entry.direction === "IN") row.inMinor += entry.amountMinor;
    else row.outMinor += entry.amountMinor;
    row.byCategory[entry.category] = (row.byCategory[entry.category] ?? 0n) + signedCash(entry);
  }
  return [...months.values()].sort((left, right) => left.month.localeCompare(right.month));
}

export function cashPosition(entries: readonly CashLike[]): Record<CashAccountName, bigint> {
  const position: Record<CashAccountName, bigint> = { CASH: 0n, BANK: 0n, WALLET: 0n };
  for (const entry of entries) position[entry.account] += signedCash(entry);
  return position;
}

export const openingKey = (account: CashAccountName) => `OPENING:${account}`;
