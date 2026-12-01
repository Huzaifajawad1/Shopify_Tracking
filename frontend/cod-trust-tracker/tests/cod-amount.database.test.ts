import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres COD amount: unconfirmed payment blocks ready, rider, API booking, batch and CSV; override and re-sync", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const riders = await import("../app/services/riders/riders.server");
  const orders = await import("../app/services/orders.server");
  const shipments = await import("../app/services/logistics/shipments.server");
  const csv = await import("../app/services/dispatch/csv-export.server");
  const run = randomUUID();
  const shop = `cod-${run}.myshopify.com`;
  const now = new Date();
  let n = 7000;
  const order = (overrides: Record<string, unknown> = {}) => {
    n++;
    return db.merchantOrder.create({ data: {
      shop, externalId: `gid://shopify/Order/${n}`, name: `#${n}`, city: "Lahore", source: "SHOPIFY", currency: "PKR",
      totalMinor: 250000n, orderDate: now, sourceUpdatedAt: now, paymentMethod: "UNKNOWN", paymentStatus: "PENDING",
      readiness: "READY", fulfillmentStatus: "UNFULFILLED", gatewayNames: [], ...overrides,
    } });
  };
  try {
    await db.storeWorkspace.create({ data: { shop } });
    const account = await db.courierAccount.create({ data: { shop, provider: "SELF", label: "Own riders" } });
    const rider = await riders.createRider(shop, "Ali", "");
    const unknown = await order({ readiness: "PENDING" });
    const manual = await order({ paymentStatus: "PAID", gatewayNames: ["manual"] });
    const unknownReady = await order();

    // Cannot be marked ready.
    const expectedMessage = `Payment method not confirmed for ${unknown.name}. Mark it as COD or prepaid on Orders first.`;
    assert.equal(await orders.reviewOrder(shop, unknown.id, "PENDING", unknown.updatedAt.toISOString(), "READY", "staff"), expectedMessage);

    // Cannot be assigned, booked via API, batched or exported; a paid manual order is fine with zero.
    const assigned = await riders.assignOrders(shop, "staff", rider.id, [unknownReady.id]);
    assert.equal(assigned.assigned, 0);
    assert.match(assigned.failures[0].error, /Payment method not confirmed for #\d+\. Mark it as COD or prepaid on Orders first\./);
    await assert.rejects(shipments.logisticsTransaction((tx) => shipments.prepareApiBooking(tx, shop, account.id, unknownReady.id)), /Payment method not confirmed/);
    await assert.rejects(shipments.startBookingBatch(shop, "staff", account.id, randomUUID()), /Payment method not confirmed/);
    await assert.rejects(csv.exportOrdersCsv(shop, {} as never, [unknownReady.id], ""), /Payment method not confirmed/);
    assert.equal(await db.shipment.count({ where: { shop } }), 0);
    const paid = await shipments.logisticsTransaction((tx) => shipments.prepareApiBooking(tx, shop, account.id, manual.id));
    assert.equal(paid.codMinor, 0n);

    // Override as COD: rider parcel collects the full total, and re-sync keeps it.
    assert.equal(await orders.setPaymentMethodOverride(shop, "staff", unknownReady.id, "COD"), null);
    const afterOverride = await db.merchantOrder.findUniqueOrThrow({ where: { id: unknownReady.id } });
    assert.equal(afterOverride.paymentMethodOverride, "COD");
    assert.equal(afterOverride.readiness, "REVIEW");
    assert.equal(await db.orderReviewEvent.count({ where: { shop, orderId: unknownReady.id } }), 1);
    await db.merchantOrder.update({ where: { id: unknownReady.id }, data: { readiness: "READY" } });
    const done = await riders.assignOrders(shop, "staff", rider.id, [unknownReady.id]);
    assert.equal(done.assigned, 1);
    assert.equal((await db.shipment.findFirstOrThrow({ where: { shop, orderId: unknownReady.id } })).codMinor, 250000n);
    assert.equal((await db.riderAssignment.findFirstOrThrow({ where: { shop } })).codExpectedMinor, 250000n);
    assert.match(await orders.setPaymentMethodOverride(shop, "staff", unknownReady.id, "BOGUS") ?? "", /COD or prepaid/);

    const raw = {
      id: unknownReady.externalId, name: unknownReady.name, sourceName: "web", processedAt: now.toISOString(),
      updatedAt: new Date(now.getTime() + 60_000).toISOString(), cancelledAt: null, displayFinancialStatus: "PENDING",
      displayFulfillmentStatus: "UNFULFILLED", paymentGatewayNames: [], shippingAddress: { city: "Lahore" },
      currentTotalPriceSet: { shopMoney: { amount: "2500.00", currencyCode: "PKR" } },
      lineItems: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    };
    const admin = { graphql: async () => Response.json({ data: { order: raw } }) };
    await orders.syncShopifyOrder(admin as never, shop, unknownReady.externalId);
    const resynced = await db.merchantOrder.findUniqueOrThrow({ where: { id: unknownReady.id } });
    assert.equal(resynced.paymentMethod, "COD");
    assert.equal(resynced.paymentMethodOverride, "COD");
    assert.equal(resynced.sourceUpdatedAt.toISOString(), raw.updatedAt);

    // Partly paid COD without a known remainder stops; a paid order with an unmapped gateway ships with zero.
    const partial = await order({ paymentMethod: "COD", paymentStatus: "PARTIALLY_PAID" });
    const blocked = await riders.assignOrders(shop, "staff", rider.id, [partial.id, manual.id]);
    assert.equal(blocked.assigned, 1);
    assert.match(blocked.failures[0].error, /Payment method not confirmed/);
    assert.equal((await db.shipment.findFirstOrThrow({ where: { shop, orderId: manual.id } })).codMinor, 0n);

    // Partly paid COD with a synced outstanding amount collects exactly the remainder.
    const advance = await order({ paymentMethod: "COD", paymentStatus: "PARTIALLY_PAID", outstandingMinor: 150000n });
    assert.equal((await riders.assignOrders(shop, "staff", rider.id, [advance.id])).assigned, 1);
    const advanceParcel = await db.shipment.findFirstOrThrow({ where: { shop, orderId: advance.id } });
    assert.equal(advanceParcel.codMinor, 150000n);
    assert.equal((await db.riderAssignment.findFirstOrThrow({ where: { shop, shipmentId: advanceParcel.id } })).codExpectedMinor, 150000n);
    await orders.saveOrderPaymentAliases(shop, { codAliases: [], prepaidAliases: [] });
    const kept = await db.merchantOrder.findUniqueOrThrow({ where: { id: unknownReady.id } });
    assert.equal(kept.paymentMethod, "COD");
    assert.equal(kept.paymentMethodOverride, "COD");

    // Legacy parcel: zero COD on an unpaid order. The rider board and the Delivered action must catch it.
    const legacyOrder = await order({ paymentStatus: "PENDING" });
    const legacy = await db.shipment.create({ data: {
      shop, accountId: account.id, provider: "SELF", orderId: legacyOrder.id, currency: "PKR", statusAt: now,
      trackingNumber: "SELF-LEGACY", codMinor: 0n, pieces: 1, status: "OUT_FOR_DELIVERY",
    } });
    await riders.assignExistingShipments(shop, "staff", rider.id, [legacy.id]);
    const issued = await riders.issueRiderToken(shop, "staff", rider.id, 24, now);
    const board = await riders.loadRiderBoard(issued.token, { admin: async () => ({ graphql: async () => Response.json({ data: { nodes: [] } }) }) as never }, now);
    const parcel = board.parcels.find((row) => row.shipmentId === legacy.id)!;
    assert.equal(parcel.paymentConfirmed, false);
    assert.equal(board.parcels.find((row) => row.orderName === manual.name)?.paymentConfirmed, true);
    await assert.rejects(
      riders.performRiderAction(issued.token, { shipmentId: legacy.id, action: "DELIVERED", nonce: randomUUID() }, now),
      /Payment is not confirmed/,
    );
  } finally {
    await db.shipment.deleteMany({ where: { shop } });
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.storeWorkspace.deleteMany({ where: { shop } });
  }
});
