import { adminGraphql, nextShopifyCursor } from "./channel-graphql.server";
import type { ShopifyConnection, ShopifyGraphqlClient } from "./channel-graphql.server";
import { toMinorUnits } from "./channel-money";
import { classifyChannel } from "./pos";

const orderLineFields = `
  id title sku quantity currentQuantity variant { id }
  originalUnitPriceSet { shopMoney { amount currencyCode } }
`;
const orderFields = `
  id name sourceName processedAt updatedAt cancelledAt
  app { name }
  retailLocation { id name }
  totalRefundedSet { shopMoney { amount currencyCode } }
  displayFinancialStatus displayFulfillmentStatus paymentGatewayNames
  shippingAddress { city }
  currentTotalPriceSet { shopMoney { amount currencyCode } }
  totalOutstandingSet { shopMoney { amount currencyCode } }
  lineItems(first: 25) {
    nodes { ${orderLineFields} }
    pageInfo { hasNextPage endCursor }
  }
`;
const ordersQuery = `#graphql
  query CommerceOrders($after: String, $query: String!) {
    orders(first: 12, after: $after, sortKey: UPDATED_AT, query: $query) {
      nodes { ${orderFields} }
      pageInfo { hasNextPage endCursor }
    }
  }
`;
const orderQuery = `#graphql
  query CommerceOrder($id: ID!) {
    order(id: $id) { ${orderFields} }
  }
`;
const orderLinesQuery = `#graphql
  query CommerceOrderLines($id: ID!, $after: String!) {
    order(id: $id) {
      updatedAt
      lineItems(first: 100, after: $after) {
        nodes { ${orderLineFields} }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

interface MoneyBag {
  shopMoney: { amount: string; currencyCode: string };
}

interface ShopifyOrderLine {
  id: string;
  title: string;
  sku: string | null;
  quantity: number;
  currentQuantity: number;
  variant: { id: string } | null;
  originalUnitPriceSet: MoneyBag;
}

interface ShopifyOrder {
  id: string;
  name: string;
  sourceName: string | null;
  app?: { name: string | null } | null;
  retailLocation?: { id: string; name: string | null } | null;
  totalRefundedSet?: MoneyBag | null;
  processedAt: string;
  updatedAt: string;
  cancelledAt: string | null;
  displayFinancialStatus: string | null;
  displayFulfillmentStatus: string;
  paymentGatewayNames: string[];
  shippingAddress: { city: string | null } | null;
  currentTotalPriceSet: MoneyBag;
  totalOutstandingSet?: MoneyBag | null;
  lineItems: ShopifyConnection<ShopifyOrderLine>;
}

function readDate(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Shopify returned an invalid date.");
  return date;
}

export function orderGid(id: string) {
  if (/^\d+$/.test(id)) return `gid://shopify/Order/${id}`;
  if (/^gid:\/\/shopify\/Order\/\d+$/.test(id)) return id;
  throw new Error("Invalid Shopify order ID.");
}

/** Amount still unpaid in minor units. Null when Shopify omits it or reports it in another currency, so no one collects a guess. */
function outstandingMinorFor(set: MoneyBag | null | undefined, currency: string) {
  if (!set || set.shopMoney.currencyCode !== currency) return null;
  return toMinorUnits(set.shopMoney.amount, currency);
}

export function normalizeShopifyOrder(order: ShopifyOrder, lines: ShopifyOrderLine[]) {
  const { amount, currencyCode } = order.currentTotalPriceSet.shopMoney;
  return {
    externalId: orderGid(order.id),
    name: order.name,
    source: order.sourceName ?? "shopify",
    currency: currencyCode,
    totalMinor: toMinorUnits(amount, currencyCode),
    outstandingMinor: outstandingMinorFor(order.totalOutstandingSet, currencyCode),
    channel: classifyChannel(order.sourceName, order.app?.name),
    appName: order.app?.name?.slice(0, 120) ?? null,
    locationId: order.retailLocation?.id ?? null,
    locationName: order.retailLocation?.name?.slice(0, 120) ?? null,
    refundedMinor: outstandingMinorFor(order.totalRefundedSet, currencyCode),
    paymentStatus: order.displayFinancialStatus ?? "UNKNOWN",
    gatewayNames: [...new Set(order.paymentGatewayNames)].sort(),
    fulfillmentStatus: order.displayFulfillmentStatus,
    city: order.shippingAddress?.city ?? null,
    orderDate: readDate(order.processedAt),
    sourceUpdatedAt: readDate(order.updatedAt),
    cancelledAt: order.cancelledAt ? readDate(order.cancelledAt) : null,
    lines: lines.map((line) => {
      const { amount, currencyCode: lineCurrency } = line.originalUnitPriceSet.shopMoney;
      if (lineCurrency !== currencyCode) throw new Error("The order and its lines use different shop currencies.");
      return {
        externalId: line.id,
        variantId: line.variant?.id ?? null,
        title: line.title,
        sku: line.sku,
        quantity: line.quantity,
        currentQuantity: line.currentQuantity,
        unitPriceMinor: toMinorUnits(amount, lineCurrency),
      };
    }),
  };
}

export type ShopifyOrderSnapshot = ReturnType<typeof normalizeShopifyOrder>;

async function completeOrder(admin: ShopifyGraphqlClient, order: ShopifyOrder) {
  const lines = [...order.lineItems.nodes];
  let after = nextShopifyCursor(order.lineItems.pageInfo);
  while (after) {
    const data: { order: Pick<ShopifyOrder, "updatedAt" | "lineItems"> | null } = await adminGraphql(
      admin, orderLinesQuery, { id: order.id, after },
    );
    if (!data.order || data.order.updatedAt !== order.updatedAt) {
      throw new Error("The Shopify order changed during sync. Run the sync again.");
    }
    lines.push(...data.order.lineItems.nodes);
    const next = nextShopifyCursor(data.order.lineItems.pageInfo);
    if (next === after) throw new Error("Shopify repeated an order-line cursor.");
    after = next;
  }
  return normalizeShopifyOrder(order, lines);
}

export async function readShopifyOrder(admin: ShopifyGraphqlClient, id: string) {
  const { order } = await adminGraphql<{ order: ShopifyOrder | null }>(admin, orderQuery, { id: orderGid(id) });
  return order ? completeOrder(admin, order) : null;
}

export async function readShopifyOrders(
  admin: ShopifyGraphqlClient,
  windowStart: Date,
  windowEnd: Date,
  after: string | null,
) {
  const query = `updated_at:>='${windowStart.toISOString()}' AND updated_at:<='${windowEnd.toISOString()}'`;
  const data = await adminGraphql<{ orders: ShopifyConnection<ShopifyOrder> }>(admin, ordersQuery, { after, query });
  const nextCursor = nextShopifyCursor(data.orders.pageInfo);
  if (nextCursor && nextCursor === after) throw new Error("Shopify repeated an order cursor.");
  const orders = [];
  for (const order of data.orders.nodes) {
    orders.push(await completeOrder(admin, order));
  }
  return { orders, nextCursor };
}
