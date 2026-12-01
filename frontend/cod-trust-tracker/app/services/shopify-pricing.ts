export function shopifyPricingUrl(shop: string, appHandle: string | undefined) {
  const shopHandle = /^([a-z0-9][a-z0-9-]*)\.myshopify\.com$/.exec(shop)?.[1];
  if (!shopHandle || !appHandle || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(appHandle)) return null;
  return `https://admin.shopify.com/store/${shopHandle}/charges/${appHandle}/pricing_plans`;
}
