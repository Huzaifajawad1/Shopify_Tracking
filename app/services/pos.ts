// Pure Shopify POS rules: sales channel, location filters and the cash-sale posting plan.
// Admin GraphQL 2026-01, Order object: sourceName ("web", "mobile_app", "pos"), app { name } ("Online Store", "Point of Sale"),
// retailLocation (the physical location where a retail order is created or completed; null for draft POS orders
// completed with the Admin "mark as paid" flow) and the orders query filter source_name:shopify_draft_order.
// https://shopify.dev/docs/api/admin-graphql/2026-01/objects/Order

export const orderChannels = ["ONLINE_STORE", "POS", "DRAFT", "OTHER"] as const;
export type OrderChannel = (typeof orderChannels)[number];

export const channelLabels: Record<OrderChannel, string> = {
  ONLINE_STORE: "Online store", POS: "Point of sale", DRAFT: "Draft order", OTHER: "Other channel",
};

/** Filter values on the Orders page. COURIER is the default and hides in-store POS pickups. */
export const orderChannelFilters = ["COURIER", "ALL", ...orderChannels] as const;
export type OrderChannelFilter = (typeof orderChannelFilters)[number];
export const unknownLocation = "none";

export function classifyChannel(sourceName: string | null | undefined, appName: string | null | undefined): OrderChannel {
  const source = (sourceName ?? "").trim().toLowerCase();
  const app = (appName ?? "").trim().toLowerCase();
  if (source === "pos" || app === "point of sale") return "POS";
  if (source === "shopify_draft_order") return "DRAFT";
  if (source === "web" || source === "shopify" || app === "online store") return "ONLINE_STORE";
  return "OTHER";
}

export function readChannelFilter(value: string | null): OrderChannelFilter | null {
  if (value === null || value === "") return "COURIER";
  return (orderChannelFilters as readonly string[]).includes(value) ? (value as OrderChannelFilter) : null;
}

/** Prisma `where` fragment for the channel filter. COURIER keeps every channel except POS (null channel stays visible). */
export function channelWhere(filter: OrderChannelFilter) {
  if (filter === "ALL") return {};
  if (filter === "COURIER") return { OR: [{ channel: null }, { channel: { not: "POS" } }] };
  return { channel: filter };
}

/** Prisma `where` fragment for a location filter. The value "none" selects orders with no known location. */
export function locationWhere(location: string | null | undefined) {
  if (!location) return {};
  return location === unknownLocation ? { locationId: null } : { locationId: location };
}

export function validLocationId(value: string) {
  return /^gid:\/\/shopify\/Location\/\d+$/.test(value);
}

const fullyPaid = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"];

/** Shopify reports POS cash tenders with the gateway "cash". Only an order paid solely in cash counts. */
export function isPosCashOrder(order: { channel: string | null; gatewayNames: readonly string[]; paymentStatus: string; currency: string }) {
  const names = order.gatewayNames.map((name) => name.trim().toLowerCase());
  return order.channel === "POS" && order.currency === "PKR" && names.length === 1 && names[0] === "cash"
    && fullyPaid.includes(order.paymentStatus.toUpperCase());
}

/** The cash received was the order total before refunds; Shopify's current total already nets refunds out. */
export function grossCashMinor(totalMinor: bigint, refundedMinor: bigint | null) {
  return totalMinor + (refundedMinor ?? 0n);
}

/** Cash still to hand back: refunds so far (capped at what was received) minus what the cash book already shows returned. */
export function refundDeltaMinor(grossMinor: bigint, refundedMinor: bigint | null, alreadyReturnedMinor: bigint) {
  const refunded = refundedMinor === null || refundedMinor < 0n ? 0n : refundedMinor > grossMinor ? grossMinor : refundedMinor;
  const delta = refunded - alreadyReturnedMinor;
  return delta > 0n ? delta : 0n;
}

/** Karachi calendar day of a timestamp, as YYYY-MM-DD. */
export function karachiDay(value: Date) {
  return new Date(value.getTime() + 5 * 3_600_000).toISOString().slice(0, 10);
}

/** Decimal PKR string from integer minor units, for example 125099n gives "1250.99". Never goes through floating point. */
export function decimalPkr(minor: bigint) {
  const negative = minor < 0n;
  const digits = (negative ? -minor : minor).toString().padStart(3, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** Reads the location query parameter: null for all locations, "none" for unknown, a location id, or undefined when invalid. */
export function readLocationParam(value: string | null): string | null | undefined {
  if (!value) return null;
  return value === unknownLocation || validLocationId(value) ? value : undefined;
}
