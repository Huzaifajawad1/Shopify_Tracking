// Pure invoice rules. No database access, so every rule is unit-tested.
//
// Rounding rule (documented): all money is integer minor units (paisa). Per line:
//   gross = quantity * unitPriceMinor
//   net   = gross - lineDiscountMinor            (discount may not exceed gross)
//   tax   = round half up of net * taxRateBp / 10000, in minor units (exact BigInt arithmetic, no floats)
// Invoice subtotal = sum of line net, tax = sum of line tax (each line is rounded on its own), total = subtotal + tax.
import { LedgerInputError, MAX_AMOUNT_MINOR } from "../ledger/ledger";

export class InvoiceError extends LedgerInputError {}

export const MAX_LINES = 100;
export const MAX_QUANTITY = 1_000_000;
export const MAX_TAX_BP = 10_000; // 100%

export interface LineInput { description: string; quantity: number; unitPriceMinor: bigint; discountMinor: bigint; taxRateBp: number }
export interface LineAmounts { netMinor: bigint; taxMinor: bigint }

/** Round half up for non-negative numerators. */
export const divRoundHalfUp = (numerator: bigint, denominator: bigint) => (numerator * 2n + denominator) / (denominator * 2n);

export function computeLine(line: LineInput): LineAmounts {
  if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_QUANTITY) {
    throw new InvoiceError(`Quantity must be a whole number from 1 to ${MAX_QUANTITY}.`);
  }
  if (line.unitPriceMinor < 0n || line.discountMinor < 0n) throw new InvoiceError("Prices and discounts cannot be negative.");
  if (!Number.isInteger(line.taxRateBp) || line.taxRateBp < 0 || line.taxRateBp > MAX_TAX_BP) {
    throw new InvoiceError("Tax rate must be between 0% and 100%.");
  }
  const gross = BigInt(line.quantity) * line.unitPriceMinor;
  if (line.discountMinor > gross) throw new InvoiceError("A line discount cannot be more than the line amount.");
  const netMinor = gross - line.discountMinor;
  const taxMinor = divRoundHalfUp(netMinor * BigInt(line.taxRateBp), 10_000n);
  if (netMinor + taxMinor > MAX_AMOUNT_MINOR) throw new InvoiceError("A line amount is too large.");
  return { netMinor, taxMinor };
}

export function computeTotals(lines: readonly LineInput[]) {
  if (lines.length === 0) throw new InvoiceError("Add at least one line.");
  if (lines.length > MAX_LINES) throw new InvoiceError(`An invoice can have at most ${MAX_LINES} lines.`);
  const amounts = lines.map(computeLine);
  const subtotalMinor = amounts.reduce((sum, line) => sum + line.netMinor, 0n);
  const taxMinor = amounts.reduce((sum, line) => sum + line.taxMinor, 0n);
  const totalMinor = subtotalMinor + taxMinor;
  if (totalMinor > MAX_AMOUNT_MINOR) throw new InvoiceError("The invoice total is too large.");
  return { lines: amounts, subtotalMinor, taxMinor, totalMinor };
}

export const formatInvoiceNumber = (year: number, sequence: number) => `INV-${year}-${String(sequence).padStart(4, "0")}`;

/** Basis points as a percentage string, for example 1800 -> "18%", 1250 -> "12.5%". */
export function formatTaxRate(bp: number) {
  const whole = Math.floor(bp / 100);
  const fraction = bp % 100;
  return fraction === 0 ? `${whole}%` : `${whole}.${String(fraction).padStart(2, "0").replace(/0$/, "")}%`;
}

/** Parses "18", "12.5" or "0" (percent) into basis points. Empty means no tax. */
export function parseTaxPercent(value: unknown): number {
  const text = typeof value === "string" ? value.trim().replace(/%$/, "").trim() : "";
  if (text === "") return 0;
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(text)) throw new InvoiceError("Tax rate must be a percentage such as 18 or 12.5.");
  const [whole, fraction = ""] = text.split(".");
  const bp = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (bp > MAX_TAX_BP) throw new InvoiceError("Tax rate must be between 0% and 100%.");
  return bp;
}

/** Parses a non-negative rupee amount (zero allowed) into minor units. */
export function parseMoneyOrZero(value: unknown, label: string): bigint {
  const text = typeof value === "string" ? value.trim().replace(/^(?:rs\.?|pkr)\s*/i, "") : "";
  if (text === "") return 0n;
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(text)) throw new InvoiceError(`${label} must be a rupee amount with at most two decimals.`);
  const [whole, fraction = ""] = text.replace(/,/g, "").split(".");
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (minor > MAX_AMOUNT_MINOR) throw new InvoiceError(`${label} is too large.`);
  return minor;
}
