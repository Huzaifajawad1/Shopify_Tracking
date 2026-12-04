import db from "../db.server";
import { fulfillmentScope, orderTagScope } from "./couriers/scopes";
import type { SetupFacts } from "./setup-guide";

const PROTECTED_TEXT = "protected customer data";
const recentDays = 90;

function originCity(settings: unknown) {
  if (!settings || typeof settings !== "object") return false;
  const value = (settings as Record<string, unknown>).originCity;
  return typeof value === "string" && value.trim().length > 0;
}

/** Gateway names that left orders as UNKNOWN. Shop-scoped, recent orders only. Names are payment labels, not buyer data. */
export async function unmappedGateways(shop: string, now = new Date()) {
  const since = new Date(now.getTime() - recentDays * 86_400_000);
  const rows = await db.merchantOrder.findMany({
    where: { shop, paymentMethod: "UNKNOWN", paymentMethodOverride: null, orderDate: { gte: since } },
    select: { gatewayNames: true }, orderBy: { orderDate: "desc" }, take: 500,
  });
  const counts = new Map<string, number>();
  for (const row of rows) for (const name of row.gatewayNames) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name).slice(0, 20);
}

/**
 * Booking reads buyer details from Shopify, so its outcome is the only persisted signal of protected-data access.
 * The newest attempt decides: a refusal message means failed, a BOOKED attempt means working.
 */
export async function protectedDataState(shop: string): Promise<SetupFacts["protectedData"]> {
  const [failed, booked] = await Promise.all([
    db.courierBookingAttempt.findFirst({
      where: { shop, errorMessage: { contains: PROTECTED_TEXT, mode: "insensitive" } }, orderBy: { createdAt: "desc" }, select: { createdAt: true },
    }),
    db.courierBookingAttempt.findFirst({ where: { shop, state: "BOOKED" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
  ]);
  if (failed && (!booked || failed.createdAt > booked.createdAt)) return "failed";
  return booked ? "working" : "unknown";
}

export async function readSetupFacts(shop: string, granted: readonly string[]): Promise<SetupFacts> {
  const [codOrders, settings, unmapped, accounts, profiles, labels, brand, riders, protectedData] = await Promise.all([
    db.merchantOrder.count({ where: { shop, paymentMethod: "COD" } }),
    db.commerceSettings.findUnique({ where: { shop }, select: { codAliases: true } }),
    unmappedGateways(shop),
    db.courierAccount.findMany({ where: { shop, status: "ACTIVE" }, select: { connectionStatus: true, settings: true, provider: true }, take: 100 }),
    db.shipperProfile.count({ where: { shop } }),
    db.labelSettings.count({ where: { shop } }),
    db.trackingBrand.findUnique({ where: { shop }, select: { lookupEnabled: true } }),
    db.rider.count({ where: { shop, active: true } }),
    protectedDataState(shop),
  ]);
  // Own riders use a SELF account that is not a real courier connection.
  const couriers = accounts.filter((account) => account.provider !== "SELF");
  return {
    codOrders, codAliases: settings?.codAliases.length ?? 0, unmappedGateways: unmapped,
    accounts: {
      total: couriers.length, verified: couriers.filter((account) => account.provider !== "CALL_COURIER" && account.connectionStatus === "VERIFIED").length,
      withOriginCity: couriers.filter((a) => originCity(a.settings)).length,
    },
    shipperProfiles: profiles, labelSettingsSaved: labels > 0, trackingBrandSaved: brand !== null, lookupEnabled: brand?.lookupEnabled ?? false,
    activeRiders: riders,
    scopesMissing: [fulfillmentScope, orderTagScope].filter((scope) => !granted.includes(scope)),
    protectedData,
  };
}
