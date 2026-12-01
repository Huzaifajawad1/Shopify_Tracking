/** Client-safe Shopify scope names and helpers for the courier suite's optional scopes. */
/** Also re-exported as `trackingWriteScope` from logistics/shopify-tracking.server.ts. */
export const fulfillmentScope = "write_merchant_managed_fulfillment_orders";
export const orderTagScope = "write_orders";
export const courierOptionalScopes = [fulfillmentScope, orderTagScope] as const;
export type CourierOptionalScope = (typeof courierOptionalScopes)[number];

/** The only values a form may ask the app to request. Anything else returns null. */
export function parseCourierScope(value: unknown, allowed: readonly CourierOptionalScope[] = courierOptionalScopes): CourierOptionalScope | null {
  return typeof value === "string" ? allowed.find((scope) => scope === value) ?? null : null;
}

export type ScopeStatus = { granted: boolean; canRequest: boolean; scope: CourierOptionalScope };

/** Computes grant state from a scopes.query() result. Only the owner may request, and only optional scopes. */
export function scopeStatus(
  access: { granted: readonly string[]; optional: readonly string[] }, role: string | null | undefined, scope: CourierOptionalScope,
): ScopeStatus {
  const granted = access.granted.includes(scope);
  return { scope, granted, canRequest: !granted && role === "OWNER" && access.optional.includes(scope) };
}

/** True when the merchant turned the feature on but Shopify access is missing. */
export function scopeNeeded(featureOn: boolean, status: ScopeStatus) {
  return featureOn && !status.granted;
}
