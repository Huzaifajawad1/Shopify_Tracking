import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { formatMinorUnits, toMinorUnits } from "../app/services/channel-money";
import { classifyPaymentMethod, defaultPaymentAliases, readPaymentAliases } from "../app/services/channel-payment";
import { allowedReadinessChanges, canReviewOrder } from "../app/services/orders-readiness";
import { normalizeShopifyOrder, orderGid, readShopifyOrder, readShopifyOrders } from "../app/services/orders-shopify.server";
import type { ShopifyGraphqlClient } from "../app/services/channel-graphql.server";

const timestamp = "2026-11-27T10:00:00Z";
const money = (amount: string) => ({ shopMoney: { amount, currencyCode: "PKR" } });
const shopifyLine = (id: number) => ({
  id: `gid://shopify/LineItem/${id}`,
  title: "Fixture item",
  sku: "SKU-1",
  quantity: 2,
  currentQuantity: 1,
  variant: { id: "gid://shopify/ProductVariant/9" },
  originalUnitPriceSet: money("110.28"),
});
const connection = <T>(nodes: T[], endCursor: string | null = null) => ({
  nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor },
});
const shopifyOrder = {
  id: "gid://shopify/Order/123",
  name: "#123",
  sourceName: "web",
  processedAt: timestamp,
  updatedAt: timestamp,
  cancelledAt: null,
  displayFinancialStatus: "PENDING",
  displayFulfillmentStatus: "UNFULFILLED",
  paymentGatewayNames: ["Cash on Delivery (COD)"],
  shippingAddress: { city: "Lahore" },
  currentTotalPriceSet: money("1380.50"),
  lineItems: connection([shopifyLine(1)], "next-lines"),
};

function fixtureAdmin(responses: unknown[]) {
  const calls: { query: string; variables: Record<string, unknown> }[] = [];
  const admin: ShopifyGraphqlClient = {
    async graphql(query, { variables }) {
      calls.push({ query, variables });
      const answer = responses[calls.length - 1];
      assert.ok(answer, "unexpected GraphQL call");
      return new Response(JSON.stringify(answer));
    },
  };
  return { admin, calls };
}

test("classifies only recognized gateways, including merchant aliases", () => {
  const aliases = readPaymentAliases("Cash on Rider\n  cash on rider ", "Safepay Checkout");
  assert.deepEqual(aliases, { codAliases: ["cash on rider"], prepaidAliases: ["safepay checkout"] });
  assert.equal(classifyPaymentMethod(["  CASH  ON  RIDER "], aliases), "COD");
  assert.equal(classifyPaymentMethod(["cash_on_delivery", "Cash on Delivery (COD)"], aliases), "COD");
  assert.equal(classifyPaymentMethod(["Shopify Payments", "SAFEPAY CHECKOUT"], aliases), "PREPAID");
  assert.equal(classifyPaymentMethod(["Cash on Rider", "Shopify Payments"], aliases), "UNKNOWN");
  assert.equal(classifyPaymentMethod(["bank transfer"], aliases), "UNKNOWN");
  assert.equal(classifyPaymentMethod([], defaultPaymentAliases), "UNKNOWN");
  assert.throws(() => readPaymentAliases("Stripe", ""), /one payment method/);
  assert.throws(() => readPaymentAliases("x".repeat(121), ""), /120 characters/);
});

test("money remains exact and uses ISO fraction digits", () => {
  assert.equal(toMinorUnits("9007199254740993.50", "PKR"), 900719925474099350n);
  assert.equal(toMinorUnits("12.000", "JPY"), 12n);
  assert.equal(toMinorUnits("1.123", "KWD"), 1123n);
  assert.equal(formatMinorUnits("-5", "PKR"), "PKR -0.05");
  assert.equal(formatMinorUnits("234", "JPY"), "JPY 234");
  assert.throws(() => toMinorUnits("21.005", "PKR"), /precision/);
});

test("review transitions re-open ready orders and prohibit readying cancelled orders", () => {
  assert.equal(canReviewOrder("PENDING", "READY", false), true);
  assert.equal(canReviewOrder("READY", "REVIEW", false), true);
  assert.deepEqual(allowedReadinessChanges("READY", true), ["HOLD"]);
  assert.equal(canReviewOrder("HOLD", "READY", true), false);
  assert.equal(canReviewOrder("READY", "READY", false), false);
});

test("reads all the order's lines and normalizes Shopify identifiers and amounts", async () => {
  const { admin, calls } = fixtureAdmin([
    { data: { order: { ...shopifyOrder, totalOutstandingSet: money("1500.00") } } },
    { data: { order: { updatedAt: timestamp, lineItems: connection([shopifyLine(2)]) } } },
  ]);
  const order = await readShopifyOrder(admin, "123");
  assert.equal(order?.externalId, shopifyOrder.id);
  assert.equal(order?.totalMinor, 138050n);
  assert.equal(order?.outstandingMinor, 150000n);
  assert.equal(order?.city, "Lahore");
  assert.deepEqual(order?.lines.map(({ externalId, currentQuantity, unitPriceMinor }) => [externalId, currentQuantity, unitPriceMinor]), [
    ["gid://shopify/LineItem/1", 1, 11028n],
    ["gid://shopify/LineItem/2", 1, 11028n],
  ]);
  assert.deepEqual(calls.map(({ variables }) => variables), [
    { id: shopifyOrder.id }, { id: shopifyOrder.id, after: "next-lines" },
  ]);
  assert.throws(() => orderGid("gid://shopify/Product/1"), /invalid Shopify order/i);
});

test("outstanding is null when Shopify omits it or reports another currency", () => {
  const read = (extra: object) => normalizeShopifyOrder({ ...shopifyOrder, ...extra, lineItems: connection([]) }, []);
  assert.equal(read({ totalOutstandingSet: undefined }).outstandingMinor, null);
  assert.equal(read({ totalOutstandingSet: null }).outstandingMinor, null);
  assert.equal(read({ totalOutstandingSet: { shopMoney: { amount: "1500.00", currencyCode: "USD" } } }).outstandingMinor, null);
  assert.equal(read({ totalOutstandingSet: money("0.00") }).outstandingMinor, 0n);
});

test("refuses incomplete or changed Shopify snapshots", async () => {
  const { admin } = fixtureAdmin([
    { data: { order: shopifyOrder } },
    { data: { order: { updatedAt: "2026-11-27T10:01:00Z", lineItems: connection([shopifyLine(2)]) } } },
  ]);
  await assert.rejects(readShopifyOrder(admin, "123"), /changed during sync/);
  const failed = fixtureAdmin([{ errors: [{ message: "Access denied" }], data: { order: shopifyOrder } }]);
  await assert.rejects(readShopifyOrder(failed.admin, "123"), /could not return/);
});

test("passes a bounded updated-at window and tracks the Shopify page cursor", async () => {
  const { admin, calls } = fixtureAdmin([{
    data: { orders: connection([{ ...shopifyOrder, lineItems: connection([shopifyLine(1)]) }], "next-orders") },
  }]);
  const start = new Date("2026-11-01T00:00:00Z");
  const end = new Date(timestamp);
  const result = await readShopifyOrders(admin, start, end, "previous-orders");
  assert.equal(result.orders.length, 1);
  assert.equal(result.nextCursor, "next-orders");
  assert.deepEqual(calls[0].variables, {
    after: "previous-orders",
    query: "updated_at:>='2026-11-01T00:00:00.000Z' AND updated_at:<='2026-11-27T10:00:00.000Z'",
  });
});

const testDatabase = process.env.OPERATIONS_TEST_DATABASE_URL;

test("records COD contact once per attempt and requires reconfirmation after an order changes", { skip: !testDatabase }, async () => {
  process.env.DATABASE_URL = testDatabase;
  process.env.OPERATIONS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  const { default: db } = await import("../app/db.server");
  const { recordCodConfirmation, reviewOrder, syncShopifyOrder } = await import("../app/services/orders.server");
  const shop = `cod-confirmation-${randomUUID()}.myshopify.com`;
  const unrelatedShop = `cod-unrelated-${randomUUID()}.myshopify.com`;
  const initial = { ...shopifyOrder, paymentGatewayNames: ["Cash on Delivery (COD)"], lineItems: connection([shopifyLine(1)]) };
  const load = (order: typeof initial) => fixtureAdmin([{ data: { order } }]).admin;
  try {
    const id = await syncShopifyOrder(load(initial), shop, initial.id);
    assert.ok(id);
    const order = () => db.merchantOrder.findUniqueOrThrow({ where: { shop_id: { shop, id } } });
    const latest = () => db.codConfirmation.findFirstOrThrow({ where: { shop, orderId: id }, orderBy: { id: "desc" } });
    const initialAttempt = { orderId: id, channel: "CALL", revision: 0, previousId: 0, outcome: "DECLINED" };
    assert.ok(await recordCodConfirmation(unrelatedShop, "actor", initialAttempt));
    const attempts = await Promise.all([
      recordCodConfirmation(shop, "actor", initialAttempt),
      recordCodConfirmation(shop, "actor", initialAttempt),
    ]);
    assert.equal(attempts.filter((error) => error === null).length, 1);
    const held = await order();
    assert.equal(held.readiness, "HOLD");
    assert.match(await reviewOrder(shop, id, "HOLD", held.updatedAt.toISOString(), "READY", "actor") ?? "", /current buyer confirmation/);
    assert.equal(await recordCodConfirmation(shop, "actor", {
      ...initialAttempt, outcome: "CONFIRMED", previousId: (await latest()).id,
    }), null);
    assert.equal(await reviewOrder(shop, id, "HOLD", (await order()).updatedAt.toISOString(), "READY", "actor"), null);

    const unchanged = { ...initial, updatedAt: "2026-11-27T10:01:00Z" };
    await syncShopifyOrder(load(unchanged), shop, initial.id);
    assert.equal((await order()).readiness, "READY");
    const edited = { ...unchanged, updatedAt: "2026-11-27T10:02:00Z", currentTotalPriceSet: money("2999.25") };
    await syncShopifyOrder(load(edited), shop, initial.id);
    const changed = await order();
    assert.equal(changed.readiness, "REVIEW");
    assert.equal(changed.confirmationRevision, 1);
    assert.match(await reviewOrder(shop, id, "REVIEW", changed.updatedAt.toISOString(), "READY", "actor") ?? "", /current buyer confirmation/);
    assert.equal(await db.codConfirmation.count({ where: { shop, orderId: id } }), 2);
    await db.merchantOrder.delete({ where: { id } });
    assert.equal(await db.codConfirmation.count({ where: { shop, orderId: id } }), 0);
  } finally {
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.commerceSettings.deleteMany({ where: { shop: { in: [shop, unrelatedShop] } } });
    await db.$disconnect();
  }
});

test("PostgreSQL Shopify sync preserves lines, handles aliases and respects privacy fences", { skip: !testDatabase }, async () => {
  process.env.DATABASE_URL = testDatabase;
  process.env.OPERATIONS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  const { default: db } = await import("../app/db.server");
  const { reviewOrder, saveOrderPaymentAliases, syncShopifyOrder, syncShopifyOrders } = await import("../app/services/orders.server");
  const { protectedReference } = await import("../app/services/secrets.server");
  const shop = `order-${randomUUID()}.myshopify.com`;
  const initial = {
    ...shopifyOrder, paymentGatewayNames: ["Rider cash"],
    lineItems: connection([shopifyLine(1)]),
  };
  const edited = { ...initial, currentTotalPriceSet: money("1400.25") };
  const final = { ...edited, id: "gid://shopify/Order/124", name: "#124" };
  const list = fixtureAdmin([
    { data: { orders: connection([initial], "next-page") } },
    { data: { orders: connection([final]) } },
  ]);
  const details = (order: typeof initial) => fixtureAdmin([{ data: { order } }]).admin;
  try {
    assert.deepEqual(await syncShopifyOrders(list.admin, shop), { imported: 1, hasMore: true });
    assert.deepEqual(await syncShopifyOrders(list.admin, shop), { imported: 1, hasMore: false });
    assert.equal(list.calls[1].variables.after, "next-page");
    const first = await db.merchantOrder.findUniqueOrThrow({
      where: { shop_externalId: { shop, externalId: initial.id } }, include: { lines: true },
    });
    assert.equal(first.paymentMethod, "UNKNOWN");
    assert.equal(first.lines.length, 1);
    await saveOrderPaymentAliases(shop, readPaymentAliases("rider cash", ""));
    const configured = await db.merchantOrder.findUniqueOrThrow({ where: { id: first.id } });
    assert.equal(configured.paymentMethod, "COD");
    assert.ok(await reviewOrder(shop, first.id, "PENDING", new Date(0).toISOString(), "READY", "fixture-actor"));
    assert.equal(await reviewOrder(shop, first.id, "PENDING", configured.updatedAt.toISOString(), "READY", "fixture-actor"), null);
    await syncShopifyOrder(details(edited), shop, initial.id);
    await syncShopifyOrder(details({ ...initial, updatedAt: "2026-11-27T09:58:00Z" }), shop, initial.id);
    const updated = await db.merchantOrder.findUniqueOrThrow({ where: { id: first.id }, include: { lines: true } });
    assert.equal(updated.totalMinor, 140025n);
    assert.equal(updated.readiness, "REVIEW");
    assert.equal(updated.lines[0].id, first.lines[0].id);

    await db.merchantOrder.delete({ where: { id: first.id } });
    await db.redactedOrder.create({
      data: { shop, externalId: protectedReference(initial.id, `redacted-order:${shop}`) },
    });
    assert.equal(await syncShopifyOrder(details(initial), shop, initial.id), null);
    assert.equal(await db.merchantOrder.count({ where: { shop } }), 1);
  } finally {
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.redactedOrder.deleteMany({ where: { shop } });
    await db.commerceSettings.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
