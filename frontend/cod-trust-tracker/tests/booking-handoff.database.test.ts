import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";

const testDatabaseUrl = process.env.OPERATIONS_TEST_DATABASE_URL;

test("courier worksheet and CSV preview isolate stores, validate split COD, and register once with evidence", {
  skip: !testDatabaseUrl ? "Run against a migrated disposable OPERATIONS_TEST_DATABASE_URL." : undefined,
}, async () => {
  process.env.DATABASE_URL = testDatabaseUrl;
  const { default: db } = await import("../app/db.server");
  const { createShipment, importShipments, previewShipmentImport, readyOrdersForBooking } = await import(
    "../app/services/logistics/shipments.server"
  );
  const id = randomUUID();
  const shop = `handoff-${id}.myshopify.com`;
  const otherShop = `other-handoff-${id}.myshopify.com`;
  const shopScope = { shop: { in: [shop, otherShop] } };
  const sourceUpdatedAt = new Date();
  const orderDate = new Date(sourceUpdatedAt.getTime() - 60_000);
  const orderFields = {
    shop, source: "shopify", currency: "PKR", paymentMethod: "COD", paymentStatus: "PENDING",
    totalMinor: 100_000n, readiness: "READY", orderDate, sourceUpdatedAt,
  };
  const makeOrder = (suffix: string, overrides: Partial<typeof orderFields> & {
    cancelledAt?: Date; fulfillmentStatus?: string;
  } = {}) => db.merchantOrder.create({ data: {
    ...orderFields, ...overrides, externalId: `gid://shopify/Order/${suffix}`, name: `#${suffix}`,
  } });
  const csvHeader = "order_ref,tracking_number,cod_minor,pieces";
  try {
    const [account, alternate, foreign] = await Promise.all([
      db.courierAccount.create({ data: { shop, provider: "TCS", label: "Pilot" } }),
      db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Alternate" } }),
      db.courierAccount.create({ data: { shop: otherShop, provider: "TCS", label: "Foreign" } }),
    ]);
    const [oldest, second, booked, cancelled, held, foreignOrder] = await Promise.all([
      makeOrder("101", { orderDate: new Date(orderDate.getTime() - 60_000) }),
      makeOrder("102", { fulfillmentStatus: "UNFULFILLED" }),
      makeOrder("103"),
      makeOrder("104", { cancelledAt: sourceUpdatedAt }),
      makeOrder("105", { readiness: "HOLD" }),
      makeOrder("106", { shop: otherShop }),
      makeOrder("107", { fulfillmentStatus: "FULFILLED" }),
    ]);
    await createShipment(shop, "operator", alternate.id, { orderRef: booked.id, trackingNumber: "OTHER-1", codMinor: 0n, pieces: 1 });
    assert.deepEqual((await readyOrdersForBooking(shop)).map(({ id }) => id), [oldest.id, second.id]);
    assert.deepEqual((await readyOrdersForBooking(otherShop)).map(({ id }) => id), [foreignOrder.id]);

    const mixed = [csvHeader,
      `${oldest.id},WAY-01,76000,1`,
      `${oldest.name},way-01,76000,1`,
      `${oldest.id},WAY-02,25000,1`,
      `${cancelled.id},WAY-03,0,1`,
      `${held.id},WAY-04,0,0`,
      `${foreignOrder.id},WAY-05,0,1`,
    ].join("\n");
    await assert.rejects(previewShipmentImport(shop, foreign.id, mixed), /active courier account/);
    const preview = await previewShipmentImport(shop, account.id, mixed);
    assert.equal(preview.ready, 1);
    assert.deepEqual(preview.results.map((row) => [row.row, row.status]), [
      [2, "ready"], [3, "duplicate"], [4, "invalid"], [5, "invalid"], [6, "invalid"], [7, "invalid"],
    ]);
    assert.match(preview.results[2].status === "invalid" ? preview.results[2].error : "", /cannot exceed/);
    assert.match(preview.results[3].status === "invalid" ? preview.results[3].error : "", /cancelled/);
    assert.match(preview.results[4].status === "invalid" ? preview.results[4].error : "", /piece count/);
    assert.match(preview.results[5].status === "invalid" ? preview.results[5].error : "", /from this store/);
    await assert.rejects(importShipments(shop, "operator", account.id, mixed, preview.checksum), /Row 4.*cannot exceed/);
    assert.equal(await db.shipment.count({ where: { shop, accountId: account.id } }), 0);

    const valid = [csvHeader,
      `${oldest.id},WAY-01,76000,1`,
      `${oldest.name},way-01,76000,1`,
      `${oldest.id},WAY-02,24000,1`,
      `${second.id},WAY-06,100000,1`,
    ].join("\n");
    const ready = await previewShipmentImport(shop, account.id, valid);
    assert.equal(ready.ready, 3);
    assert.equal(ready.checksum, createHash("sha256").update(valid).digest("hex"));
    assert.equal(await db.shipment.count({ where: { shop, accountId: account.id } }), 0);
    assert.throws(() => importShipments(shop, "operator", account.id, `${valid}\n`, ready.checksum), /file changed/);

    await db.merchantOrder.update({ where: { id: second.id }, data: { cancelledAt: new Date() } });
    await assert.rejects(importShipments(shop, "operator", account.id, valid, ready.checksum), /Row 5.*cancelled/);
    assert.equal(await db.shipment.count({ where: { shop, accountId: account.id } }), 0);

    await db.merchantOrder.update({ where: { id: second.id }, data: { cancelledAt: null } });
    const concurrent = await Promise.all([
      importShipments(shop, "operator", account.id, valid, ready.checksum),
      importShipments(shop, "operator", account.id, valid, ready.checksum),
    ]);
    assert.deepEqual(concurrent.sort((left, right) => right.created - left.created), [
      { created: 3, duplicate: 1 }, { created: 0, duplicate: 4 },
    ]);
    const evidence = await db.shipmentEvent.findMany({
      where: { shop, accountId: account.id }, orderBy: { sourceReference: "asc" },
      select: { source: true, sourceReference: true, actorId: true, evidenceChecksum: true },
    });
    assert.deepEqual(evidence, [2, 4, 5].map((row) => ({
      source: "CSV", sourceReference: `Row ${row}`, actorId: "operator", evidenceChecksum: ready.checksum,
    })));
    assert.deepEqual(await readyOrdersForBooking(shop), []);
  } finally {
    await db.merchantOrder.deleteMany({ where: shopScope });
    await db.courierAccount.deleteMany({ where: shopScope });
    await db.$disconnect();
  }
});
