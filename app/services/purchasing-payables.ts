import { LedgerInputError, bucketFor, daysBetween, karachiDayAfter, parseRupees } from "./ledger/ledger";
import type { AgeingBucket } from "./ledger/ledger";

/** Optional unit cost per order line, parallel to the `lineId` fields. Blank means the cost is not known yet. */
export function purchaseUnitCosts(form: FormData, count: number): (bigint | null)[] {
  const raw = form.getAll("unitCost");
  if (raw.length !== count) throw new LedgerInputError("Enter a unit cost (or leave it blank) for every line.");
  return raw.map((value) => (String(value).trim() ? parseRupees(String(value), "Unit cost") : null));
}

export function paymentTermsDays(value: FormDataEntryValue | null): number | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (!/^\d{1,3}$/.test(text) || Number(text) > 365) throw new LedgerInputError("Payment terms must be 0 to 365 days.");
  return Number(text);
}

/** Received quantity × unit cost, summed over lines whose cost is known. Lines without a cost add nothing. */
export function receiptPayableMinor(lines: readonly { quantity: number; unitCostMinor: bigint | null }[]): bigint {
  return lines.reduce((sum, line) => sum + (line.unitCostMinor === null ? 0n : BigInt(line.quantity) * line.unitCostMinor), 0n);
}

export function payableDueOn(receivedOn: string, termsDays: number | null): string | null {
  return termsDays === null ? null : karachiDayAfter(receivedOn, termsDays);
}

export interface PayableLike { id: string; amountMinor: bigint; receivedOn: string; dueOn: string | null }
export interface OpenPayable extends PayableLike { openMinor: bigint; bucket: AgeingBucket; daysOverdue: number }

/** Allocates payments to the oldest bills first and ages what is left against the due date (or the bill date). */
export function openPayables(payables: readonly PayableLike[], paidMinor: bigint, today: string) {
  let remaining = paidMinor;
  const open: OpenPayable[] = [];
  const sorted = [...payables].sort((a, b) => a.receivedOn.localeCompare(b.receivedOn) || a.id.localeCompare(b.id));
  for (const bill of sorted) {
    const applied = remaining < bill.amountMinor ? remaining : bill.amountMinor;
    remaining -= applied;
    const openMinor = bill.amountMinor - applied;
    if (openMinor === 0n) continue;
    const daysOverdue = daysBetween(bill.dueOn ?? bill.receivedOn, today);
    open.push({ ...bill, openMinor, daysOverdue, bucket: bucketFor(daysOverdue) });
  }
  const outstandingMinor = open.reduce((sum, bill) => sum + bill.openMinor, 0n);
  return { open, outstandingMinor, advanceMinor: remaining };
}
