import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres riders: open parcels are never hidden by history, and list totals match the row-level semantics", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const svc = await import("../app/services/riders/riders.server");
  const { isActiveParcel, outstandingCash, karachiDayStart } = await import("../app/services/riders/rules");
  const run = randomUUID();
  const shop = `riders-scale-${run}.myshopify.com`;
  const now = new Date();
  const closed = 305;
  const admin = async () => ({
    graphql: async (_query: string, options: { variables: Record<string, unknown> }) => Response.json({ data: {
      nodes: (options.variables.ids as string[]).map((id) => ({ id, phone: null, shippingAddress: { name: "Buyer", phone: "0300", address1: "1 Road", address2: null, city: "Lahore", province: "Punjab" } })),
    } }),
  });

  try {
    await db.storeWorkspace.create({ data: { shop } });
    await db.courierAccount.create({ data: { shop, provider: "SELF", label: "Own riders" } });
    const ali = await svc.createRider(shop, "Ali", "");
    const bilal = await svc.createRider(shop, "Bilal", "");
    const total = closed + 2;
    await db.merchantOrder.createMany({ data: Array.from({ length: total }, (_, i) => ({
      shop, externalId: `gid://shopify/Order/${900000 + i}`, name: `#${900000 + i}`, city: "Lahore", source: "SHOPIFY", currency: "PKR",
      totalMinor: 125099n, orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING",
      readiness: "READY", fulfillmentStatus: "UNFULFILLED",
    })) });
    const orders = await db.merchantOrder.findMany({ where: { shop }, orderBy: { externalId: "asc" }, select: { id: true } });
    for (let i = 0; i < orders.length; i += 50) {
      await svc.assignOrders(shop, "staff", ali.id, orders.slice(i, i + 50).map((row) => row.id));
    }
    const assignments = await db.riderAssignment.findMany({ where: { shop, riderId: ali.id }, orderBy: { assignedAt: "asc" } });
    assert.equal(assignments.length, total);
    // Make the first 305 old and delivered; the newest two stay open.
    const old = assignments.slice(0, closed);
    const longAgo = new Date(now.getTime() - 90 * 86_400_000);
    await db.shipment.updateMany({ where: { shop, id: { in: old.map((row) => row.shipmentId) } }, data: { status: "DELIVERED" } });
    await db.riderAssignment.updateMany({
      where: { shop, id: { in: old.map((row) => row.id) } },
      data: { assignedAt: longAgo, codCollectedMinor: 125099n, collectedAt: longAgo, deliveredAt: longAgo },
    });
    // Ten of them delivered today, one with a short collection.
    await db.riderAssignment.updateMany({ where: { shop, id: { in: old.slice(0, 10).map((row) => row.id) } }, data: { deliveredAt: now, collectedAt: now } });
    await db.riderAssignment.update({ where: { id: old[0].id }, data: { codCollectedMinor: 100000n } });
    await db.riderCashHandover.create({ data: { shop, riderId: ali.id, amountMinor: 5_000_000n, receivedBy: "finance", note: "", nonce: randomUUID() } });
    // A rider with nothing.
    assert.equal((await svc.listRiders(shop)).find((row) => row.id === bilal.id)?.activeParcels, 0);

    const token = await svc.issueRiderToken(shop, "staff", ali.id, 24, now);
    const board = await svc.loadRiderBoard(token.token, { admin }, now);
    const openShipmentIds = assignments.slice(closed).map((row) => row.shipmentId);
    assert.equal(board.parcels.length, 2);
    assert.deepEqual(board.parcels.map((row) => row.shipmentId).sort(), [...openShipmentIds].sort());

    // Reference: the previous row-level semantics.
    const shipments = await db.shipment.findMany({ where: { shop }, select: { id: true, status: true } });
    const status = new Map(shipments.map((row) => [row.id, row.status]));
    const dayStart = karachiDayStart(now);
    const expectedCollected = assignments.length ? (await db.riderAssignment.findMany({ where: { shop, riderId: ali.id } })).filter((row) => row.collectedAt).map((row) => row.codCollectedMinor ?? 0n) : [];
    const rows = await db.riderAssignment.findMany({ where: { shop, riderId: ali.id } });
    const list = (await svc.listRiders(shop, now)).find((row) => row.id === ali.id)!;
    assert.equal(list.activeParcels, rows.filter((row) => isActiveParcel(status.get(row.shipmentId) ?? "VOIDED")).length);
    assert.equal(list.activeParcels, 2);
    assert.equal(list.deliveredToday, rows.filter((row) => row.deliveredAt && row.deliveredAt >= dayStart).length);
    assert.equal(list.deliveredToday, 10);
    assert.equal(list.outstandingMinor, outstandingCash(expectedCollected, [5_000_000n]));
    assert.equal(list.outstandingMinor, 304n * 125099n + 100000n - 5_000_000n);
    assert.equal((await svc.riderCash(shop, ali.id)).outstandingMinor, list.outstandingMinor);

    // Admin detail keeps the open parcels even though only 100 newest are listed as history.
    const detail = await svc.riderDetail(shop, ali.id);
    assert.ok(openShipmentIds.every((id) => detail?.assignments.some((row) => row.shipmentId === id)));
    assert.ok((detail?.assignments.length ?? 0) <= 102);
  } finally {
    await db.riderCashHandover.deleteMany({ where: { shop } });
    await db.riderActionLog.deleteMany({ where: { shop } });
    await db.riderAssignment.deleteMany({ where: { shop } });
    await db.riderAccessToken.deleteMany({ where: { shop } });
    await db.riderCounter.deleteMany({ where: { shop } });
    await db.rider.deleteMany({ where: { shop } });
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.courierAccount.deleteMany({ where: { shop } });
    await db.storeWorkspace.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
