import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("an uninstalled shop gets no new courier jobs and its queued job is failed, never run", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { enqueueCourierJob } = await import("../app/services/couriers/job-queue.server");
  const { enqueueDueTrackRefreshes } = await import("../app/services/couriers/tracking-sync.server");
  const { enqueueDueAutoBookSweeps } = await import("../app/services/couriers/automation/rules.server");
  const { processCourierJob } = await import("../app/services/couriers/run-jobs.server");
  const run = randomUUID();
  const live = `jobs-live-${run}.myshopify.com`;
  const gone = `jobs-gone-${run}.myshopify.com`;
  try {
    for (const shop of [live, gone]) {
      await db.storeWorkspace.create({ data: { shop, uninstalledAt: shop === gone ? new Date() : null } });
      const account = await db.courierAccount.create({
        data: { shop, provider: "POSTEX", label: "PostEx", connectionStatus: "VERIFIED", tokenCiphertext: "x" },
      });
      const order = await db.merchantOrder.create({ data: {
        shop, externalId: "o1", name: "#1", source: "SHOPIFY", currency: "PKR", totalMinor: 100n, orderDate: new Date(),
        sourceUpdatedAt: new Date(), paymentMethod: "COD", paymentStatus: "PENDING",
      } });
      await db.shipment.create({ data: {
        shop, orderId: order.id, provider: "POSTEX", accountId: account.id, trackingNumber: "T1", status: "IN_TRANSIT",
        statusAt: new Date(), codMinor: 100n, currency: "PKR",
      } });
      await db.bookingAutomationSettings.create({ data: { shop, autoBookEnabled: true } });
      await db.bookingRule.create({ data: {
        shop, name: "r", priority: 1, enabled: true, accountId: account.id, autoBook: true, conditions: {}, createdBy: "t",
      } });
    }
    await enqueueDueTrackRefreshes(new Date(), { shops: [live, gone] });
    await enqueueDueAutoBookSweeps(new Date(), { shops: [live, gone] });
    assert.equal(await db.courierJob.count({ where: { shop: gone } }), 0, "no job for the uninstalled shop");
    assert.deepEqual((await db.courierJob.findMany({ where: { shop: live }, select: { kind: true } })).map((j) => j.kind).sort(), ["AUTO_BOOK_SWEEP", "TRACK_REFRESH"]);

    // A job queued before the uninstall is failed with a clear reason and never run.
    await enqueueCourierJob(gone, "TRACK_REFRESH", {});
    assert.equal(await processCourierJob({}, { shop: gone }), false);
    const row = await db.courierJob.findFirstOrThrow({ where: { shop: gone } });
    assert.equal(row.state, "FAILED");
    assert.equal(row.attempts, 0);
    assert.equal(row.lastError, "Store uninstalled");
  } finally {
    await db.courierJob.deleteMany({ where: { shop: { in: [live, gone] } } });
    for (const shop of [live, gone]) {
      await db.bookingRule.deleteMany({ where: { shop } });
      await db.bookingAutomationSettings.deleteMany({ where: { shop } });
      await db.shipment.deleteMany({ where: { shop } });
      await db.merchantOrder.deleteMany({ where: { shop } });
      await db.courierAccount.deleteMany({ where: { shop } });
      await db.storeWorkspace.deleteMany({ where: { shop } });
    }
    await db.$disconnect();
  }
});

test("tracking sync polls every active shipment across consecutive runs when the per-run cap is smaller", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { runTrackRefresh } = await import("../app/services/couriers/tracking-sync.server");
  const shop = `jobs-poll-${randomUUID()}.myshopify.com`;
  const cap = 6;
  const total = cap + 5;
  const polled: string[] = [];
  try {
    await db.storeWorkspace.create({ data: { shop } });
    const account = await db.courierAccount.create({
      data: { shop, provider: "POSTEX", label: "PostEx", connectionStatus: "VERIFIED", tokenCiphertext: "x" },
    });
    const order = await db.merchantOrder.create({ data: {
      shop, externalId: "o1", name: "#1", source: "SHOPIFY", currency: "PKR", totalMinor: 100n, orderDate: new Date(),
      sourceUpdatedAt: new Date(), paymentMethod: "COD", paymentStatus: "PENDING",
    } });
    for (let i = 0; i < total; i++) {
      await db.shipment.create({ data: {
        shop, orderId: order.id, provider: "POSTEX", accountId: account.id, trackingNumber: `T${i}`, status: "IN_TRANSIT",
        statusAt: new Date(), codMinor: 100n, currency: "PKR",
      } });
    }
    // The courier reports nothing new, so nothing is written except the poll stamp.
    const deps = {
      shipmentCap: cap,
      connectorFor: () => ({
        trackMany: async (numbers: string[]) => {
          polled.push(...numbers);
          return new Map(numbers.map((n) => [n, { status: "IN_TRANSIT" as const, rawStatus: "In transit" }]));
        },
      }) as never,
    };
    await runTrackRefresh(shop, deps);
    await runTrackRefresh(shop, deps);
    assert.equal(new Set(polled).size, total, "every shipment polled within two capped runs");
    assert.equal(polled.slice(0, cap).length, cap);
    assert.equal(await db.shipment.count({ where: { shop, lastPolledAt: null } }), 0);
  } finally {
    await db.shipment.deleteMany({ where: { shop } });
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.courierAccount.deleteMany({ where: { shop } });
    await db.storeWorkspace.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("payment refresh checks every delivered COD shipment across consecutive runs when the per-run cap is smaller", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { runPaymentRefresh } = await import("../app/services/couriers/tracking-sync.server");
  const shop = `jobs-paypoll-${randomUUID()}.myshopify.com`;
  const cap = 6;
  const total = cap + 5;
  const polled: string[] = [];
  try {
    await db.storeWorkspace.create({ data: { shop } });
    const account = await db.courierAccount.create({
      data: { shop, provider: "POSTEX", label: "PostEx", status: "ACTIVE", connectionStatus: "VERIFIED", tokenCiphertext: "x" },
    });
    const order = await db.merchantOrder.create({ data: {
      shop, externalId: "o1", name: "#1", source: "SHOPIFY", currency: "PKR", totalMinor: 100n, orderDate: new Date(),
      sourceUpdatedAt: new Date(), paymentMethod: "COD", paymentStatus: "PENDING",
    } });
    for (let i = 0; i < total; i++) {
      await db.shipment.create({ data: {
        shop, orderId: order.id, provider: "POSTEX", accountId: account.id, trackingNumber: `P${i}`, status: "DELIVERED",
        statusAt: new Date(), codMinor: 100n, currency: "PKR",
      } });
    }
    // The courier reports "not settled yet", so every shipment stays eligible and only the poll stamp rotates the queue.
    const deps = {
      shipmentCap: cap,
      connectorFor: () => ({
        paymentStatus: async (number: string) => {
          polled.push(number);
          return { settledByProvider: false, settlementDate: null, upfrontReference: null, reserveReference: null };
        },
      }) as never,
    };
    await runPaymentRefresh(shop, deps);
    assert.equal(polled.length, cap);
    await runPaymentRefresh(shop, deps);
    assert.equal(new Set(polled).size, total, "every shipment checked within two capped runs");
    assert.equal(await db.shipment.count({ where: { shop, lastPaymentPolledAt: null } }), 0);
    assert.equal(await db.shipment.count({ where: { shop, lastPolledAt: { not: null } } }), 0, "tracking stamp is separate");
  } finally {
    await db.courierPaymentObservation.deleteMany({ where: { shop } });
    await db.shipment.deleteMany({ where: { shop } });
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.courierAccount.deleteMany({ where: { shop } });
    await db.storeWorkspace.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
