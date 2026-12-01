import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres sales, return analytics and setup facts are store-scoped and keep payment states distinct", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { parseAnalyticsFilters } = await import("../app/services/courier-analytics");
  const { readSalesReport } = await import("../app/services/courier-analytics-sales.server");
  const { readReturnAnalytics } = await import("../app/services/courier-analytics-returns.server");
  const { readSetupFacts, protectedDataState } = await import("../app/services/setup-guide.server");
  const run = randomUUID();
  const shop = `reports-${run}.myshopify.com`;
  const other = `reports-other-${run}.myshopify.com`;
  const now = new Date();
  let n = 9000;
  const parsed = parseAnalyticsFilters(new URLSearchParams("minSample=1"), new Date(now.getTime() + 3_600_000));
  assert.ok(parsed.ok);
  const filters = parsed.filters;

  try {
    for (const scope of [shop, other]) await db.storeWorkspace.create({ data: { shop: scope } });
    const account = await db.courierAccount.create({ data: { shop, provider: "PostEx", label: "A", connectionStatus: "VERIFIED", settings: { originCity: "Lahore" } } });
    const stranger = await db.courierAccount.create({ data: { shop: other, provider: "PostEx", label: "B" } });
    const make = async (scope: string, accountId: string, status: string, city: string, lines: [string | null, string, number][], gateways: string[] = ["Cash on Delivery (COD)"]) => {
      n++;
      const order = await db.merchantOrder.create({ data: {
        shop: scope, externalId: `gid://shopify/Order/${n}`, name: `#${n}`, city, source: "SHOPIFY", currency: "PKR", totalMinor: 125099n,
        orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING", gatewayNames: gateways,
        lines: { create: lines.map(([sku, title, quantity], i) => ({ externalId: `l${i}`, sku, title, quantity, currentQuantity: quantity, unitPriceMinor: 1000n })) },
      } });
      const shipment = await db.shipment.create({ data: {
        shop: scope, orderId: order.id, provider: "PostEx", accountId, trackingNumber: `T${n}`, status, statusAt: now, codMinor: 125099n, currency: "PKR",
      } });
      return { order, shipment };
    };
    const delivered = await make(shop, account.id, "DELIVERED", "Lahore", [["SKU-A", "Shirt", 2], [null, "Cap", 1]]);
    const returned = await make(shop, account.id, "RETURNED", "Karachi", [["SKU-A", "Shirt", 1]]);
    await make(shop, account.id, "IN_TRANSIT", "Lahore", [["SKU-B", "Belt", 4]]);
    await make(other, stranger.id, "DELIVERED", "Lahore", [["SKU-Z", "Other store", 99]]);

    // Delivered, courier reported paid, but no bank match: states must stay apart.
    await db.courierPaymentObservation.create({ data: { shop, shipmentId: delivered.shipment.id, accountId: account.id, settledByProvider: true, observedAt: now } });
    await db.shipmentEvent.create({ data: {
      shop, shipmentId: returned.shipment.id, accountId: account.id, eventKey: "e1", source: "API", status: "RETURNED", rawStatus: "Returned to shipper",
      applied: true, occurredAt: now,
    } });
    const assignment = await db.riderAssignment.create({ data: { shop, shipmentId: returned.shipment.id, riderId: "r1", assignedBy: "x", codExpectedMinor: 1n } });
    await db.riderActionLog.create({ data: {
      shop, assignmentId: assignment.id, shipmentId: returned.shipment.id, riderId: "r1", action: "FAILED", nonce: randomUUID(), reason: "REFUSED", actor: "rider:r1",
    } });

    const sales = await readSalesReport(shop, filters);
    assert.equal(sales.rows.length, 1);
    const [row] = sales.rows;
    assert.equal(row.parcels, 3);
    assert.equal(row.orders, 3);
    assert.equal(row.units, 8);
    assert.equal(row.revenueMinor, 375297n);
    assert.equal(row.codBookedMinor, 375297n);
    assert.equal(row.codDeliveredMinor, 125099n);
    assert.equal(row.courierReportedMinor, 125099n);
    assert.equal(row.bankVerifiedMinor, 0n);
    const top = sales.products.get("PostEx")!;
    assert.deepEqual(top.map((p) => [p.product, p.units]), [["SKU-B", 4], ["SKU-A", 3], ["Cap", 1]]);
    assert.ok(!top.some((p) => p.product === "SKU-Z"));

    const returns = await readReturnAnalytics(shop, filters);
    assert.equal(returns.byCourier[0].returned, 1);
    assert.equal(returns.byCourier[0].delivered, 1);
    assert.equal(returns.byCourier[0].rate, 0.5);
    assert.equal(returns.byCity.find((c) => c.key === "Karachi")?.returned, 1);
    assert.equal(returns.byProduct.find((p) => p.key === "SKU-A")?.returned, 1);
    assert.ok(returns.reasons.some((r) => r.source === "Courier status" && r.reason === "Returned to shipper"));
    assert.ok(returns.reasons.some((r) => r.source === "Rider" && r.reason === "Customer refused"));

    const empty = await readReturnAnalytics(other + "-none", filters);
    assert.equal(empty.byCourier.length, 0);

    // Setup facts: unmapped gateway, protected data failure then success.
    await make(shop, account.id, "BOOKED", "Lahore", [["S", "S", 1]], ["Bank Deposit XYZ"]);
    await db.merchantOrder.updateMany({ where: { shop, gatewayNames: { has: "Bank Deposit XYZ" } }, data: { paymentMethod: "UNKNOWN" } });
    await db.shipperProfile.create({ data: { shop, label: "Main", businessName: "B", contactName: "C", contactPhone: "0", pickupAddress: "A", city: "Lahore" } });
    await db.courierBookingAttempt.create({ data: {
      shop, accountId: account.id, orderId: "o1", idempotencyKey: randomUUID(), requestChecksum: "c", state: "FAILED", createdBy: "x",
      errorMessage: "Shopify has not granted this app access to customer phone and address yet (protected customer data).",
    } });
    assert.equal(await protectedDataState(shop), "failed");
    assert.equal(await protectedDataState(other), "unknown");
    const facts = await readSetupFacts(shop, ["write_orders"]);
    assert.deepEqual(facts.unmappedGateways, ["Bank Deposit XYZ"]);
    assert.equal(facts.accounts.verified, 1);
    assert.equal(facts.accounts.withOriginCity, 1);
    assert.equal(facts.shipperProfiles, 1);
    assert.deepEqual(facts.scopesMissing, ["write_merchant_managed_fulfillment_orders"]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await db.courierBookingAttempt.create({ data: {
      shop, accountId: account.id, orderId: "o2", idempotencyKey: randomUUID(), requestChecksum: "c2", state: "BOOKED", createdBy: "x",
    } });
    assert.equal(await protectedDataState(shop), "working");
    const otherFacts = await readSetupFacts(other, []);
    assert.equal(otherFacts.shipperProfiles, 0);
    assert.deepEqual(otherFacts.unmappedGateways, []);
  } finally {
    for (const scope of [shop, other]) {
      await db.courierBookingAttempt.deleteMany({ where: { shop: scope } });
      await db.riderActionLog.deleteMany({ where: { shop: scope } });
      await db.riderAssignment.deleteMany({ where: { shop: scope } });
      await db.shipperProfile.deleteMany({ where: { shop: scope } });
      await db.merchantOrder.deleteMany({ where: { shop: scope } });
      await db.courierAccount.deleteMany({ where: { shop: scope } });
      await db.storeWorkspace.deleteMany({ where: { shop: scope } });
    }
    await db.$disconnect();
  }
});
