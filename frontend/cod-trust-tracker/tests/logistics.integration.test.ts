import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

const testDatabaseUrl = process.env.OPERATIONS_TEST_DATABASE_URL;

test("courier data stays store- and account-scoped through dispatch, delivery and return intake", {
  skip: !testDatabaseUrl ? "Run against a migrated disposable OPERATIONS_TEST_DATABASE_URL." : undefined,
}, async () => {
  process.env.DATABASE_URL = testDatabaseUrl;
  const { default: db } = await import("../app/db.server");
  const {
    createShipment, dispatchShipments, importShipments, importTrackingEvents, recordShipmentStatus, shipmentById,
  } = await import("../app/services/logistics/shipments.server");
  const { openReturn, receiveReturn, getReturnInspectionLines, inspectReturn, closeReturn } = await import("../app/services/logistics/returns.server");
  const { getPickChecklist, recordPickCheck } = await import("../app/services/logistics/picking.server");
  const testId = randomUUID();
  const shop = `test-${testId}.myshopify.com`;
  const other = `other-${testId}.myshopify.com`;
  const shops = [shop, other];
  try {
    const [account, otherAccount] = await Promise.all(shops.map((shop) => db.courierAccount.create({
      data: { shop, provider: "TCS", label: "Merchant account" },
    })));
    const now = new Date();
    const initialOrderDate = new Date(now.getTime() - 60_000);
    const [order, otherOrder] = await Promise.all(shops.map((shop) => db.merchantOrder.create({
      data: {
        shop, externalId: "gid://shopify/Order/1234", name: "#1234", source: "SHOPIFY", currency: "PKR",
        totalMinor: 120000n, paymentMethod: "COD", paymentStatus: "PENDING", readiness: "READY",
        orderDate: initialOrderDate, sourceUpdatedAt: now,
      },
    })));
    const input = { orderRef: order.id, trackingNumber: "CX-12345", pieces: 2, codMinor: 120000n };
    await assert.rejects(createShipment(shop, "operator", otherAccount.id, input), /active courier account/);
    await assert.rejects(createShipment(shop, "operator", account.id, { ...input, orderRef: otherOrder.id }), /order ID/);

    const writes = await Promise.all([
      createShipment(shop, "operator", account.id, input),
      createShipment(shop, "operator", account.id, input),
    ]);
    assert.deepEqual(writes.sort(), [false, true]);
    const [shipment] = await db.shipment.findMany({ where: { shop, accountId: account.id } });
    await assert.rejects(shipmentById(other, shipment.id), /shipment from this store/);
    await assert.rejects(dispatchShipments(other, "packer", otherAccount.id, [shipment.id]), /same account/);
    await assert.rejects(createShipment(shop, "operator", account.id, {
      ...input, trackingNumber: "CX-12346", pieces: 1, codMinor: 1n,
    }), /cannot exceed/);

    const duplicateImport = "order_ref,tracking_number,cod_minor,pieces\n#1234,CX-12345,120000,2";
    assert.deepEqual(await importShipments(shop, "operator", account.id, duplicateImport), { created: 0, duplicate: 1 });

    const line = await db.merchantOrderLine.create({ data: {
      orderId: order.id, externalId: "gid://shopify/LineItem/234", title: "Test item", sku: "DEMO-1",
      quantity: 2, currentQuantity: 2, unitPriceMinor: 60000n,
    } });
    await assert.rejects(getPickChecklist(other, shipment.id), /unavailable for this store/);
    const checklist = await getPickChecklist(shop, shipment.id);
    const counts = new FormData();
    counts.set(`picked:${line.id}`, "1");
    await assert.rejects(recordPickCheck(shop, "warehouse", shipment.id, checklist.checklistHash, counts), /exact picked quantity/);
    counts.set(`picked:${line.id}`, "2");
    assert.equal(await recordPickCheck(shop, "warehouse", shipment.id, checklist.checklistHash, counts), "Picked quantities verified.");
    assert.equal(await recordPickCheck(shop, "warehouse", shipment.id, checklist.checklistHash, counts), "This checklist is already verified.");
    await db.merchantOrderLine.update({ where: { id: line.id }, data: { currentQuantity: 1 } });
    await assert.rejects(recordPickCheck(shop, "warehouse", shipment.id, checklist.checklistHash, counts), /quantities changed/);

    await db.merchantOrder.update({ where: { id: order.id }, data: { readiness: "HOLD" } });
    await assert.rejects(dispatchShipments(shop, "warehouse", account.id, [shipment.id]), /must be ready/);
    await db.merchantOrder.update({ where: { id: order.id }, data: { readiness: "READY" } });
    assert.equal(await dispatchShipments(shop, "warehouse", account.id, [shipment.id]), 1);
    assert.equal(await dispatchShipments(shop, "warehouse", account.id, [shipment.id]), 0);
    await recordShipmentStatus(shop, "support", shipment.id, "DISPATCHED", "DELIVERY_FAILED", new Date(), "Buyer unavailable");
    await recordShipmentStatus(shop, "support", shipment.id, "DELIVERY_FAILED", "REATTEMPT_REQUESTED", new Date(), "Carrier ticket 12");
    const eventTime = new Date().toISOString();
    const csv = `tracking_number,status,occurred_at,reference\nCX-12345,RETURNED,${eventTime},EVENT-1`;
    assert.deepEqual(await importTrackingEvents(shop, "operator", account.id, csv), { applied: 1, recorded: 0, duplicate: 0 });
    assert.deepEqual(await importTrackingEvents(shop, "operator", account.id, csv), { applied: 0, recorded: 0, duplicate: 1 });
    await assert.rejects(importTrackingEvents(shop, "operator", account.id, csv.replace("RETURNED", "DELIVERED")), /previously imported/);
    assert.equal((await shipmentById(shop, shipment.id)).status, "RETURNED");

    await openReturn(shop, "support", shipment.id, "", "Failed delivery", 2);
    const [intake] = await db.returnIntake.findMany({ where: { shop, shipmentId: shipment.id } });
    await assert.rejects(closeReturn(shop, "warehouse", intake.id, "RESTOCKED"), /Inspect the parcel/);
    await assert.rejects(receiveReturn(other, "warehouse", account.id, "CX-12345", 2), /No registered return/);
    await receiveReturn(shop, "warehouse", account.id, "CX-12345", 2);
    assert.equal(await receiveReturn(shop, "warehouse", account.id, "CX-12345", 2), "This return was already received.");
    const inspection = new FormData();
    const restockField = `item:restock:${line.externalId}`;
    const quarantineField = `item:quarantine:${line.externalId}`;
    inspection.set(restockField, "2");
    inspection.set(quarantineField, "1");
    assert.equal(await getReturnInspectionLines(other, intake.id), null);
    assert.equal((await getReturnInspectionLines(shop, intake.id))?.[0].remaining, 2);
    await assert.rejects(inspectReturn(other, "warehouse", intake.id, "Mixed condition", inspection), /from this store/);
    await assert.rejects(inspectReturn(shop, "warehouse", intake.id, "Mixed condition", inspection), /exceeds the remaining/);
    inspection.set(restockField, "1");
    assert.equal(await inspectReturn(shop, "warehouse", intake.id, "Mixed condition", inspection), "Inspection recorded.");
    assert.equal(await inspectReturn(shop, "warehouse", intake.id, "Mixed condition", inspection), "This inspection is already recorded.");
    inspection.set(quarantineField, "0");
    await assert.rejects(inspectReturn(shop, "warehouse", intake.id, "Mixed condition", inspection), /different item inspection/);
    await assert.rejects(closeReturn(shop, "warehouse", intake.id, ""), /Confirm the item dispositions/);
    const evidence = "Shopify stock adjustment #14 and quarantine shelf Q-1";
    await closeReturn(shop, "lead", intake.id, "RESTOCKED", evidence, true);
    assert.equal(await closeReturn(shop, "lead", intake.id, "", evidence, true), "Return already closed.");
    const close = await db.returnIntake.findUniqueOrThrow({ where: { id: intake.id }, include: { inspectedItems: true } });
    assert.deepEqual([close.status, close.disposition, close.dispositionEvidence, close.inspectedBy, close.closedBy],
      ["CLOSED", "MIXED", evidence, "warehouse", "lead"]);
    assert.deepEqual(close.inspectedItems.map((item) => [item.title, item.sku, item.restock, item.quarantine, item.dispose]),
      [["Test item", "DEMO-1", 1, 1, 0]]);
    assert.equal((await db.merchantOrder.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus, "PENDING");
    assert.equal(await db.courierPaymentObservation.count({ where: { shop } }), 0);

    await createShipment(shop, "operator", account.id, {
      ...input, trackingNumber: "CX-12347", pieces: 2, codMinor: 0n,
    });
    const delivered = await db.shipment.findUniqueOrThrow({
      where: { shop_accountId_trackingNumber: { shop, accountId: account.id, trackingNumber: "CX-12347" } },
    });
    await recordShipmentStatus(shop, "support", delivered.id, "BOOKED", "DELIVERED", new Date(), "Carrier portal");
    await assert.rejects(openReturn(shop, "support", delivered.id, "", "Customer changed size", 1), /reverse shipment tracking number/);
    await assert.rejects(openReturn(shop, "support", delivered.id, "CX-12347", "Customer changed size", 1), /reverse shipment tracking number/);
    await openReturn(shop, "support", delivered.id, "CX-RET01", "Customer changed size", 1);
    await openReturn(shop, "support", delivered.id, "CX-RET02", "Second parcel", 1);
    await receiveReturn(shop, "warehouse", account.id, "CX-RET01", 1);
    await receiveReturn(shop, "warehouse", account.id, "CX-RET02", 1);
    const customerReturns = await db.returnIntake.findMany({ where: { shop, shipmentId: delivered.id }, orderBy: { reference: "asc" } });
    assert.deepEqual(customerReturns.map((intake) => intake.kind), ["CUSTOMER_RETURN", "CUSTOMER_RETURN"]);
    const allItems = new FormData();
    allItems.set(restockField, "2");
    const attempts = await Promise.allSettled(customerReturns.map((intake) =>
      inspectReturn(shop, "warehouse", intake.id, "Items counted", allItems),
    ));
    const incomplete = attempts.findIndex((attempt) => attempt.status === "rejected");
    assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
    const denied = attempts[incomplete];
    assert.ok(denied.status === "rejected" && /exceeds the remaining/.test(denied.reason.message));
    const emptyParcel = new FormData();
    emptyParcel.set("noOrderItems", "yes");
    await inspectReturn(shop, "warehouse", customerReturns[incomplete].id, "Empty duplicate shipment carton", emptyParcel);
    await closeReturn(shop, "warehouse", customerReturns[incomplete].id, "", "Empty carton discarded after logging", true);
    assert.equal((await db.returnIntake.findUniqueOrThrow({ where: { id: customerReturns[incomplete].id } })).disposition, "NO_ORDER_ITEMS");
    assert.equal((await shipmentById(shop, delivered.id)).status, "DELIVERED");
    await db.merchantOrderLine.delete({ where: { id: line.id } });
    assert.equal(await db.returnItemInspection.count({ where: { shop } }), 2);
    await db.merchantOrder.delete({ where: { id: order.id } });
    assert.equal(await db.returnItemInspection.count({ where: { shop } }), 0);
  } finally {
    await db.merchantOrder.deleteMany({ where: { shop: { in: shops } } });
    await db.courierAccount.deleteMany({ where: { shop: { in: shops } } });
    await db.$disconnect();
  }
});
