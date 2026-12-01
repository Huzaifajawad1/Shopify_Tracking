import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("in-store POS orders are hidden from courier booking lists unless included; unknown channels stay", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { readyOrdersForBooking, startBookingBatch } = await import("../app/services/logistics/shipments.server");
  const { exportOrdersCsv, saveCsvTemplate, listCsvTemplates } = await import("../app/services/dispatch/csv-export.server");
  const rules = await import("../app/services/couriers/automation/rules.server");
  const run = randomUUID();
  const shop = `pos-lists-${run}.myshopify.com`;
  const now = new Date();
  const make = (name: string, channel: string | null) => db.merchantOrder.create({
    data: {
      shop, externalId: `gid://shopify/Order/${Math.floor(Math.random() * 1e12)}`, name, city: "Karachi", source: "SHOPIFY", channel,
      currency: "PKR", totalMinor: 120000n, orderDate: now, sourceUpdatedAt: now,
      paymentMethod: "COD", paymentStatus: "PENDING", readiness: "READY", fulfillmentStatus: "UNFULFILLED",
    },
  });
  const names = async (includePos: boolean) => (await readyOrdersForBooking(shop, db, includePos)).map((row) => row.name).sort();
  try {
    const [online, pos, unknown] = await Promise.all([make("#online", "ONLINE_STORE"), make("#pos", "POS"), make("#unknown", null)]);
    assert.deepEqual(await names(false), ["#online", "#unknown"]);
    assert.deepEqual(await names(true), ["#online", "#pos", "#unknown"]);

    // Dispatch CSV export: a selected POS order is refused by default, allowed with the toggle.
    await saveCsvTemplate(shop, "u", null, "POSTEX", "Plain", "Order = orderName\nCOD = codAmountRupees");
    const [template] = await listCsvTemplates(shop);
    const admin = { graphql: async () => { throw new Error("no Shopify call expected"); } } as never;
    await assert.rejects(exportOrdersCsv(shop, admin, [online.id, pos.id], template.id), /ready, active orders/);
    assert.equal((await exportOrdersCsv(shop, admin, [online.id, unknown.id], template.id)).count, 2);
    assert.equal((await exportOrdersCsv(shop, admin, [online.id, pos.id], template.id, true)).count, 2);

    // Booking batch reserves only courier orders by default.
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "A" } });
    const batch = await startBookingBatch(shop, "u", account.id, randomUUID());
    assert.deepEqual(batch.map((row) => row.orderName).sort(), ["#online", "#unknown"]);
    await db.courierBookingOrder.deleteMany({ where: { shop } });
    await db.courierBookingBatch.deleteMany({ where: { shop } });
    const withPos = await startBookingBatch(shop, "u", account.id, randomUUID(), true);
    assert.deepEqual(withPos.map((row) => row.orderName).sort(), ["#online", "#pos", "#unknown"]);

    // The auto-book sweep never picks up POS orders.
    await db.courierBookingOrder.deleteMany({ where: { shop } });
    await db.courierBookingBatch.deleteMany({ where: { shop } });
    await rules.saveRule(shop, "u", { name: "All", priority: 1, enabled: true, accountId: account.id, autoBook: false, conditions: {} });
    await rules.setAutoBookEnabled(shop, "u", true);
    await db.bookingRule.updateMany({ where: { shop }, data: { autoBook: true } });
    const booked: string[] = [];
    await rules.runAutoBookSweep(shop, { book: async (_shop, _actor, _account, ids) => { booked.push(...ids); return { queued: ids.length } as never; } });
    assert.deepEqual(booked.sort(), [online.id, unknown.id].sort());
    assert.ok(!booked.includes(pos.id));
  } finally {
    await db.bookingRule.deleteMany({ where: { shop } });
    await db.bookingAutomationSettings.deleteMany({ where: { shop } });
    await db.courierBookingOrder.deleteMany({ where: { shop } });
    await db.courierBookingBatch.deleteMany({ where: { shop } });
    await db.courierCsvTemplate.deleteMany({ where: { shop } });
    await db.courierAccount.deleteMany({ where: { shop } });
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
