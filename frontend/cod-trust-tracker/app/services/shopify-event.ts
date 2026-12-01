export const shopifyOrderPrefix = "gid://shopify/Order/";
export const shopifyBackfillEventId = "BACKFILL:manual";
const orderGid = /^gid:\/\/shopify\/Order\/[1-9][0-9]{0,21}$/;
const orderNumber = /^[1-9][0-9]{0,21}$/;

export function isShopifyOrderGid(value: unknown): value is string {
  return typeof value === "string" && orderGid.test(value);
}

export function toShopifyOrderGid(value: unknown): string | null {
  if (isShopifyOrderGid(value)) return value;
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === "string" && orderNumber.test(id) ? `gid://shopify/Order/${id}` : null;
}

export function orderFromWebhook(topic: string, payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  if (topic === "FULFILLMENTS_CREATE" || topic === "FULFILLMENTS_UPDATE") {
    return "order_id" in payload ? toShopifyOrderGid(payload.order_id) : null;
  }
  if (!["ORDERS_CREATE", "ORDERS_UPDATED", "ORDERS_CANCELLED", "ORDERS_PAID"].includes(topic)) return null;
  return ("admin_graphql_api_id" in payload ? toShopifyOrderGid(payload.admin_graphql_api_id) : null)
    ?? ("id" in payload ? toShopifyOrderGid(payload.id) : null);
}

export const maxShopifyJobAttempts = 6;

export function retryDelayMs(attempt: number) {
  return Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, attempt - 1));
}
