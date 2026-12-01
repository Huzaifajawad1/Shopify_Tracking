import { Prisma } from "@prisma/client";
import db from "../db.server";
import { adminGraphql } from "./channel-graphql.server";
import type { ShopifyGraphqlClient } from "./channel-graphql.server";
import { safeCsv } from "./finance";
import { cashAccounts } from "./ledger/cashbook";
import type { CashAccountName } from "./ledger/cashbook";
import { karachiToday } from "./ledger/ledger";
import { supplierBalances } from "./purchasing-payables.server";
import type { pakistanReportPeriod } from "./report-period";
import { locationWhere, unknownLocation } from "./pos";
import { findDeadStock, valuateStock } from "./reports";
import type { BusinessReportKind, StockItem, UnitCost } from "./reports";

type CourierCityRow = {
  provider: string;
  city: string | null;
  shipments: bigint;
  delivered: bigint;
  returned: bigint;
  needsAttention: bigint;
  medianHours: number | null;
};

type LocationFilter = string | null;
type LocationRow = { locationId: string | null; locationName: string | null; orders: bigint; pos: bigint; cod: bigint; total: bigint | null };

/** `location` is a Shopify location id, "none" for orders with no known location, or null for every location. */
export async function readOperationsReport(
  shop: string, period: NonNullable<ReturnType<typeof pakistanReportPeriod>>, includeAmounts: boolean, location: LocationFilter = null,
) {
  const orderLocation = locationWhere(location);
  const locationSql = !location ? Prisma.empty
    : location === unknownLocation ? Prisma.sql`AND orders."locationId" IS NULL` : Prisma.sql`AND orders."locationId" = ${location}`;
  const [orders, shipments, returns, courierCities, locations] = await Promise.all([
    db.merchantOrder.groupBy({
      by: ["source", "paymentMethod", "currency"],
      where: { shop, orderDate: period.date, cancelledAt: null, ...orderLocation },
      _count: { _all: true },
      ...(includeAmounts ? { _sum: { totalMinor: true } } : {}),
      orderBy: [{ source: "asc" }, { paymentMethod: "asc" }, { currency: "asc" }],
    }),
    db.shipment.groupBy({
      by: ["provider", "status"],
      where: { shop, createdAt: period.date, ...(location ? { order: orderLocation } : {}) },
      _count: { _all: true },
      orderBy: [{ provider: "asc" }, { status: "asc" }],
    }),
    location ? db.$queryRaw<{ kind: string; status: string; count: bigint }[]>`
      SELECT r."kind", r."status", COUNT(*) AS "count"
      FROM "ReturnIntake" AS r
      JOIN "Shipment" AS shipment ON shipment."id" = r."shipmentId" AND shipment."shop" = r."shop"
      JOIN "MerchantOrder" AS orders ON orders."id" = shipment."orderId" AND orders."shop" = shipment."shop"
      WHERE r."shop" = ${shop} AND r."createdAt" >= ${period.date.gte} AND r."createdAt" < ${period.date.lt} ${locationSql}
      GROUP BY r."kind", r."status" ORDER BY r."kind", r."status"`.then((rows) => rows.map((row) => ({ kind: row.kind, status: row.status, _count: { _all: Number(row.count) } })))
    : db.returnIntake.groupBy({
      by: ["kind", "status"],
      where: { shop, createdAt: period.date },
      _count: { _all: true },
      orderBy: [{ kind: "asc" }, { status: "asc" }],
    }),
    db.$queryRaw<CourierCityRow[]>`
      SELECT shipment."provider",
        NULLIF(BTRIM(orders."city"), '') AS "city",
        COUNT(*) AS "shipments",
        COUNT(*) FILTER (WHERE shipment."status" = 'DELIVERED') AS "delivered",
        COUNT(*) FILTER (WHERE shipment."status" = 'RETURNED') AS "returned",
        COUNT(*) FILTER (WHERE shipment."status" IN ('DELIVERY_FAILED', 'REATTEMPT_REQUESTED', 'RETURN_IN_TRANSIT')) AS "needsAttention",
        PERCENTILE_CONT(0.5) WITHIN GROUP (
          ORDER BY EXTRACT(EPOCH FROM shipment."statusAt" - shipment."dispatchedAt") / 3600
        ) FILTER (WHERE shipment."status" = 'DELIVERED' AND shipment."statusAt" >= shipment."dispatchedAt") AS "medianHours"
      FROM "Shipment" AS shipment
      JOIN "MerchantOrder" AS orders ON orders."id" = shipment."orderId" AND orders."shop" = shipment."shop"
      WHERE shipment."shop" = ${shop}
        AND shipment."createdAt" >= ${period.date.gte} AND shipment."createdAt" < ${period.date.lt}
        AND shipment."status" <> 'VOIDED' ${locationSql}
      GROUP BY shipment."provider", NULLIF(BTRIM(orders."city"), '')
      ORDER BY COUNT(*) DESC, shipment."provider", "city"
      LIMIT 50
    `,
    // Fulfilment location is known only for POS orders (Order.retailLocation); everything else lands in the unknown bucket.
    db.$queryRaw<LocationRow[]>`
      SELECT orders."locationId", MAX(orders."locationName") AS "locationName", COUNT(*) AS "orders",
        COUNT(*) FILTER (WHERE orders."channel" = 'POS') AS "pos",
        COUNT(*) FILTER (WHERE orders."paymentMethod" = 'COD') AS "cod",
        ${includeAmounts ? Prisma.sql`(SUM(orders."totalMinor") FILTER (WHERE orders."currency" = 'PKR'))::bigint` : Prisma.sql`NULL::bigint`} AS "total"
      FROM "MerchantOrder" AS orders
      WHERE orders."shop" = ${shop} AND orders."cancelledAt" IS NULL
        AND orders."orderDate" >= ${period.date.gte} AND orders."orderDate" < ${period.date.lt}
      GROUP BY orders."locationId" ORDER BY (orders."locationId" IS NULL), COUNT(*) DESC, orders."locationId"`,
  ]);

  return {
    orders: orders.map(({ source, paymentMethod, currency, _count, _sum }) => ({
      source, paymentMethod, currency, count: _count._all, amount: _sum?.totalMinor?.toString() ?? null,
    })),
    shipments: shipments.map(({ provider, status, _count }) => ({ provider, status, count: _count._all })),
    returns: returns.map(({ kind, status, _count }) => ({ kind, status, count: _count._all })),
    location,
    locations: locations.map((row) => ({
      locationId: row.locationId, name: row.locationId ? row.locationName ?? row.locationId : "Unknown location",
      orders: row.orders.toString(), posOrders: row.pos.toString(), codOrders: row.cod.toString(), amount: row.total?.toString() ?? null,
    })),
    courierCities: courierCities.map(({ provider, city, shipments, delivered, returned, needsAttention, medianHours }) => ({
      provider, city, shipments: shipments.toString(), delivered: delivered.toString(), returned: returned.toString(),
      needsAttention: needsAttention.toString(),
      medianHours: medianHours === null ? null : medianHours.toFixed(1),
    })),
  };
}

export function reportCsv(report: Awaited<ReturnType<typeof readOperationsReport>>) {
  const rows = [
    ["section", "group", "state", "count", "currency", "order_value_minor", "city", "delivered", "returned", "needs_attention", "median_delivery_hours"],
    ...report.orders.map(({ source, paymentMethod, count, currency, amount }) => ["orders", source, paymentMethod, count, currency, amount]),
    ...report.shipments.map(({ provider, status, count }) => ["shipments", provider, status, count]),
    ...report.returns.map(({ kind, status, count }) => ["returns", kind, status, count]),
    ...report.courierCities.map(({ provider, city, shipments, delivered, returned, needsAttention, medianHours }) =>
      ["courier_city", provider, "", shipments, "", "", city, delivered, returned, needsAttention, medianHours]),
    ...report.locations.map(({ name, orders, posOrders, codOrders, amount }) =>
      ["location", name, `pos=${posOrders};cod=${codOrders}`, orders, "PKR", amount]),
  ];
  return rows.map((row) => Array.from({ length: 11 }, (_, column) => {
    const cell = row[column];
    const value = String(cell ?? "");
    const startsWithFormula = /^[=+@-]/.test(value.trimStart()) || value.charCodeAt(0) < 32;
    const safe = column !== 5 && startsWithFormula ? `'${value}` : value;
    return `"${safe.replaceAll('"', '""')}"`;
  }).join(",")).join("\r\n") + "\r\n";
}

// ---- business reports: receivables, payables, cash, expenses, stock ----------------------------------------------


/** Customer and courier parties by net balance. Positive means the party owes the merchant; negative is an advance held. */
export async function readReceivables(shop: string) {
  const [parties, groups] = await Promise.all([
    db.ledgerParty.findMany({
      // Archived parties with a balance stay in the report so its totals equal the ledger.
      where: { shop, kind: { in: ["CUSTOMER", "COURIER"] } }, select: { id: true, kind: true, displayName: true, archivedAt: true },
      orderBy: { displayName: "asc" },
    }),
    db.ledgerEntry.groupBy({ by: ["partyId", "direction"], where: { shop }, _sum: { amountMinor: true } }),
  ]);
  const net = new Map<string, bigint>();
  for (const group of groups) {
    const amount = group._sum.amountMinor ?? 0n;
    net.set(group.partyId, (net.get(group.partyId) ?? 0n) + (group.direction === "GAVE" ? amount : -amount));
  }
  const rows = parties.map((party) => ({ partyId: party.id, kind: party.kind, name: party.archivedAt ? `${party.displayName} (archived)` : party.displayName, archived: Boolean(party.archivedAt), netMinor: net.get(party.id) ?? 0n }))
    .filter((row) => row.netMinor !== 0n).sort((a, b) => (b.netMinor > a.netMinor ? 1 : b.netMinor < a.netMinor ? -1 : 0));
  const sum = (kind: string | null) => rows.filter((row) => !kind || row.kind === kind).reduce((total, row) => total + row.netMinor, 0n);
  return { rows, totalMinor: sum(null), customersMinor: sum("CUSTOMER"), couriersMinor: sum("COURIER") };
}

export async function readPayables(shop: string, today = karachiToday()) {
  const rows = (await supplierBalances(shop, today)).filter((row) => row.outstandingMinor !== 0n || row.billedMinor !== 0n);
  return {
    rows,
    totalMinor: rows.reduce((total, row) => total + row.outstandingMinor, 0n),
    overdueMinor: rows.reduce((total, row) => total + row.overdueMinor, 0n),
  };
}

export async function readCashPosition(shop: string) {
  const groups = await db.cashbookEntry.groupBy({ by: ["account", "direction"], where: { shop }, _sum: { amountMinor: true } });
  const position = Object.fromEntries(cashAccounts.map((account) => [account, 0n])) as Record<CashAccountName, bigint>;
  for (const group of groups) position[group.account] += (group.direction === "IN" ? 1n : -1n) * (group._sum.amountMinor ?? 0n);
  return { position, totalMinor: cashAccounts.reduce((total, account) => total + position[account], 0n) };
}

export async function readExpenseReport(shop: string, period: { from: string; to: string }) {
  const rows = await db.$queryRaw<{ categoryId: string; month: string; total: bigint }[]>`
    SELECT "categoryId", to_char("occurredOn", 'YYYY-MM') AS "month", SUM("amountMinor")::bigint AS "total"
    FROM "Expense" WHERE "shop" = ${shop} AND "occurredOn" >= ${new Date(`${period.from}T00:00:00.000Z`)}
      AND "occurredOn" <= ${new Date(`${period.to}T00:00:00.000Z`)}
    GROUP BY "categoryId", "month" ORDER BY "month", "categoryId"`;
  const categories = await db.expenseCategory.findMany({ where: { shop }, select: { id: true, name: true } });
  const names = new Map(categories.map((category) => [category.id, category.name]));
  const lines = rows.map((row) => ({ category: names.get(row.categoryId) ?? "Unknown", month: row.month, totalMinor: row.total }));
  return {
    lines,
    totalMinor: lines.reduce((total, line) => total + line.totalMinor, 0n),
    byCategory: [...lines.reduce((map, line) => map.set(line.category, (map.get(line.category) ?? 0n) + line.totalMinor), new Map<string, bigint>())]
      .sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0)),
  };
}

const inventoryQuery = `#graphql
  query ReportInventory($after: String) {
    inventoryItems(first: 20, after: $after) {
      nodes {
        id sku tracked
        variants(first: 1) { nodes { displayName } }
        inventoryLevels(first: 25) {
          nodes { location { isActive } quantities(names: ["available"]) { name quantity } }
          pageInfo { hasNextPage endCursor }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;
// Items with more than 25 locations keep paging their own levels (250 is the API maximum per page).
const moreLevelsQuery = `#graphql
  query ReportInventoryLevels($id: ID!, $after: String) {
    inventoryItem(id: $id) {
      inventoryLevels(first: 250, after: $after) {
        nodes { location { isActive } quantities(names: ["available"]) { name quantity } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;
const inventoryPageLimit = 50;
const levelPageLimit = 10;
type LevelNode = { location: { isActive: boolean }; quantities: { name: string; quantity: number }[] };
type LevelPage = { nodes: LevelNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };

export async function readInventorySnapshot(admin: ShopifyGraphqlClient) {
  const items: StockItem[] = [];
  let after: string | null = null;
  let truncated = false;
  for (let page = 0; page < inventoryPageLimit; page += 1) {
    const data: {
      inventoryItems: {
        nodes: { id: string; sku: string | null; tracked: boolean; variants: { nodes: { displayName: string }[] } | null;
          inventoryLevels: LevelPage }[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    } = await adminGraphql(admin, inventoryQuery, { after });
    for (const node of data.inventoryItems.nodes) {
      if (!node.tracked) continue;
      const levels = [...node.inventoryLevels.nodes];
      let levelPage = node.inventoryLevels.pageInfo ?? { hasNextPage: false, endCursor: null };
      for (let n = 0; levelPage.hasNextPage && n < levelPageLimit; n += 1) {
        const more: { inventoryItem: { inventoryLevels: LevelPage } | null } = await adminGraphql(admin, moreLevelsQuery, { id: node.id, after: levelPage.endCursor });
        if (!more.inventoryItem) break;
        levels.push(...more.inventoryItem.inventoryLevels.nodes);
        levelPage = more.inventoryItem.inventoryLevels.pageInfo;
      }
      // Stock at locations we could not read would be silently missing from the value, so say so.
      if (levelPage.hasNextPage) truncated = true;
      const quantity = levels.filter((level) => level.location.isActive)
        .reduce((sum, level) => sum + (level.quantities.find((q) => q.name === "available")?.quantity ?? 0), 0);
      items.push({ itemId: node.id, sku: node.sku, label: node.variants?.nodes[0]?.displayName ?? node.sku ?? node.id, quantity });
    }
    if (!data.inventoryItems.pageInfo.hasNextPage) return { items, truncated };
    after = data.inventoryItems.pageInfo.endCursor;
  }
  truncated = true;
  return { items, truncated };
}

async function latestUnitCosts(shop: string) {
  const [purchase, sku] = await Promise.all([
    db.$queryRaw<{ itemId: string; cost: bigint }[]>`
      SELECT DISTINCT ON (l."itemId") l."itemId", l."unitCostMinor" AS "cost"
      FROM "PurchaseOrderLine" l JOIN "PurchaseOrder" o ON o."shop" = l."shop" AND o."id" = l."purchaseOrderId"
      WHERE l."shop" = ${shop} AND l."unitCostMinor" IS NOT NULL
      ORDER BY l."itemId", o."createdAt" DESC, l."id" DESC`,
    db.$queryRaw<{ sku: string; cost: bigint }[]>`
      SELECT DISTINCT ON ("sku") "sku", "unitCostMinor" AS "cost" FROM "SkuUnitCost"
      WHERE "shop" = ${shop} AND "currency" = 'PKR' ORDER BY "sku", "effectiveDate" DESC`,
  ]);
  const byItem = new Map(purchase.map((row) => [row.itemId, row.cost]));
  const bySku = new Map(sku.map((row) => [row.sku, row.cost]));
  return (item: StockItem): UnitCost | null => {
    const purchased = byItem.get(item.itemId);
    if (purchased !== undefined) return { unitCostMinor: purchased, source: "PURCHASE" };
    const costed = item.sku ? bySku.get(item.sku) : undefined;
    return costed === undefined ? null : { unitCostMinor: costed, source: "SKU_COST" };
  };
}

async function lastSoldBySku(shop: string) {
  const rows = await db.$queryRaw<{ sku: string; last: Date }[]>`
    SELECT l."sku", MAX(o."orderDate") AS "last"
    FROM "MerchantOrderLine" l JOIN "MerchantOrder" o ON o."id" = l."orderId"
    WHERE o."shop" = ${shop} AND o."cancelledAt" IS NULL AND l."sku" IS NOT NULL AND l."quantity" > 0
    GROUP BY l."sku"`;
  return new Map(rows.map((row) => [row.sku, row.last]));
}

export async function readStockValuation(admin: ShopifyGraphqlClient, shop: string) {
  const [snapshot, costFor] = await Promise.all([readInventorySnapshot(admin), latestUnitCosts(shop)]);
  return { ...valuateStock(snapshot.items, costFor), truncated: snapshot.truncated };
}

export async function readDeadStock(admin: ShopifyGraphqlClient, shop: string, days: number, now = new Date()) {
  const [snapshot, sold] = await Promise.all([readInventorySnapshot(admin), lastSoldBySku(shop)]);
  return { ...findDeadStock(snapshot.items, sold, now, days), days, truncated: snapshot.truncated };
}

/** CSV rows for one report. Each ends with a total row that matches the page and the ledger or cash book. */
export async function businessReportCsv(
  kind: BusinessReportKind, shop: string, admin: ShopifyGraphqlClient,
  options: { from: string; to: string; days: number },
) {
  if (kind === "receivables") {
    const report = await readReceivables(shop);
    return safeCsv([
      ["party_type", "party", "balance_pkr_minor", "party_id"],
      ...report.rows.map((row) => [row.kind, row.name, row.netMinor, row.partyId]),
      ["TOTAL", "", report.totalMinor, ""],
    ]);
  }
  if (kind === "payables") {
    const report = await readPayables(shop);
    return safeCsv([
      ["supplier", "billed_pkr_minor", "paid_pkr_minor", "outstanding_pkr_minor", "overdue_pkr_minor", "next_due", "supplier_id"],
      ...report.rows.map((row) => [row.name, row.billedMinor, row.paidMinor, row.outstandingMinor, row.overdueMinor, row.nextDueOn ?? "", row.supplierId]),
      ["TOTAL", "", "", report.totalMinor, report.overdueMinor, "", ""],
    ]);
  }
  if (kind === "cash") {
    const report = await readCashPosition(shop);
    return safeCsv([
      ["account", "balance_pkr_minor"],
      ...cashAccounts.map((account) => [account, report.position[account]]),
      ["TOTAL", report.totalMinor],
    ]);
  }
  if (kind === "expenses") {
    const report = await readExpenseReport(shop, options);
    return safeCsv([
      ["month", "category", "total_pkr_minor"],
      ...report.lines.map((line) => [line.month, line.category, line.totalMinor]),
      ["TOTAL", "", report.totalMinor],
    ]);
  }
  if (kind === "stock") {
    const report = await readStockValuation(admin, shop);
    return safeCsv([
      ["item", "sku", "quantity", "unit_cost_pkr_minor", "cost_source", "value_pkr_minor", "inventory_item_id"],
      ...report.valued.map((row) => [row.label, row.sku ?? "", row.quantity, row.unitCostMinor, row.source, row.valueMinor, row.itemId]),
      ...report.unknownCost.map((row) => [row.label, row.sku ?? "", row.quantity, "", "UNKNOWN_COST", "", row.itemId]),
      ["TOTAL_VALUED", "", report.unitsValued, "", "", report.totalMinor, ""],
      ["TOTAL_UNKNOWN_COST_UNITS", "", report.unitsUnknown, "", "", "", ""],
    ]);
  }
  const report = await readDeadStock(admin, shop, options.days);
  return safeCsv([
    ["item", "sku", "quantity", "last_sold", "inventory_item_id"],
    ...report.dead.map((row) => [row.label, row.sku ?? "", row.quantity, row.lastSoldAt ? row.lastSoldAt.toISOString().slice(0, 10) : "never", row.itemId]),
    ["TOTAL_UNITS", "", report.units, "", ""],
  ]);
}
