import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const env = process.env;
const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("tracking interval is stored per shop and gates which shipments are polled", { skip: !enabled }, async () => {
  const { default: db } = await import("../app/db.server");
  const { runTrackRefresh, enqueueDueTrackRefreshes } = await import("../app/services/couriers/tracking-sync.server");
  const { getTrackingIntervalMinutes, saveTrackingIntervalMinutes, lastTrackingRefresh } = await import("../app/services/couriers/sync-settings.server");
  const shop = `parity-${randomUUID()}.myshopify.com`;
  const now = new Date("2026-12-02T12:00:00Z");
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
  try {
    assert.equal(await getTrackingIntervalMinutes(shop), 60);
    await assert.rejects(saveTrackingIntervalMinutes(shop, 45));
    await saveTrackingIntervalMinutes(shop, 60);
    await db.storeWorkspace.create({ data: { shop } });
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "PostEx", connectionStatus: "VERIFIED", tokenCiphertext: "x" } });
    const order = await db.merchantOrder.create({ data: {
      shop, externalId: "o1", name: "#1", source: "SHOPIFY", currency: "PKR", totalMinor: 100n, orderDate: now,
      sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING",
    } });
    const ages: Record<string, Date | null> = { never: null, old: minutesAgo(90), recent: minutesAgo(20) };
    for (const [name, at] of Object.entries(ages)) {
      await db.shipment.create({ data: {
        shop, orderId: order.id, provider: "POSTEX", accountId: account.id, trackingNumber: name, status: "IN_TRANSIT",
        statusAt: now, codMinor: 100n, currency: "PKR", lastPolledAt: at,
      } });
    }
    const polled: string[] = [];
    const deps = { now, connectorFor: () => ({ trackMany: async (n: string[]) => { polled.push(...n); return new Map(); } }) as never };
    await runTrackRefresh(shop, deps);
    assert.deepEqual(polled.sort(), ["never", "old"], "60 minute interval skips the shipment polled 20 minutes ago");
    assert.ok((await lastTrackingRefresh(shop)) !== null);
    // 15 minutes is clamped to the 30 minute courier floor, so the 20 minute old poll is still skipped.
    await saveTrackingIntervalMinutes(shop, 15);
    await db.shipment.updateMany({ where: { shop, trackingNumber: { not: "recent" } }, data: { lastPolledAt: minutesAgo(35) } });
    polled.length = 0;
    await runTrackRefresh(shop, deps);
    assert.deepEqual(polled.sort(), ["never", "old"]);
    // A refresh finished 90 minutes ago is not due for a 120 minute shop interval, but is for 60.
    await db.courierJob.deleteMany({ where: { shop } });
    await db.courierJob.create({ data: { shop, kind: "TRACK_REFRESH", payload: {}, state: "DONE", createdAt: minutesAgo(90) } });
    await saveTrackingIntervalMinutes(shop, 120);
    await enqueueDueTrackRefreshes(now, { shops: [shop] });
    assert.equal(await db.courierJob.count({ where: { shop, state: "QUEUED" } }), 0);
    await saveTrackingIntervalMinutes(shop, 60);
    await enqueueDueTrackRefreshes(now, { shops: [shop] });
    assert.equal(await db.courierJob.count({ where: { shop, state: "QUEUED" } }), 1);
  } finally {
    await db.courierJob.deleteMany({ where: { shop } });
    await db.shipment.deleteMany({ where: { shop } });
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.courierAccount.deleteMany({ where: { shop } });
    await db.courierSyncSettings.deleteMany({ where: { shop } });
    await db.storeWorkspace.deleteMany({ where: { shop } });
  }
});

test("label logo is stored per shop as bytes and removed", { skip: !enabled }, async () => {
  const { default: db } = await import("../app/db.server");
  const { saveLabelLogo, removeLabelLogo, saveLabelSettings, getLabelSettings } = await import("../app/services/labels/labels.server");
  const { defaultLabelSettings } = await import("../app/services/labels/label-settings");
  const shop = `parity-logo-${randomUUID()}.myshopify.com`;
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4, 8, 2, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 3, 73, 68, 65, 84, 1, 2, 3, 0, 0, 0, 0, 0, 0, 0, 0, 73, 69, 78, 68, 0, 0, 0, 0,
  ]);
  try {
    await saveLabelLogo(shop, png);
    const row = await db.labelLogo.findUniqueOrThrow({ where: { shop } });
    assert.equal(row.contentType, "image/png");
    assert.equal(row.byteSize, row.bytes.length);
    await saveLabelSettings(shop, { ...defaultLabelSettings, showLogo: true });
    assert.ok((await getLabelSettings(shop)).logoDataUri?.startsWith("data:image/png;base64,"));
    assert.equal(await db.labelLogo.count({ where: { shop: "other.myshopify.com" } }), 0);
    await removeLabelLogo(shop);
    assert.equal((await getLabelSettings(shop)).logoDataUri, undefined);
  } finally {
    await db.labelLogo.deleteMany({ where: { shop } });
    await db.labelSettings.deleteMany({ where: { shop } });
  }
});
