import { Prisma } from "@prisma/client";
import db from "../db.server";
import { baseCte, groupMoney, moneyRows } from "./courier-analytics.server";
import type { AnalyticsFilters } from "./courier-analytics";
import { TOP_PRODUCTS_PER_COURIER, topProductsPerCourier, type ProductUnits, type SalesRow } from "./courier-analytics-reports";

/** One row per (courier, currency). An order counts once per courier; units and revenue come from the order, not the parcel. */
export async function readSalesReport(shop: string, f: AnalyticsFilters) {
  const cte = baseCte(shop, f);
  const pairs = Prisma.sql`(SELECT DISTINCT ON ("provider", "orderId") "provider", "orderId", "currency", "totalMinor" FROM base
    ORDER BY "provider", "orderId", "createdAt")`;
  const [parcels, orders, productRows, money] = await Promise.all([
    db.$queryRaw<{ provider: string; currency: string; parcels: bigint }[]>`
      ${cte} SELECT "provider", "currency", COUNT(*) AS "parcels" FROM base GROUP BY "provider", "currency" LIMIT 200`,
    db.$queryRaw<{ provider: string; currency: string; orders: bigint; revenue: string; units: string }[]>`
      ${cte}
      SELECT p."provider", p."currency", COUNT(*) AS "orders", COALESCE(SUM(p."totalMinor"), 0)::text AS "revenue",
        COALESCE(SUM((SELECT SUM(l."currentQuantity") FROM "MerchantOrderLine" l WHERE l."orderId" = p."orderId")), 0)::text AS "units"
      FROM ${pairs} p GROUP BY p."provider", p."currency" LIMIT 200`,
    db.$queryRaw<{ provider: string; product: string; units: string }[]>`
      ${cte}
      SELECT "provider", "product", "units"::text AS "units" FROM (
        SELECT p."provider", COALESCE(NULLIF(BTRIM(l."sku"), ''), NULLIF(BTRIM(l."title"), ''), 'Unnamed item') AS "product",
          SUM(l."currentQuantity") AS "units",
          ROW_NUMBER() OVER (PARTITION BY p."provider" ORDER BY SUM(l."currentQuantity") DESC,
            COALESCE(NULLIF(BTRIM(l."sku"), ''), NULLIF(BTRIM(l."title"), ''), 'Unnamed item')) AS "rank"
        FROM ${pairs} p JOIN "MerchantOrderLine" l ON l."orderId" = p."orderId"
        GROUP BY p."provider", COALESCE(NULLIF(BTRIM(l."sku"), ''), NULLIF(BTRIM(l."title"), ''), 'Unnamed item')
      ) ranked WHERE "rank" <= ${TOP_PRODUCTS_PER_COURIER} ORDER BY "provider", "rank"`,
    moneyRows(cte, false).then(groupMoney),
  ]);
  const key = (provider: string, currency: string) => `${provider}\u0000${currency}`;
  const orderMap = new Map(orders.map((o) => [key(o.provider, o.currency), o]));
  const rows: SalesRow[] = parcels.map((p) => {
    const o = orderMap.get(key(p.provider, p.currency));
    const m = (money.get(`${p.provider}\u0000`) ?? []).find((entry) => entry.currency === p.currency);
    return {
      provider: p.provider, currency: p.currency, parcels: Number(p.parcels), orders: o ? Number(o.orders) : 0,
      units: o ? Number(o.units) : 0, revenueMinor: o ? BigInt(o.revenue) : 0n,
      codBookedMinor: m?.codBookedMinor ?? 0n, codDeliveredMinor: m?.codDeliveredMinor ?? 0n,
      courierReportedMinor: m?.courierReportedMinor ?? 0n, bankVerifiedMinor: m?.bankVerifiedMinor ?? 0n,
    };
  }).sort((a, b) => b.parcels - a.parcels || a.provider.localeCompare(b.provider));
  const products = topProductsPerCourier(productRows.map((r): ProductUnits => ({ provider: r.provider, product: r.product, units: Number(r.units) })));
  return { rows, products };
}
