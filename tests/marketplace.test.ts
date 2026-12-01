import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  marketplaceColumns, marketplaceTemplate, parseMarketplaceOrders,
} from "../app/services/marketplace-import";
import { isShopifyOrderGid } from "../app/services/shopify-event";

const row = "daraz,PK-123,2026-10-20T11:00:00+05:00,2026-10-20T11:15:00+05:00,PKR,220000,COD,PENDING,UNFULFILLED,Lahore,,1,Travel bag,BAG-BLUE,1,220000";
const header = marketplaceColumns.join(",");
const testDatabaseUrl = process.env.OPERATIONS_TEST_DATABASE_URL;

test("combines line rows within channel and keeps PKR and order state exact", () => {
  const otherLine = row.replace(",1,Travel bag,BAG-BLUE,1,220000", ',2,"Small, black pouch",POUCH-BLACK,2,25000');
  const otherChannel = row.replace("daraz,", "market-2,");
  const parsed = parseMarketplaceOrders([header, row, otherLine, otherChannel].join("\n"));
  assert.equal(parsed.rows, 3);
  assert.equal(parsed.orders.length, 2);
  const [order, sameProviderId] = parsed.orders;
  assert.equal(order.externalId, "marketplace:daraz:PK-123");
  assert.equal(sameProviderId.externalId, "marketplace:market-2:PK-123");
  assert.equal(isShopifyOrderGid(order.externalId), false);
  assert.equal(isShopifyOrderGid("gid://shopify/Order/123"), true);
  assert.equal(order.totalMinor, 220000n);
  assert.equal(order.paymentMethod, "COD");
  assert.equal(order.paymentStatus, "PENDING");
  assert.equal(order.fulfillmentStatus, "UNFULFILLED");
  assert.deepEqual(order.lines[1], {
    externalId: "marketplace:daraz:2", title: "Small, black pouch", sku: "POUCH-BLACK",
    quantity: 2, currentQuantity: 2, unitPriceMinor: 25000n,
  });
  assert.equal(parseMarketplaceOrders(marketplaceTemplate).orders.length, 1);
});

test("rejects malformed amounts, timezone and duplicate or conflicting line records", () => {
  for (const [changed, expected] of [
    [row.replace("220000,COD", "2200.00,COD"), /integer minor units/],
    [row.replace("2026-10-20T11:00:00+05:00", "2026-10-20T11:00:00"), /timezone/],
    [row.replace("2026-10-20T11:00:00+05:00", "2026-02-30T11:00:00+05:00"), /valid timestamp/],
    [row.replace("daraz,", "shopify,"), /marketplace channel slug/],
    [row.replace("PK-123", "gid://shopify/Order/123"), /Order and line IDs/],
  ] as const) {
    assert.throws(() => parseMarketplaceOrders([header, changed].join("\n")), expected);
  }
  assert.throws(() => parseMarketplaceOrders([header, row, row].join("\n")), /line ID already appears/);
  assert.throws(() => parseMarketplaceOrders([header, row, row.replace("PENDING", "PAID")].join("\n")), /fields must match/);
});

test("Postgres persists marketplace rows atomically, applies newer snapshots and leaves Shopify aliases independent", {
  skip: !testDatabaseUrl ? "Run against a migrated disposable OPERATIONS_TEST_DATABASE_URL." : undefined,
}, async () => {
  process.env.DATABASE_URL = testDatabaseUrl;
  const { default: db } = await import("../app/db.server");
  const { importMarketplaceOrders } = await import("../app/services/marketplace-import.server");
  const { saveOrderPaymentAliases } = await import("../app/services/orders.server");
  const nonce = randomUUID();
  const shop = `market-${nonce}.myshopify.com`;
  const other = `other-${nonce}.myshopify.com`;
  const shops = [shop, other];
  const identity = { shop_externalId: { shop, externalId: "marketplace:daraz:PK-123" } };
  try {
    const [first, otherRun] = await Promise.all([
      importMarketplaceOrders(shop, marketplaceTemplate),
      importMarketplaceOrders(other, marketplaceTemplate),
    ]);
    assert.deepEqual(first, { created: 1, updated: 0, duplicates: 0, stale: 0, rows: 1 });
    assert.deepEqual(first, otherRun);
    const saved = await db.merchantOrder.findUniqueOrThrow({ where: identity, include: { lines: true } });
    assert.deepEqual(await importMarketplaceOrders(shop, marketplaceTemplate), {
      created: 0, updated: 0, duplicates: 1, stale: 0, rows: 1,
    });
    assert.equal((await db.merchantOrder.findUniqueOrThrow({ where: identity })).updatedAt.toISOString(), saved.updatedAt.toISOString());
    const newOrderRow = row.replace("PK-123", "PK-999");
    const conflicts = row.replace("220000,COD", "235000,COD");
    await assert.rejects(importMarketplaceOrders(shop, [header, newOrderRow, conflicts].join("\n")), /timestamp already exists/);
    assert.equal(await db.merchantOrder.count({ where: { shop } }), 1);

    await db.merchantOrder.update({ where: identity, data: { readiness: "READY" } });
    const newer = row.replace("11:15:00", "12:15:00").replace("PENDING", "PAID")
      .replace("UNFULFILLED", "FULFILLED").replace("Travel bag", "Travel pouch");
    assert.equal((await importMarketplaceOrders(shop, [header, newer].join("\n"))).updated, 1);
    assert.equal((await importMarketplaceOrders(shop, marketplaceTemplate)).stale, 1);

    await saveOrderPaymentAliases(shop, { codAliases: ["some gateway"], prepaidAliases: [] });
    const current = await db.merchantOrder.findUniqueOrThrow({ where: identity, include: { lines: true } });
    assert.equal(current.readiness, "REVIEW");
    assert.equal(current.paymentStatus, "PAID");
    assert.equal(current.paymentMethod, "COD");
    assert.equal(current.fulfillmentStatus, "FULFILLED");
    assert.equal(current.lines[0].title, "Travel pouch");
    assert.equal(current.lines[0].id, saved.lines[0].id);
    assert.equal((await db.merchantOrder.findUniqueOrThrow({
      where: { shop_externalId: { ...identity.shop_externalId, shop: other } },
    })).paymentStatus, "PENDING");
  } finally {
    await db.merchantOrder.deleteMany({ where: { shop: { in: shops } } });
    await db.commerceSettings.deleteMany({ where: { shop: { in: shops } } });
    await db.$disconnect();
  }
});
