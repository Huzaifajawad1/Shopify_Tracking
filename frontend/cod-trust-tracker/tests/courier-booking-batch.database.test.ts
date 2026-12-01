import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const testDatabase = process.env.OPERATIONS_TEST_DATABASE_URL;

test("portal booking batches reserve orders once and link returned waybills", { skip: !testDatabase }, async () => {
  process.env.DATABASE_URL = testDatabase;
  const { default: db } = await import("../app/db.server");
  const {
    createShipment, importShipments, listOutstandingBookingBatches, previewShipmentImport,
    readBookingBatch, readyOrdersForBooking, releaseBookingBatch, startBookingBatch,
  } = await import("../app/services/logistics/shipments.server");
  const run = randomUUID();
  const shop = `batch-${run}.myshopify.com`;
  const outside = `batch-outside-${run}.myshopify.com`;
  const operator = "fixture-operator";
  const now = new Date();
  const newOrder = (scope: string, externalId: string) => db.merchantOrder.create({
    data: {
      shop: scope, externalId, name: externalId, city: "Karachi", source: "SHOPIFY",
      currency: "PKR", totalMinor: 120000n, orderDate: now, sourceUpdatedAt: now,
      paymentMethod: "COD", paymentStatus: "PENDING", readiness: "READY", fulfillmentStatus: "UNFULFILLED",
    },
  });

  try {
    const [account, alternate, order, secondOrder, outsideOrder] = await Promise.all([
      db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Primary" } }),
      db.courierAccount.create({ data: { shop, provider: "TCS", label: "Alternate" } }),
      newOrder(shop, "#Fixture1"),
      newOrder(shop, "#Fixture2"),
      newOrder(outside, "#Fixture1"),
    ]);
    const batchId = randomUUID();
    const [first, replay] = await Promise.all([
      startBookingBatch(shop, operator, account.id, batchId),
      startBookingBatch(shop, operator, account.id, batchId),
    ]);
    assert.equal(first.length, 2);
    assert.deepEqual(first, replay);
    assert.match(first[0].bookingReference, /^PK-[0-9A-F]{16}$/);
    assert.notEqual(first[0].bookingReference, first[1].bookingReference);
    assert.equal(await db.courierBookingBatch.count({ where: { shop } }), 1);
    assert.deepEqual(await readyOrdersForBooking(shop), []);
    assert.deepEqual((await readyOrdersForBooking(outside)).map(({ id }) => id), [outsideOrder.id]);
    await assert.rejects(startBookingBatch(shop, operator, alternate.id, randomUUID()), /No unreserved ready orders/);
    await assert.rejects(startBookingBatch(shop, operator, alternate.id, batchId), /belongs to another account/);
    assert.deepEqual(await readBookingBatch(outside, batchId), []);
    assert.equal(await releaseBookingBatch(outside, operator, batchId), false);

    const shipment = { orderRef: order.id, trackingNumber: "PX-FIXTURE001", codMinor: 120000n, pieces: 1 };
    await assert.rejects(createShipment(shop, operator, alternate.id, shipment), /reserved for another courier account/);
    const csv = `order_ref,tracking_number,cod_minor,pieces\n${order.id},PX-FIXTURE001,120000,1`;
    const conflicting = `${csv}\n${order.id},PX-FIXTURE002,0,1`;
    assert.match(
      (await previewShipmentImport(shop, account.id, conflicting)).results.find((row) => row.status === "invalid")?.error ?? "",
      /one waybill per reserved order/,
    );
    const preview = await previewShipmentImport(shop, account.id, csv);
    assert.equal(preview.ready, 1);
    assert.equal((await importShipments(shop, operator, account.id, csv, preview.checksum)).created, 1);
    assert.equal((await importShipments(shop, operator, account.id, csv, preview.checksum)).duplicate, 1);
    assert.equal((await listOutstandingBookingBatches(shop))[0]._count.orders, 1);
    assert.deepEqual((await readBookingBatch(shop, batchId)).map((row) => row.orderId), [secondOrder.id]);
    const [event] = await db.shipmentEvent.findMany({ where: { shop } });
    assert.ok(event.sourceReference?.includes(first.find((row) => row.orderId === order.id)?.bookingReference ?? "missing"));

    assert.equal(await releaseBookingBatch(shop, operator, batchId), true);
    assert.equal(await releaseBookingBatch(shop, operator, batchId), false);
    assert.deepEqual(await listOutstandingBookingBatches(shop), []);
    assert.deepEqual((await readyOrdersForBooking(shop)).map(({ id }) => id), [secondOrder.id]);
    assert.equal((await db.courierBookingBatch.findUniqueOrThrow({ where: { shop_id: { shop, id: batchId } } })).releasedBy, operator);

    await db.merchantOrder.deleteMany({ where: { shop } });
    assert.equal(await db.courierBookingOrder.count({ where: { shop } }), 0);
  } finally {
    await db.merchantOrder.deleteMany({ where: { shop: { in: [shop, outside] } } });
    await db.courierAccount.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
