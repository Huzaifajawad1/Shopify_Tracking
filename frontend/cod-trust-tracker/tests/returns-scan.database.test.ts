import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("warehouse scan accepts failed deliveries, manual open does not, and a later delivery blocks the return for review", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { scanReturnIn } = await import("../app/services/dispatch/returns-scan.server");
  const { openReturn, inspectReturn, closeReturn, markCourierConflicts } = await import("../app/services/logistics/returns.server");
  const { recordShipmentStatus } = await import("../app/services/logistics/shipments.server");
  const run = randomUUID();
  const shop = `returns-scan-${run}.myshopify.com`;
  const now = new Date(Date.now() - 60_000);
  const later = new Date();
  let counter = 0;
  const parcel = async (accountId: string, tracking: string, status: string) => {
    const created = await db.merchantOrder.create({
      data: {
        shop, externalId: `gid://shopify/Order/${++counter}${Math.floor(Math.random() * 1e9)}`, name: `#${counter}`, city: "Karachi", source: "SHOPIFY",
        currency: "PKR", totalMinor: 120000n, orderDate: now, sourceUpdatedAt: now,
        paymentMethod: "COD", paymentStatus: "PENDING", readiness: "READY", fulfillmentStatus: "UNFULFILLED",
      },
    });
    return db.shipment.create({
      data: { shop, orderId: created.id, provider: "POSTEX", accountId, trackingNumber: tracking, status, statusAt: now, codMinor: 120000n, currency: "PKR", pieces: 2 },
    });
  };
  try {
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "A" } });
    const failed = await parcel(account.id, "RS-FAILED", "DELIVERY_FAILED");
    const delivered = await parcel(account.id, "RS-DELIVERED", "DELIVERED");
    const manual = await parcel(account.id, "RS-MANUAL", "DELIVERY_FAILED");
    const reattempt = await parcel(account.id, "RS-REATTEMPT", "DELIVERY_FAILED");

    // A manual (non-scan) open still needs the courier to mark the parcel returning.
    await assert.rejects(openReturn(shop, "u", manual.id, "", "Failed delivery", 2), /once the courier is returning/);
    assert.equal(await db.returnIntake.count({ where: { shop, shipmentId: manual.id } }), 0);

    // A delivered parcel is still refused by the scan.
    const refused = await scanReturnIn(shop, "u", account.id, "RS-DELIVERED");
    assert.equal(refused.state, "not_returning");
    assert.equal(await db.returnIntake.count({ where: { shop, shipmentId: delivered.id } }), 0);

    // A failed delivery in hand is received, and the shipment status stays the courier's.
    const first = await scanReturnIn(shop, "u", account.id, "RS-FAILED");
    assert.equal(first.state, "received");
    assert.match(first.message, /status is unchanged/);
    const intake = await db.returnIntake.findFirstOrThrow({ where: { shop, shipmentId: failed.id } });
    assert.equal(intake.kind, "RETURN_TO_ORIGIN");
    assert.equal(intake.status, "RECEIVED");
    assert.equal(intake.receivedPieces, 2);
    assert.equal((await db.shipment.findFirstOrThrow({ where: { id: failed.id } })).status, "DELIVERY_FAILED");

    // A repeat scan is idempotent.
    assert.equal((await scanReturnIn(shop, "u", account.id, "RS-FAILED")).state, "already_received");
    assert.equal(await db.returnIntake.count({ where: { shop, shipmentId: failed.id } }), 1);

    // The courier later reports delivery. The received parcel can no longer be inspected or closed.
    await recordShipmentStatus(shop, "u", failed.id, "DELIVERY_FAILED", "DELIVERED", later, "");
    assert.equal((await db.shipment.findFirstOrThrow({ where: { id: failed.id } })).status, "DELIVERED");
    await assert.rejects(inspectReturn(shop, "u", intake.id, "Boxed, intact"), /Resolve it with the courier/);
    assert.equal((await db.returnIntake.findFirstOrThrow({ where: { id: intake.id } })).status, "RECEIVED");
    // Even an intake that was already inspected cannot be closed normally while the courier says delivered.
    await db.returnIntake.update({ where: { id: intake.id }, data: { status: "INSPECTED", inspection: "Boxed, intact" } });
    await assert.rejects(closeReturn(shop, "u", intake.id, "RESTOCKED"), /Resolve it with the courier/);
    assert.equal((await db.returnIntake.findFirstOrThrow({ where: { id: intake.id } })).status, "INSPECTED");

    // The loader's data carries the review flag for the conflicted intake only.
    const listed = markCourierConflicts(await db.returnIntake.findMany({
      where: { shop }, select: { id: true, kind: true, status: true, shipment: { select: { status: true } } },
    }));
    assert.equal(listed.find((row) => row.id === intake.id)?.courierConflict, "DELIVERED");

    // Resolution needs the operations permission and a note.
    await assert.rejects(closeReturn(shop, "u", intake.id, "", "Ticket 1", false), /Resolve it with the courier/);
    await assert.rejects(closeReturn(shop, "u", intake.id, "", "Ticket 1", false, { resolveConflict: false }), /Resolve it with the courier/);
    await assert.rejects(closeReturn(shop, "u", intake.id, "", "  ", false, { resolveConflict: true }), /complaint or ticket/);
    assert.equal((await db.returnIntake.findFirstOrThrow({ where: { id: intake.id } })).status, "INSPECTED");
    assert.equal(await closeReturn(shop, "u", intake.id, "", "Leopards ticket 5521", false, { resolveConflict: true }), "Courier conflict resolved and the return closed.");
    const closed = await db.returnIntake.findFirstOrThrow({ where: { id: intake.id } });
    assert.equal(closed.status, "CLOSED");
    assert.equal(closed.disposition, "COURIER_CONFLICT");
    assert.equal(closed.dispositionEvidence, "Courier conflict resolved: Leopards ticket 5521");
    assert.equal(await closeReturn(shop, "u", intake.id, "", "Leopards ticket 5521", false, { resolveConflict: true }), "Return already closed.");
    assert.equal(markCourierConflicts([{ kind: "RETURN_TO_ORIGIN", status: "EXPECTED", shipment: { status: "DELIVERED" } }])[0].courierConflict, null);

    // A reattempt request after the scan is a conflict too, and it clears when the courier returns the parcel.
    assert.equal((await scanReturnIn(shop, "u", account.id, "RS-REATTEMPT")).state, "received");
    const reattemptIntake = await db.returnIntake.findFirstOrThrow({ where: { shop, shipmentId: reattempt.id } });
    await recordShipmentStatus(shop, "u", reattempt.id, "DELIVERY_FAILED", "REATTEMPT_REQUESTED", later, "Buyer asked again");
    await assert.rejects(inspectReturn(shop, "u", reattemptIntake.id, "Boxed, intact"), /Resolve it with the courier/);
    await recordShipmentStatus(shop, "u", reattempt.id, "REATTEMPT_REQUESTED", "RETURN_IN_TRANSIT", new Date(later.getTime() + 1000), "");
    assert.equal(await inspectReturn(shop, "u", reattemptIntake.id, "Boxed, intact"), "Inspection recorded.");
  } finally {
    await db.returnIntake.deleteMany({ where: { shop } });
    await db.shipmentEvent.deleteMany({ where: { shop } });
    await db.shipment.deleteMany({ where: { shop } });
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.courierAccount.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
