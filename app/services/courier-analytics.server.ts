import { Prisma } from "@prisma/client";
import db from "../db.server";
import {
  agingBucket, bestCourierPerCity, csvCell, stuckThresholdDays, withRatios,
  type AggregateRow, type AnalyticsFilters,
} from "./courier-analytics";

type CountRow = {
  provider: string; city: string | null; booked: bigint; delivered: bigint; returned: bigint;
  deliveryFailed: bigint; inFlight: bigint; medianDays: number | null; p90Days: number | null;
};
type MoneyRow = {
  provider: string; city: string | null; currency: string;
  codBooked: string; codDelivered: string; courierReported: string; bankVerified: string; returnFreight: string;
};
export type CourierMoney = {
  currency: string;
  codBookedMinor: bigint; codDeliveredMinor: bigint;
  /** Courier said it remitted (API settled flag or an imported courier statement row). Not bank proof. */
  courierReportedMinor: bigint;
  /** Delivered COD not yet reported remitted by the courier. */
  pendingMinor: bigint;
  /** Statement belongs to a remittance fully matched to non-reversed bank credits. */
  bankVerifiedMinor: bigint;
  /** Freight on returned parcels from imported courier statements. */
  returnFreightMinor: bigint;
};

/** Per-shipment facts. Every table is joined on shop; payment states stay separate. */
export function baseCte(shop: string, f: AnalyticsFilters) {
  const where = [
    Prisma.sql`s."shop" = ${shop}`,
    Prisma.sql`s."createdAt" >= ${f.gte} AND s."createdAt" < ${f.lt}`,
    Prisma.sql`s."status" <> 'VOIDED'`,
  ];
  if (f.provider) where.push(Prisma.sql`s."provider" = ${f.provider}`);
  if (f.accountId) where.push(Prisma.sql`s."accountId" = ${f.accountId}`);
  if (f.status) where.push(Prisma.sql`s."status" = ${f.status}`);
  if (f.city) where.push(Prisma.sql`BTRIM(o."city") = ${f.city}`);
  if (f.paymentMethod) where.push(Prisma.sql`o."paymentMethod" = ${f.paymentMethod}`);
  if (f.source) where.push(Prisma.sql`o."source" = ${f.source}`);
  return Prisma.sql`
    WITH base AS (
      SELECT s."id", s."orderId", s."provider", s."status", s."currency", s."codMinor", s."createdAt", o."paymentMethod", o."totalMinor",
        NULLIF(BTRIM(o."city"), '') AS "city",
        COALESCE(s."dispatchedAt", s."createdAt") AS "startedAt",
        (SELECT MIN(e."occurredAt") FROM "ShipmentEvent" e
          WHERE e."shop" = s."shop" AND e."shipmentId" = s."id" AND e."status" = 'DELIVERED' AND e."applied") AS "deliveredAt",
        EXISTS (SELECT 1 FROM "CourierPaymentObservation" p
          WHERE p."shop" = s."shop" AND p."shipmentId" = s."id" AND p."settledByProvider") AS "apiSettled",
        COALESCE((SELECT SUM(r."collectedMinor") FROM "FinanceRemittanceRow" r
          JOIN "FinanceRemittance" m ON m."shop" = r."shop" AND m."id" = r."remittanceId" AND m."accountId" = s."accountId"
          WHERE r."shop" = s."shop" AND r."trackingNumber" = s."trackingNumber"), 0) AS "statementCollected",
        COALESCE((SELECT SUM(r."freightMinor") FROM "FinanceRemittanceRow" r
          JOIN "FinanceRemittance" m ON m."shop" = r."shop" AND m."id" = r."remittanceId" AND m."accountId" = s."accountId"
          WHERE r."shop" = s."shop" AND r."trackingNumber" = s."trackingNumber"), 0) AS "statementFreight",
        EXISTS (SELECT 1 FROM "FinanceRemittanceRow" r
          JOIN "FinanceRemittance" m ON m."shop" = r."shop" AND m."id" = r."remittanceId" AND m."accountId" = s."accountId"
          WHERE r."shop" = s."shop" AND r."trackingNumber" = s."trackingNumber"
            AND m."netMinor" <= COALESCE((SELECT SUM(a."amountMinor") FROM "FinanceAllocation" a
              WHERE a."shop" = m."shop" AND a."remittanceId" = m."id" AND a."reversedAt" IS NULL), 0)) AS "bankVerified"
      FROM "Shipment" s
      JOIN "MerchantOrder" o ON o."shop" = s."shop" AND o."id" = s."orderId"
      WHERE ${Prisma.join(where, " AND ")}
    )`;
}

export const moneyRows = (cte: Prisma.Sql, byCity: boolean) => db.$queryRaw<MoneyRow[]>`
  ${cte}
  SELECT "provider", ${byCity ? Prisma.sql`"city"` : Prisma.sql`NULL::text`} AS "city", "currency",
    COALESCE(SUM("codMinor") FILTER (WHERE "paymentMethod" = 'COD'), 0)::text AS "codBooked",
    COALESCE(SUM("codMinor") FILTER (WHERE "paymentMethod" = 'COD' AND "status" = 'DELIVERED'), 0)::text AS "codDelivered",
    COALESCE(SUM("codMinor") FILTER (WHERE "paymentMethod" = 'COD' AND "status" = 'DELIVERED'
      AND ("apiSettled" OR "statementCollected" > 0)), 0)::text AS "courierReported",
    COALESCE(SUM("codMinor") FILTER (WHERE "paymentMethod" = 'COD' AND "status" = 'DELIVERED' AND "bankVerified"), 0)::text AS "bankVerified",
    COALESCE(SUM("statementFreight") FILTER (WHERE "status" IN ('RETURNED', 'RETURN_IN_TRANSIT')), 0)::text AS "returnFreight"
  FROM base GROUP BY "provider", "currency"${byCity ? Prisma.sql`, "city"` : Prisma.empty}
  LIMIT ${byCity ? 600 : 100}`;


const toNumber = (value: bigint) => Number(value);

export async function readCourierAnalytics(shop: string, f: AnalyticsFilters) {
  const cte = baseCte(shop, f);
  const counts = (byCity: boolean) => db.$queryRaw<CountRow[]>`
    ${cte}
    SELECT "provider", ${byCity ? Prisma.sql`"city"` : Prisma.sql`NULL::text`} AS "city",
      COUNT(*) AS "booked",
      COUNT(*) FILTER (WHERE "status" = 'DELIVERED') AS "delivered",
      COUNT(*) FILTER (WHERE "status" IN ('RETURNED', 'RETURN_IN_TRANSIT')) AS "returned",
      COUNT(*) FILTER (WHERE "status" = 'DELIVERY_FAILED') AS "deliveryFailed",
      COUNT(*) FILTER (WHERE "status" IN ('BOOKED', 'DISPATCHED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'REATTEMPT_REQUESTED')) AS "inFlight",
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM "deliveredAt" - "startedAt") / 86400)
        FILTER (WHERE "deliveredAt" IS NOT NULL AND "deliveredAt" >= "startedAt") AS "medianDays",
      PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM "deliveredAt" - "startedAt") / 86400)
        FILTER (WHERE "deliveredAt" IS NOT NULL AND "deliveredAt" >= "startedAt") AS "p90Days"
    FROM base GROUP BY "provider"${byCity ? Prisma.sql`, "city"` : Prisma.empty}
    ORDER BY COUNT(*) DESC, "provider" LIMIT ${byCity ? 300 : 50}`;
  const [byCourier, byCity, courierMoney, cityMoney, stuck] = await Promise.all([
    counts(false), counts(true), moneyRows(cte, false), moneyRows(cte, true), readStuck(shop, f),
  ]);
  const toRow = (row: CountRow): AggregateRow => ({
    provider: row.provider, city: row.city, booked: toNumber(row.booked), delivered: toNumber(row.delivered),
    returned: toNumber(row.returned), deliveryFailed: toNumber(row.deliveryFailed), inFlight: toNumber(row.inFlight),
    medianDays: row.medianDays, p90Days: row.p90Days,
  });
  const couriers = withRatios(byCourier.map(toRow), f.minSample);
  const courierCities = withRatios(byCity.map(toRow), f.minSample);
  return {
    couriers, courierCities, best: bestCourierPerCity(courierCities, f.minSample), stuck,
    money: groupMoney(courierMoney), cityMoney: groupMoney(cityMoney),
    truncated: byCity.length >= 300,
  };
}

export function groupMoney(rows: MoneyRow[]) {
  const out = new Map<string, CourierMoney[]>();
  for (const row of rows) {
    const key = `${row.provider}\u0000${row.city ?? ""}`;
    const delivered = BigInt(row.codDelivered);
    const reported = BigInt(row.courierReported);
    out.set(key, [...(out.get(key) ?? []), {
      currency: row.currency, codBookedMinor: BigInt(row.codBooked), codDeliveredMinor: delivered,
      courierReportedMinor: reported, pendingMinor: delivered > reported ? delivered - reported : 0n,
      bankVerifiedMinor: BigInt(row.bankVerified), returnFreightMinor: BigInt(row.returnFreight),
    }]);
  }
  return out;
}

import { moneyKey } from "./courier-analytics";

export { moneyKey };

async function readStuck(shop: string, f: AnalyticsFilters, now = new Date()) {
  const minThreshold = Math.min(...Object.values(stuckThresholdDays));
  const rows = await db.shipment.findMany({
    where: {
      shop, createdAt: { gte: f.gte, lt: f.lt },
      status: f.status ? f.status : { in: Object.keys(stuckThresholdDays) },
      statusAt: { lt: new Date(now.getTime() - minThreshold * 86_400_000) },
      ...(f.provider ? { provider: f.provider } : {}),
      ...(f.accountId ? { accountId: f.accountId } : {}),
      order: {
        ...(f.city ? { city: f.city } : {}),
        ...(f.paymentMethod ? { paymentMethod: f.paymentMethod } : {}),
        ...(f.source ? { source: f.source } : {}),
      },
    },
    orderBy: { statusAt: "asc" },
    take: 500,
    select: { id: true, provider: true, trackingNumber: true, status: true, statusAt: true, order: { select: { name: true, city: true } } },
  });
  return rows.flatMap((row) => {
    const ageDays = (now.getTime() - row.statusAt.getTime()) / 86_400_000;
    const bucket = agingBucket(row.status, ageDays);
    return bucket ? [{
      id: row.id, provider: row.provider, trackingNumber: row.trackingNumber, status: row.status,
      orderName: row.order.name, city: row.order.city, ageDays: Math.floor(ageDays), bucket,
    }] : [];
  }).slice(0, 100);
}

export async function readFilterOptions(shop: string) {
  const [accounts, cities, sources] = await Promise.all([
    db.courierAccount.findMany({ where: { shop }, select: { id: true, provider: true, label: true }, orderBy: { label: "asc" }, take: 100 }),
    db.merchantOrder.groupBy({ by: ["city"], where: { shop, city: { not: null }, shipments: { some: {} } }, orderBy: { city: "asc" }, take: 300 }),
    db.merchantOrder.groupBy({ by: ["source"], where: { shop }, orderBy: { source: "asc" }, take: 30 }),
  ]);
  return {
    accounts, cities: cities.flatMap(({ city }) => (city?.trim() ? [city.trim()] : [])), sources: sources.map(({ source }) => source),
  };
}

type Analytics = Awaited<ReturnType<typeof readCourierAnalytics>>;

export function courierAnalyticsCsv(report: Analytics) {
  const header = [
    "scope", "courier", "city", "booked", "delivered", "returned", "delivery_failed", "in_flight", "delivery_ratio",
    "median_days", "p90_days", "currency", "cod_booked_minor", "cod_delivered_minor", "courier_reported_minor",
    "pending_minor", "bank_verified_minor", "return_freight_minor",
  ];
  const lines = [header.map((cell) => csvCell(cell)).join(",")];
  const emit = (scope: string, rows: Analytics["couriers"], money: Analytics["money"]) => {
    for (const row of rows) {
      const base = [
        scope, row.provider, row.city ?? "", row.booked, row.delivered, row.returned, row.deliveryFailed, row.inFlight,
        row.ratio === null ? "" : row.ratio.toFixed(4), row.medianDays?.toFixed(2) ?? "", row.p90Days?.toFixed(2) ?? "",
      ];
      const entries = money.get(moneyKey(row.provider, row.city)) ?? [];
      for (const entry of entries.length ? entries : [null]) {
        const cells = entry
          ? [entry.currency, entry.codBookedMinor, entry.codDeliveredMinor, entry.courierReportedMinor, entry.pendingMinor, entry.bankVerifiedMinor, entry.returnFreightMinor]
          : Array(7).fill("");
        lines.push([...base, ...cells].map((cell, index) => csvCell(cell, index >= 3 && index !== 11)).join(","));
      }
    }
  };
  emit("courier", report.couriers, report.money);
  emit("courier_city", report.courierCities, report.cityMoney);
  return lines.join("\r\n") + "\r\n";
}
