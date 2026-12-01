import { CsvInputError, parseCsv } from "./csv";

export const marketplaceColumns = [
  "channel", "order_id", "order_date", "source_updated_at", "currency", "total_minor",
  "payment_method", "payment_status", "fulfillment_status", "city", "cancelled_at",
  "line_id", "title", "sku", "quantity", "unit_price_minor",
] as const;

export const marketplaceRowLimit = 200;
export const marketplacePaymentMethods = ["COD", "PREPAID", "UNKNOWN"] as const;
export const marketplacePaymentStatuses = [
  "PENDING", "AUTHORIZED", "PAID", "PARTIALLY_PAID", "PARTIALLY_REFUNDED", "REFUNDED", "VOIDED", "UNKNOWN",
] as const;
export const marketplaceFulfillmentStatuses = ["UNFULFILLED", "PARTIALLY_FULFILLED", "FULFILLED", "UNKNOWN"] as const;

const identifier = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const channelPattern = /^[a-z][a-z0-9-]{0,31}$/;
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

type MarketplaceOrderFields = {
  source: string;
  currency: string;
  totalMinor: bigint;
  paymentMethod: string;
  paymentStatus: string;
  fulfillmentStatus: string | null;
  city: string | null;
  orderDate: Date;
  sourceUpdatedAt: Date;
  cancelledAt: Date | null;
};

type MarketplaceLineFields = {
  externalId: string;
  title: string;
  sku: string | null;
  quantity: number;
  currentQuantity: number;
  unitPriceMinor: bigint;
};

export function orderSnapshotKey(order: MarketplaceOrderFields) {
  return JSON.stringify([
    order.source, order.currency, order.totalMinor.toString(), order.paymentMethod, order.paymentStatus,
    order.fulfillmentStatus, order.city, order.orderDate.toISOString(), order.sourceUpdatedAt.toISOString(),
    order.cancelledAt?.toISOString() ?? null,
  ]);
}

export function lineSnapshotKey(line: MarketplaceLineFields) {
  return JSON.stringify([
    line.externalId, line.title, line.sku, line.quantity, line.currentQuantity, line.unitPriceMinor.toString(),
  ]);
}

function dateField(value: string, name: string) {
  if (!timestampPattern.test(value)) {
    throw new CsvInputError(`Use an ISO timestamp with timezone for ${name}.`);
  }
  const date = new Date(value);
  const calendar = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(calendar.getTime())
    || calendar.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new CsvInputError(`Enter a valid timestamp for ${name}.`);
  }
  return date;
}

function minorField(value: string, name: string) {
  if (!/^\d{1,15}$/.test(value)) {
    throw new CsvInputError(`Enter nonnegative integer minor units for ${name}.`);
  }
  return BigInt(value);
}

function shortText(value: string, name: string, limit: number, required = false) {
  const hasControlCharacter = [...value].some((character) => character < " " || character === "\u007f");
  if (value.length > limit || hasControlCharacter || (required && !value)) {
    throw new CsvInputError(`Enter ${name} as single-line text of at most ${limit} characters.`);
  }
  return value;
}

function normalized<T extends readonly string[]>(values: T, value: string, name: string): T[number] {
  const upper = value.toUpperCase();
  if (!values.includes(upper)) throw new CsvInputError(`Invalid ${name}.`);
  return upper as T[number];
}

export function parseMarketplaceOrders(csv: string) {
  const csvRows = parseCsv(csv, marketplaceColumns);
  if (csvRows.length > marketplaceRowLimit) {
    throw new CsvInputError(`Use at most ${marketplaceRowLimit} marketplace rows in one import.`);
  }
  const orders = new Map<string, {
    firstRow: number;
    key: string;
    order: MarketplaceOrderFields & { externalId: string; name: string };
    lines: Map<string, MarketplaceLineFields>;
  }>();
  for (const [index, row] of csvRows.entries()) {
    try {
      const [
        rawChannel, orderId, rawOrderDate, rawUpdatedAt, rawCurrency, rawTotal, rawPaymentMethod,
        rawPaymentStatus, rawFulfillment, rawCity, rawCancelledAt, lineId, rawTitle, rawSku, rawQuantity, rawPrice,
      ] = row.map((value) => value.trim());
      const channel = rawChannel.toLowerCase();
      if (!channelPattern.test(channel) || channel === "shopify") {
        throw new CsvInputError("Use a marketplace channel slug such as daraz, with up to 32 letters, digits or dashes.");
      }
      if (!identifier.test(orderId) || !identifier.test(lineId)) {
        throw new CsvInputError("Order and line IDs must contain up to 100 letters, digits, dots, underscores or dashes.");
      }
      const currency = rawCurrency.toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) throw new CsvInputError("Use a three-letter currency code.");
      if (!/^[1-9]\d{0,5}$/.test(rawQuantity)) throw new CsvInputError("Use an integer line quantity from 1 to 999999.");
      const orderDate = dateField(rawOrderDate, "order_date");
      const sourceUpdatedAt = dateField(rawUpdatedAt, "source_updated_at");
      const cancelledAt = rawCancelledAt ? dateField(rawCancelledAt, "cancelled_at") : null;
      if (sourceUpdatedAt < orderDate || (cancelledAt && (cancelledAt < orderDate || cancelledAt > sourceUpdatedAt))) {
        throw new CsvInputError("Order and cancellation timestamps must precede or equal the source update.");
      }
      const source = `marketplace:${channel}`;
      const externalId = `${source}:${orderId}`;
      const order = {
        externalId, name: `${channel} #${orderId}`, source, currency,
        totalMinor: minorField(rawTotal, "total_minor"),
        paymentMethod: normalized(marketplacePaymentMethods, rawPaymentMethod, "payment_method"),
        paymentStatus: normalized(marketplacePaymentStatuses, rawPaymentStatus, "payment_status"),
        fulfillmentStatus: normalized(marketplaceFulfillmentStatuses, rawFulfillment, "fulfillment_status"),
        city: shortText(rawCity, "city", 100) || null, orderDate, sourceUpdatedAt, cancelledAt,
      };
      const key = orderSnapshotKey(order);
      let group = orders.get(externalId);
      if (!group) {
        group = { order, key, firstRow: index + 2, lines: new Map() };
        orders.set(externalId, group);
      }
      if (group.key !== key) throw new CsvInputError("Order fields must match across its line-item rows.");
      const externalLineId = `${source}:${lineId}`;
      if (group.lines.has(externalLineId)) throw new CsvInputError("The line ID already appears for this order.");
      group.lines.set(externalLineId, {
        externalId: externalLineId,
        title: shortText(rawTitle, "title", 200, true),
        sku: shortText(rawSku, "SKU", 100) || null,
        quantity: Number(rawQuantity),
        currentQuantity: Number(rawQuantity),
        unitPriceMinor: minorField(rawPrice, "unit_price_minor"),
      });
    } catch (error) {
      if (error instanceof CsvInputError) throw new CsvInputError(`CSV record ${index + 2}. ${error.message}`);
      throw error;
    }
  }
  return {
    rows: csvRows.length,
    orders: [...orders.values()].map(({ order, lines, firstRow }) => ({
      ...order, lines: [...lines.values()], firstRow,
    })),
  };
}

export const marketplaceTemplate = [
  marketplaceColumns.join(","),
  "daraz,PK-123,2026-10-20T11:00:00+05:00,2026-10-20T11:15:00+05:00,PKR,220000,COD,PENDING,UNFULFILLED,Lahore,,1,Travel bag,BAG-BLUE,1,220000",
].join("\r\n") + "\r\n";
