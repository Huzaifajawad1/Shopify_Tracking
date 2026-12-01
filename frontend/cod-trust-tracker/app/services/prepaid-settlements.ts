import { parseCsv } from "./csv";
import { FinanceInputError, parseMinor } from "./finance";
import { isShopifyOrderGid } from "./shopify-event";

const maxEntryMinor = 999_999_999_999_999n;

export const PREPAID_GATEWAY_HEADERS = [
  "payout_reference", "payout_date", "currency", "entry_reference", "shopify_order_id",
  "captured_minor", "refunded_minor", "fees_minor", "tax_minor", "adjustment_minor", "net_minor",
] as const;

interface GatewayEntry {
  orderId: string | null;
}

export interface GatewayPayout {
  reference: string;
  date: Date;
  currency: string;
  captured: bigint;
  refunded: bigint;
  fees: bigint;
  tax: bigint;
  adjustment: bigint;
  net: bigint;
  entries: GatewayEntry[];
}

function invalid(record: number, reason: string) {
  return new FinanceInputError("Gateway CSV record " + record + ": " + reason + ".");
}

function payoutReference(value: string, label: string, record: number) {
  const normalized = value.trim();
  if (!normalized || normalized.length > 120 || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw invalid(record, label + " must contain 1–120 visible characters");
  }
  return normalized;
}

function settlementDate(value: string, record: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") throw invalid(record, "use a payout date in YYYY-MM-DD format");
  const date = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw invalid(record, "the payout date must be a valid calendar date");
  }
  return date;
}

function amount(value: string, label: string, record: number, min = 0n) {
  try {
    return parseMinor(value, min, maxEntryMinor);
  } catch {
    throw invalid(record, label + " must be an integer amount in minor units within the supported range");
  }
}

export function parsePrepaidGatewayCsv(csv: string): GatewayPayout[] {
  const payouts = new Map<string, GatewayPayout>();
  const entryReferences = new Set<string>();
  parseCsv(csv, PREPAID_GATEWAY_HEADERS).forEach((fields, index) => {
    const record = index + 2;
    const [reference, dateField, currency, entryRef, orderRef, capturedField, refundedField, feesField, taxField, adjustmentField, netField] = fields;
    const payoutId = payoutReference(reference, "payout_reference", record);
    const entryId = payoutReference(entryRef, "entry_reference", record);
    if (entryReferences.has(entryId)) throw invalid(record, "entry_reference is repeated in this gateway CSV");
    entryReferences.add(entryId);
    const date = settlementDate(dateField, record);
    if (!/^[A-Z]{3}$/.test(currency)) throw invalid(record, "use a three-letter uppercase currency code");
    if (orderRef && !isShopifyOrderGid(orderRef)) {
      throw invalid(record, "shopify_order_id must be an exact Shopify Order GID or blank");
    }
    const captured = amount(capturedField, "captured_minor", record);
    const refunded = amount(refundedField, "refunded_minor", record);
    const fees = amount(feesField, "fees_minor", record);
    const tax = amount(taxField, "tax_minor", record);
    const adjustment = amount(adjustmentField, "adjustment_minor", record, -maxEntryMinor);
    const net = amount(netField, "net_minor", record, -maxEntryMinor);
    if (net !== captured - refunded - fees - tax + adjustment) {
      throw invalid(record, "net_minor must equal captured less refunds, fees, and tax plus the signed adjustment");
    }
    let payout = payouts.get(payoutId);
    if (payout && (payout.currency !== currency || payout.date.getTime() !== date.getTime())) {
      throw invalid(record, "the payout reference has conflicting dates or currencies");
    }
    if (!payout) {
      payout = {
        reference: payoutId, date, currency,
        captured: 0n, refunded: 0n, fees: 0n, tax: 0n, adjustment: 0n, net: 0n, entries: [],
      };
      payouts.set(payoutId, payout);
    }
    payout.captured += captured;
    payout.refunded += refunded;
    payout.fees += fees;
    payout.tax += tax;
    payout.adjustment += adjustment;
    payout.net += net;
    payout.entries.push({ orderId: orderRef || null });
  });
  return [...payouts.values()];
}
