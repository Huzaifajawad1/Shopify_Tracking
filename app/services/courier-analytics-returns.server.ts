import { Prisma } from "@prisma/client";
import db from "../db.server";
import { baseCte } from "./courier-analytics.server";
import type { AnalyticsFilters } from "./courier-analytics";
import { productKey, returnRate, type ReturnGroupRow } from "./courier-analytics-reports";
import { failureReasons, isFailureReason } from "./riders/rules";

type GroupSql = { key: string | null; booked: bigint; delivered: bigint; returned: bigint; deliveryFailed: bigint };
const RETURNED = Prisma.sql`('RETURNED', 'RETURN_IN_TRANSIT')`;

function toGroup(rows: GroupSql[], minSample: number, fallback: string) {
  return rows.map((r) => {
    const delivered = Number(r.delivered);
    const returned = Number(r.returned);
    return {
      key: r.key ?? fallback, booked: Number(r.booked), delivered, returned, deliveryFailed: Number(r.deliveryFailed),
      rate: returnRate(returned, delivered, minSample),
    } satisfies ReturnGroupRow & { rate: number | null };
  });
}

/**
 * Return analytics from real fields only: Shipment.status, MerchantOrder.city and lines, ShipmentEvent (courier raw status),
 * RiderActionLog (rider failure code) and ReturnIntake (kind). Free-text return reasons are not read.
 */
export async function readReturnAnalytics(shop: string, f: AnalyticsFilters) {
  const cte = baseCte(shop, f);
  const counts = (column: Prisma.Sql) => db.$queryRaw<GroupSql[]>`
    ${cte}
    SELECT ${column} AS "key", COUNT(*) AS "booked",
      COUNT(*) FILTER (WHERE "status" = 'DELIVERED') AS "delivered",
      COUNT(*) FILTER (WHERE "status" IN ${RETURNED}) AS "returned",
      COUNT(*) FILTER (WHERE "status" = 'DELIVERY_FAILED') AS "deliveryFailed"
    FROM base GROUP BY 1 ORDER BY COUNT(*) DESC, 1 LIMIT 100`;
  const [courier, city, product, events, riders, intakes] = await Promise.all([
    counts(Prisma.sql`"provider"`),
    counts(Prisma.sql`"city"`),
    // Units per product. Each order counts once, on its latest parcel, so split parcels do not double count.
    db.$queryRaw<{ key: string; booked: string; delivered: string; returned: string; deliveryFailed: string }[]>`
      ${cte}
      SELECT COALESCE(NULLIF(BTRIM(l."sku"), ''), NULLIF(BTRIM(l."title"), ''), 'Unnamed item') AS "key",
        SUM(l."currentQuantity")::text AS "booked",
        COALESCE(SUM(l."currentQuantity") FILTER (WHERE d."status" = 'DELIVERED'), 0)::text AS "delivered",
        COALESCE(SUM(l."currentQuantity") FILTER (WHERE d."status" IN ${RETURNED}), 0)::text AS "returned",
        COALESCE(SUM(l."currentQuantity") FILTER (WHERE d."status" = 'DELIVERY_FAILED'), 0)::text AS "deliveryFailed"
      FROM (SELECT DISTINCT ON ("orderId") "orderId", "status" FROM base ORDER BY "orderId", "createdAt" DESC) d
      JOIN "MerchantOrderLine" l ON l."orderId" = d."orderId"
      GROUP BY 1 ORDER BY SUM(l."currentQuantity") FILTER (WHERE d."status" IN ${RETURNED}) DESC NULLS LAST, 1 LIMIT 100`,
    db.$queryRaw<{ provider: string; reason: string; count: bigint }[]>`
      ${cte}
      SELECT b."provider", COALESCE(NULLIF(LEFT(BTRIM(e."rawStatus"), 80), ''), e."status") AS "reason", COUNT(DISTINCT e."shipmentId") AS "count"
      FROM base b JOIN "ShipmentEvent" e ON e."shop" = ${shop} AND e."shipmentId" = b."id"
      WHERE e."applied" AND e."status" IN ('DELIVERY_FAILED', 'RETURN_IN_TRANSIT', 'RETURNED')
        AND (e."actorId" IS NULL OR e."actorId" NOT LIKE 'rider:%')
      GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2 LIMIT 100`,
    db.$queryRaw<{ provider: string; reason: string | null; count: bigint }[]>`
      ${cte}
      SELECT b."provider", a."reason", COUNT(*) AS "count"
      FROM base b JOIN "RiderActionLog" a ON a."shop" = ${shop} AND a."shipmentId" = b."id"
      WHERE a."action" = 'FAILED'
      GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2 LIMIT 100`,
    db.$queryRaw<{ provider: string; kind: string; count: bigint }[]>`
      ${cte}
      SELECT b."provider", r."kind", COUNT(*) AS "count"
      FROM base b JOIN "ReturnIntake" r ON r."shop" = ${shop} AND r."shipmentId" = b."id"
      GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2 LIMIT 100`,
  ]);
  const asGroup = (r: (typeof product)[number]): GroupSql => ({
    key: productKey(null, r.key), booked: BigInt(r.booked), delivered: BigInt(r.delivered), returned: BigInt(r.returned), deliveryFailed: BigInt(r.deliveryFailed),
  });
  const reasons = [
    ...events.map((e) => ({ source: "Courier status", courier: e.provider, reason: e.reason, count: Number(e.count) })),
    ...riders.map((r) => ({
      source: "Rider", courier: r.provider, count: Number(r.count),
      reason: r.reason && isFailureReason(r.reason) ? failureReasons[r.reason] : "Not recorded",
    })),
  ];
  return {
    byCourier: toGroup(courier, f.minSample, "Unknown"),
    byCity: toGroup(city, f.minSample, "Unspecified"),
    byProduct: toGroup(product.map(asGroup), f.minSample, "Unnamed item"),
    reasons,
    intakes: intakes.map((i) => ({ courier: i.provider, kind: i.kind, count: Number(i.count) })),
  };
}
