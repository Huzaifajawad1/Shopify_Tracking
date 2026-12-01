import { isShopifyOrderGid, shopifyOrderPrefix } from "../shopify-event";

export const orderReturnFilters = {
  return_requested: "Requested",
  in_progress: "In progress",
  inspection_complete: "Inspection complete",
  returned: "Returned",
  return_failed: "Return failed",
} as const;

export type OrderReturnFilter = keyof typeof orderReturnFilters;

export function returnOrderAdminUrl(shop: string, orderId: string) {
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop) || !isShopifyOrderGid(orderId)) {
    return null;
  }
  return `https://admin.shopify.com/store/${shop.replace(/\.myshopify\.com$/, "")}/orders/${orderId.slice(shopifyOrderPrefix.length)}`;
}
