/**
 * The one rule for how much cash a courier or rider must collect for an order.
 * Delivery, payment collection and remittance stay separate states; this decides only the amount to collect at the door.
 * It never falls back to zero: when the payment method is not known, the answer is UNCONFIRMED and callers must stop.
 */
export type PaymentMethodValue = "COD" | "PREPAID" | "UNKNOWN" | string;

export type CollectionOrder = {
  /** Classified from the Shopify gateway names. */
  paymentMethod: PaymentMethodValue;
  /** Set by a merchant when the gateway could not be classified. Wins over paymentMethod. */
  paymentMethodOverride?: string | null;
  /** Shopify displayFinancialStatus, for example PAID or PARTIALLY_PAID. */
  paymentStatus: string;
  totalMinor: bigint;
  /** Amount still unpaid in minor units, synced from Shopify totalOutstandingSet. Null or omitted when unknown. */
  outstandingMinor?: bigint | null;
  /** A merchant's audited cash-to-collect for this order (BookingPreference). Never above the outstanding amount or total. */
  codOverrideMinor?: bigint | null;
};

export type Collection =
  | { kind: "COLLECT"; amountMinor: bigint }
  | { kind: "PAID" }
  | { kind: "UNCONFIRMED"; reason: string };

const paidStatuses = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED", "VOIDED"];

export function effectiveMethod(order: Pick<CollectionOrder, "paymentMethod" | "paymentMethodOverride">) {
  return order.paymentMethodOverride === "COD" || order.paymentMethodOverride === "PREPAID"
    ? order.paymentMethodOverride : order.paymentMethod;
}

export function isFullyPaid(paymentStatus: string) {
  return paidStatuses.includes(paymentStatus.toUpperCase());
}

/** The most a COD override may collect: the outstanding amount when synced, else the order total. */
export function codOverrideCeiling(order: Pick<CollectionOrder, "totalMinor" | "outstandingMinor">) {
  return order.outstandingMinor !== undefined && order.outstandingMinor !== null && order.outstandingMinor <= order.totalMinor
    ? order.outstandingMinor : order.totalMinor;
}

export function collectionFor(order: CollectionOrder): Collection {
  const status = order.paymentStatus.toUpperCase();
  // A fully paid order collects nothing whatever the gateway says. Admin "Mark as paid" uses the gateway "manual".
  if (isFullyPaid(status)) return { kind: "PAID" };
  const method = effectiveMethod(order);
  if (method === "COD") {
    if (order.codOverrideMinor !== undefined && order.codOverrideMinor !== null
      && !(status === "PARTIALLY_PAID" && (order.outstandingMinor === undefined || order.outstandingMinor === null))) {
      const ceiling = codOverrideCeiling(order);
      if (order.codOverrideMinor < 0n || order.codOverrideMinor > ceiling) {
        return { kind: "UNCONFIRMED", reason: "The COD override is above what the order still owes. Edit it before booking." };
      }
      return order.codOverrideMinor === 0n ? { kind: "PAID" } : { kind: "COLLECT", amountMinor: order.codOverrideMinor };
    }
    if (order.outstandingMinor !== undefined && order.outstandingMinor !== null) {
      if (order.outstandingMinor < 0n || order.outstandingMinor > order.totalMinor) {
        return { kind: "UNCONFIRMED", reason: "The outstanding amount is invalid." };
      }
      return order.outstandingMinor === 0n ? { kind: "PAID" } : { kind: "COLLECT", amountMinor: order.outstandingMinor };
    }
    // The remainder of an advance payment is not synced, so collecting the full total could overcharge the buyer.
    if (status === "PARTIALLY_PAID") {
      return { kind: "UNCONFIRMED", reason: "The order is partly paid and the outstanding amount is not known." };
    }
    if (order.totalMinor <= 0n) return { kind: "PAID" };
    return { kind: "COLLECT", amountMinor: order.totalMinor };
  }
  if (method === "PREPAID") return { kind: "UNCONFIRMED", reason: `The order is marked prepaid but Shopify shows it as ${status.toLowerCase().replace(/_/g, " ")}.` };
  return { kind: "UNCONFIRMED", reason: "The payment method is not known." };
}

export function unconfirmedMessage(orderName: string) {
  return `Payment method not confirmed for ${orderName}. Mark it as COD or prepaid on Orders first.`;
}

/** Throws-free helper for services: the COD amount, or null with the message to show. */
export function codToCollect(order: CollectionOrder & { name: string }): { codMinor: bigint } | { error: string } {
  const result = collectionFor(order);
  if (result.kind === "UNCONFIRMED") return { error: unconfirmedMessage(order.name) };
  return { codMinor: result.kind === "COLLECT" ? result.amountMinor : 0n };
}
