const shopDomain = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.myshopify\.com$/;

export function workspaceShop(input: string) {
  const shop = input.trim().toLowerCase();
  return shopDomain.test(shop) ? shop : null;
}

export function storeAdminUrl(shop: string, appHandle?: string | null) {
  const handle = shopDomain.exec(shop)?.[1];
  if (!handle) return null;
  const admin = `https://admin.shopify.com/store/${handle}`;
  return appHandle && /^[a-z0-9][a-z0-9-]{0,99}$/.test(appHandle) ? `${admin}/apps/${appHandle}/app` : admin;
}
