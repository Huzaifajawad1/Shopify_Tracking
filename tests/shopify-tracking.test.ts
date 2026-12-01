import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ShopifyGraphqlClient } from "../app/services/channel-graphql.server";
import {
  attachTrackingToFulfillment, readOrderFulfillments, trackingDisposition,
} from "../app/services/logistics/shopify-tracking.server";

const orderId = "gid://shopify/Order/12345";
const fulfillmentId = "gid://shopify/Fulfillment/4041";
const otherFulfillmentId = "gid://shopify/Fulfillment/4042";
const thirdFulfillmentId = "gid://shopify/Fulfillment/4043";
const fulfillment = {
  id: fulfillmentId, name: "#12345.1", status: "SUCCESS",
  requiresShipping: true, totalQuantity: 1, trackingInfo: [],
};
const testDatabaseUrl = process.env.OPERATIONS_TEST_DATABASE_URL;

test("classifies only successful shipping fulfillments with empty tracking as writable", () => {
  assert.equal(trackingDisposition(fulfillment, "PK-123"), "available");
  assert.equal(trackingDisposition({ ...fulfillment, status: "CANCELLED" }, "PK-123"), "ineligible");
  assert.equal(trackingDisposition({ ...fulfillment, requiresShipping: false }, "PK-123"), "ineligible");
  assert.equal(trackingDisposition({
    ...fulfillment, trackingInfo: [{ number: "DIFFERENT" }, { number: " pk-123 " }],
  }, "PK-123"), "present");
  assert.equal(trackingDisposition({ ...fulfillment, trackingInfo: [{ number: "OTHER" }] }, "PK-123"), "occupied");
  assert.equal(trackingDisposition({ ...fulfillment, trackingInfo: [{ number: null }] }, "PK-123"), "occupied");
});

test("queries only fulfillments of the exact Shopify order", async () => {
  const admin: ShopifyGraphqlClient = {
    async graphql(query, options) {
      assert.match(query, /order\(id: \$orderId\)/);
      assert.deepEqual(options.variables, { orderId });
      return Response.json({ data: { order: { id: orderId, cancelledAt: null, fulfillments: [fulfillment] } } });
    },
  };
  assert.deepEqual(await readOrderFulfillments(admin, orderId), [fulfillment]);
  await assert.rejects(readOrderFulfillments(admin, fulfillmentId), /not linked to a Shopify order/);
  await assert.rejects(readOrderFulfillments({
    async graphql() {
      return Response.json({ data: { order: { id: "gid://shopify/Order/999", fulfillments: [] } } });
    },
  }, orderId), /unavailable/);
});

test("reserves tracking across concurrent requests and verifies ambiguous replies without repeating writes", {
  skip: !testDatabaseUrl ? "Run against a migrated disposable OPERATIONS_TEST_DATABASE_URL." : undefined,
}, async () => {
  process.env.DATABASE_URL = testDatabaseUrl;
  const { default: db } = await import("../app/db.server");
  const { createShipment } = await import("../app/services/logistics/shipments.server");
  const shop = `tracking-${randomUUID()}.myshopify.com`;
  try {
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Local test" } });
    const order = await db.merchantOrder.create({
      data: {
        shop, externalId: orderId, name: "#12345", source: "web", currency: "PKR", totalMinor: 100000n,
        paymentMethod: "PREPAID", paymentStatus: "PAID", readiness: "READY",
        orderDate: new Date(), sourceUpdatedAt: new Date(),
      },
    });
    await createShipment(shop, "fixture", account.id, { orderRef: order.id, trackingNumber: "PK-123", pieces: 1 });
    await createShipment(shop, "fixture", account.id, { orderRef: order.id, trackingNumber: "PK-456", pieces: 1 });
    const [first, second] = await db.shipment.findMany({ where: { shop }, orderBy: { trackingNumber: "asc" } });
    const remote = new Map<string, { number: string }[]>();
    let writes = 0;
    let loseResponseOn = "";
    let beforeWrite: (() => Promise<void>) | undefined;
    const admin = {
      async graphql(query: string, options: { variables: Record<string, unknown>; tries?: number }) {
        if (query.includes("query ShipmentFulfillments")) {
          assert.deepEqual(options.variables, { orderId });
          return Response.json({
            data: {
              order: { id: orderId, cancelledAt: null, fulfillments: [fulfillmentId, otherFulfillmentId, thirdFulfillmentId].map((id) => ({
                ...fulfillment, id, trackingInfo: remote.get(id) ?? [],
              })) },
            },
          });
        }
        assert.match(query, /fulfillmentTrackingInfoUpdate\(/);
        assert.match(query, /notifyCustomer: false/);
        assert.equal(options.tries, 1);
        const variables = options.variables as { fulfillmentId: string; trackingInfo: { number: string; company: string } };
        assert.equal(variables.trackingInfo.company, "PostEx");
        assert.match(variables.trackingInfo.number, /^PK-(123|456|789|790)$/);
        writes++;
        if (beforeWrite) await beforeWrite();
        if (variables.fulfillmentId === loseResponseOn) throw new Error("Fixture lost mutation response");
        const trackingInfo = [{ number: variables.trackingInfo.number }];
        remote.set(variables.fulfillmentId, trackingInfo);
        return Response.json({ data: { fulfillmentTrackingInfoUpdate: {
          fulfillment: { id: variables.fulfillmentId, trackingInfo }, userErrors: [],
        } } });
      },
    };
    await assert.rejects(attachTrackingToFulfillment(admin, "different.myshopify.com", "fixture", first.id, fulfillmentId), /shipment from this store/);
    await assert.rejects(attachTrackingToFulfillment(admin, shop, "fixture", first.id, "gid://shopify/Fulfillment/999"), /this Shopify order/);
    remote.set(fulfillmentId, [{ number: "EXISTING-AWB" }]);
    await assert.rejects(attachTrackingToFulfillment(admin, shop, "fixture", first.id, fulfillmentId), /already has tracking/);
    assert.equal(writes, 0);
    remote.delete(fulfillmentId);

    let releaseWrite!: () => void;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    const released = new Promise<void>((resolve) => { releaseWrite = resolve; });
    beforeWrite = async () => { signalStarted(); await released; };
    const firstWrite = attachTrackingToFulfillment(admin, shop, "fixture", first.id, fulfillmentId);
    await started;
    try {
      await assert.rejects(attachTrackingToFulfillment(admin, shop, "fixture", first.id, fulfillmentId), /pending/);
      await assert.rejects(attachTrackingToFulfillment(admin, shop, "fixture", second.id, fulfillmentId), /already linked/);
      await assert.rejects(attachTrackingToFulfillment(admin, shop, "fixture", first.id, otherFulfillmentId), /already linked/);
      assert.equal(writes, 1);
    } finally {
      releaseWrite();
    }
    await firstWrite;
    beforeWrite = undefined;
    assert.match(await attachTrackingToFulfillment(admin, shop, "fixture", first.id, fulfillmentId), /already on/);
    assert.equal(writes, 1);

    loseResponseOn = otherFulfillmentId;
    await assert.rejects(attachTrackingToFulfillment(admin, shop, "fixture", second.id, otherFulfillmentId), /did not confirm/);
    await assert.rejects(attachTrackingToFulfillment(admin, shop, "fixture", second.id, otherFulfillmentId), /pending/);
    assert.equal(writes, 2);
    remote.set(otherFulfillmentId, [{ number: second.trackingNumber }]);
    assert.match(await attachTrackingToFulfillment(admin, shop, "fixture", second.id, otherFulfillmentId), /already on/);
    assert.equal(writes, 2);
    assert.equal(await db.shipmentEvent.count({ where: { shop, source: "SHOPIFY_TRACKING_VERIFIED" } }), 2);

    for (const trackingNumber of ["PK-789", "PK-790"]) {
      await createShipment(shop, "fixture", account.id, { orderRef: order.id, trackingNumber, pieces: 1 });
    }
    const siblings = await db.shipment.findMany({ where: { shop, trackingNumber: { in: ["PK-789", "PK-790"] } } });
    const competing = await Promise.allSettled(siblings.map((shipment) =>
      attachTrackingToFulfillment(admin, shop, "fixture", shipment.id, thirdFulfillmentId),
    ));
    assert.deepEqual(competing.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    assert.equal(writes, 3);
  } finally {
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.courierAccount.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
