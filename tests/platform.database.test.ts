import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const testDatabase = process.env.OPERATIONS_TEST_DATABASE_URL;

test("PostgreSQL enforces store-scoped sessions, event replays, order redaction and tracking shares", {
  skip: !testDatabase ? "Set OPERATIONS_TEST_DATABASE_URL to a disposable migrated database." : undefined,
}, async () => {
  process.env.DATABASE_URL = testDatabase!;
  process.env.OPERATIONS_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.SHOPIFY_API_KEY = "fixture-client";
  process.env.SHOPIFY_API_SECRET = "fixture-secret";
  process.env.SHOPIFY_APP_URL = "https://fixture.example";

  const { Session } = await import("@shopify/shopify-app-react-router/server");
  const { default: db } = await import("../app/db.server");
  const { encryptedSessionStorage } = await import("../app/services/session-storage.server");
  const { enqueueShopifyBackfill, enqueueShopifyOrder, processShopifyJob, requeueDueShopifyBackfills } = await import("../app/services/shopify-jobs.server");
  const { shopifyBackfillEventId } = await import("../app/services/shopify-event");
  const { recordDataRequest, redactCustomerOrders, redactStore, uninstallStore } = await import("../app/services/privacy.server");
  const { protectedReference } = await import("../app/services/secrets.server");
  const { issueTrackingShare, lookupTrackingShare } = await import("../app/services/tracking-share.server");
  const run = randomUUID().slice(0, 8);
  const shop = `platform-${run}.myshopify.com`;
  const otherShop = `platform-other-${run}.myshopify.com`;
  const gid = "gid://shopify/Order/123456789";
  const stamp = new Date();
  const sessionId = `offline_${shop}`;

  try {
    await db.storeWorkspace.createMany({ data: [{ shop, displayName: "Fixture Store" }, { shop: otherShop }] });
    const session = new Session({
      id: sessionId, shop, state: "", isOnline: false,
      accessToken: "fixture-access", refreshToken: "fixture-refresh",
      expires: new Date(stamp.getTime() + 60_000), refreshTokenExpires: new Date(stamp.getTime() + 86_400_000),
    });
    await encryptedSessionStorage.storeSession(session);
    const restored = await encryptedSessionStorage.loadSession(sessionId);
    const stored = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
    assert.notEqual(stored.accessToken, session.accessToken);
    assert.notEqual(stored.refreshToken, session.refreshToken);
    assert.equal(restored?.accessToken, session.accessToken);
    assert.equal(restored?.refreshToken, session.refreshToken);
    assert.equal(restored?.refreshTokenExpires?.getTime(), session.refreshTokenExpires?.getTime());

    const makeOrder = (tenant: string) => db.merchantOrder.create({ data: {
      shop: tenant, externalId: gid, name: "#1001", source: "web", currency: "PKR",
      totalMinor: 250_000n, paymentMethod: "COD", paymentStatus: "PENDING", orderDate: stamp, sourceUpdatedAt: stamp,
    } });
    const [order, otherOrder] = await Promise.all([makeOrder(shop), makeOrder(otherShop)]);
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Fixture courier" } });
    const shipment = await db.shipment.create({ data: {
      shop, orderId: order.id, accountId: account.id, provider: account.provider, trackingNumber: "FIXTURE-123",
      currency: "PKR", codMinor: 250_000n, status: "IN_TRANSIT", statusAt: stamp,
    } });
    await db.supportCase.create({ data: { shop, orderId: order.id, openedBy: "staff-fixture", updatedBy: "staff-fixture", subject: "Delivery query" } });

    const issued = await issueTrackingShare(shop, shipment.id);
    assert.ok(issued);
    assert.equal(await issueTrackingShare(otherShop, shipment.id), null);
    assert.equal((await lookupTrackingShare(issued.token))?.trackingNumber, shipment.trackingNumber);
    assert.equal(await lookupTrackingShare(issued.token, new Date(issued.expiresAt.getTime() + 1)), null);

    await Promise.all([
      enqueueShopifyOrder(shop, "event-1", "ORDERS_UPDATED", gid),
      enqueueShopifyOrder(shop, "event-1", "ORDERS_UPDATED", gid),
    ]);
    let runs = 0;
    await Promise.all([
      processShopifyJob(async (job) => { assert.equal(job.shop, shop); runs++; return false; }),
      processShopifyJob(async (job) => { assert.equal(job.shop, shop); runs++; return false; }),
    ]);
    assert.equal(runs, 1);
    assert.equal(await db.shopifyJob.count({ where: { shop, status: "COMPLETED" } }), 1);
    await enqueueShopifyBackfill(shop);
    await processShopifyJob(async (job) => { assert.equal(job.topic, "BACKFILL"); return true; });
    await processShopifyJob(async () => false);
    assert.equal(await db.shopifyJob.count({ where: { shop, status: "COMPLETED" } }), 2);

    assert.equal(await requeueDueShopifyBackfills(), 0);
    const oldCompletion = new Date(Date.now() - 16 * 60_000);
    const backfill = { shop_eventId: { shop, eventId: shopifyBackfillEventId } };
    await db.shopifyJob.update({ where: backfill, data: { completedAt: oldCompletion } });
    await db.shopifyJob.create({ data: {
      shop: otherShop, eventId: shopifyBackfillEventId, topic: "BACKFILL", resourceId: "",
      status: "COMPLETED", completedAt: oldCompletion,
    } });
    const [first, second] = await Promise.all([requeueDueShopifyBackfills(), requeueDueShopifyBackfills()]);
    assert.equal(first + second, 1);
    assert.equal((await db.shopifyJob.findUniqueOrThrow({ where: backfill })).status, "PENDING");
    assert.equal(await db.shopifyJob.count({ where: { shop: otherShop, status: "COMPLETED" } }), 1);
    await processShopifyJob(async (job) => {
      assert.equal(job.shop, shop);
      assert.equal(job.topic, "BACKFILL");
      assert.equal(job.attempts, 1);
      return false;
    });
    assert.equal(await requeueDueShopifyBackfills(), 0);

    await recordDataRequest(shop, { data_request: { id: 20 }, customer: { id: 50 }, orders_requested: [123456789] });
    await recordDataRequest(shop, { data_request: { id: 20 }, customer: { id: 50 }, orders_requested: [123456789] });
    assert.equal(await db.dataAccessRequest.count({ where: { shop } }), 1);
    await redactCustomerOrders(shop, { customer: { id: 50 }, orders_to_redact: [123456789] });
    assert.equal(await db.merchantOrder.count({ where: { shop } }), 0);
    assert.ok(await db.merchantOrder.findUnique({ where: { id: otherOrder.id } }));
    assert.equal(await db.shipment.count({ where: { shop } }), 0);
    assert.equal(await db.supportCase.count({ where: { shop } }), 0);
    assert.equal(await db.dataAccessRequest.count({ where: { shop } }), 0);
    assert.equal(await lookupTrackingShare(issued.token), null);
    assert.ok(await db.redactedOrder.findUnique({
      where: { shop_externalId: { shop, externalId: protectedReference(gid, `redacted-order:${shop}`) } },
    }));

    await uninstallStore(shop);
    assert.ok((await db.storeWorkspace.findUniqueOrThrow({ where: { shop } })).uninstalledAt);
    assert.equal(await encryptedSessionStorage.loadSession(sessionId), undefined);
    await redactStore(shop);
    assert.equal(await db.storeWorkspace.count({ where: { shop } }), 0);
    assert.equal(await db.redactedOrder.count({ where: { shop } }), 0);
  } finally {
    await redactStore(shop);
    await redactStore(otherShop);
    await db.$disconnect();
  }
});
