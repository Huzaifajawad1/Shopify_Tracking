import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("a review attempt adopts the courier's existing booking and stays in review when the lookup is unclear", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { CourierRequestError } = await import("../app/services/couriers/http.server");
  const { resolveReviewAttempt } = await import("../app/services/couriers/booking.server");
  const run = randomUUID();
  const shop = `lookup-${run}.myshopify.com`;
  const actor = "operator";
  const now = new Date();
  let number = 5000;
  const newOrder = () => db.merchantOrder.create({ data: {
    shop, externalId: `gid://shopify/Order/${++number}`, name: `#${number}`, city: "Karachi", source: "SHOPIFY", currency: "PKR",
    totalMinor: 125099n, orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING", readiness: "READY",
  } });
  try {
    const account = await db.courierAccount.create({ data: {
      shop, provider: "LEOPARDS", label: "Fixture", connectionStatus: "VERIFIED", tokenCiphertext: "unused",
    } });
    const review = async (orderId: string) => (await db.courierBookingAttempt.create({ data: {
      shop, accountId: account.id, orderId, idempotencyKey: randomUUID(), requestChecksum: "x", state: "REVIEW", createdBy: actor,
    } })).id;
    const asked: string[] = [];
    let answer: () => Promise<{ trackingNumber: string } | null> = async () => null;
    const deps = { connectorFor: () => ({
      provider: "LEOPARDS" as const, checkConnection: async () => undefined,
      findBookingByReference: async (reference: string) => { asked.push(reference); return answer(); },
    }) };

    // The courier already holds a booking: it is adopted, not booked again.
    const found = await newOrder();
    const foundAttempt = await review(found.id);
    answer = async () => ({ trackingNumber: "KI0000000042" });
    assert.match(await resolveReviewAttempt(shop, actor, foundAttempt, "", deps), /already had this order/);
    assert.deepEqual(asked, [found.name]);
    assert.equal((await db.courierBookingAttempt.findUniqueOrThrow({ where: { id: foundAttempt } })).state, "BOOKED");
    assert.equal(await db.shipment.count({ where: { shop, orderId: found.id, trackingNumber: "KI0000000042" } }), 1);

    // An unclear answer keeps the attempt in review and says so.
    const unclear = await newOrder();
    const unclearAttempt = await review(unclear.id);
    answer = async () => { throw new CourierRequestError("Leopards gave an unclear answer to the order lookup (no data list).", { ambiguous: true }); };
    await assert.rejects(resolveReviewAttempt(shop, actor, unclearAttempt, "", deps), /could not confirm.*stays in review/s);
    assert.equal((await db.courierBookingAttempt.findUniqueOrThrow({ where: { id: unclearAttempt } })).state, "REVIEW");
    answer = async () => { throw new Error("socket closed"); };
    await assert.rejects(resolveReviewAttempt(shop, actor, unclearAttempt, "", deps), /stays in review/);

    // A clear "no booking" releases the order as before; a typed tracking number skips the lookup.
    answer = async () => null;
    assert.match(await resolveReviewAttempt(shop, actor, unclearAttempt, "", deps), /released/);
    assert.equal((await db.courierBookingAttempt.findUniqueOrThrow({ where: { id: unclearAttempt } })).state, "FAILED");
    const typed = await newOrder();
    const typedAttempt = await review(typed.id);
    const before = asked.length;
    assert.match(await resolveReviewAttempt(shop, actor, typedAttempt, "portal-1", deps), /recorded/);
    assert.equal(asked.length, before);
  } finally {
    await db.courierBookingAttempt.deleteMany({ where: { shop } });
    await db.shipment.deleteMany({ where: { shop } });
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.courierAccount.deleteMany({ where: { shop } });
  }
});

test("rate card freight check uses booking-preference weight, city tables, COD fee and tolerance", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { confirmInvoiceImport, loadInvoiceDetail } = await import("../app/services/courier-invoices.server");
  const { saveRateCard, loadRateCard } = await import("../app/services/courier-invoices-rate-card.server");
  const run = randomUUID();
  const shop = `rates-${run}.myshopify.com`;
  const other = `rates-other-${run}.myshopify.com`;
  const actor = { shop, actorId: "staff" };
  const now = new Date("2026-11-10");
  try {
    const account = await db.courierAccount.create({ data: {
      shop, provider: "LEOPARDS", label: "Rates", settings: { originCity: "Lahore", defaultWeightGrams: 400 },
    } });
    const mk = async (name: string, city: string, tracking: string, weightGrams: number | null) => {
      const order = await db.merchantOrder.create({ data: {
        shop, externalId: `o-${run}-${name}`, name, city, source: "SHOPIFY", currency: "PKR", totalMinor: 100000n,
        paymentMethod: "COD", paymentStatus: "PENDING", orderDate: now, sourceUpdatedAt: now,
      } });
      await db.shipment.create({ data: {
        shop, orderId: order.id, provider: "LEOPARDS", accountId: account.id, trackingNumber: tracking, status: "DELIVERED",
        statusAt: now, codMinor: 100000n, currency: "PKR",
      } });
      if (weightGrams) await db.bookingPreference.create({ data: { shop, orderId: order.id, weightGrams, updatedBy: "t" } });
    };
    await mk("#R1", "Lahore", "CN-A", null);   // same city, default weight 400 g -> 500 slab
    await mk("#R2", "Karachi", "CN-B", 1200);  // other city, preference 1200 g -> 2000 slab
    await mk("#R3", "Karachi", "CN-C", 9000);  // heavier than every slab -> unchecked
    const form = {
      accountId: account.id, all: "", sameCity: "500 = 100\n1000 = 150", otherCity: "500 = 200\n2000 = 400",
      codFeePercent: "1", codFeeMinRupees: "20", fuelPercent: "10", toleranceRupees: "",
    };
    await assert.rejects(saveRateCard(actor, { ...form, accountId: randomUUID() }), /courier account/);
    await assert.rejects(saveRateCard({ shop: other, actorId: "x" }, form), /courier account/);
    await assert.rejects(saveRateCard(actor, { ...form, sameCity: "", otherCity: "" }), /at least one/);
    await saveRateCard(actor, form);
    await saveRateCard(actor, form); // a second save replaces the slabs
    const card = await loadRateCard(shop, account.id);
    assert.equal(card?.slabs.length, 4);
    assert.equal(card?.toleranceMinor, 1000n);
    assert.equal(await loadRateCard(other, account.id), null);

    // A1: freight 100 + COD fee max(1% of 1000 = 10, min 20) = 20 + fuel 10% of 100 = 10 -> Rs 130 expected, charged Rs 135 (inside tolerance).
    // B: freight 400 + COD fee 20 (1% = 10 < 20) + fuel 40 -> Rs 460 expected, charged Rs 480 (flagged).
    const csv = "cn,cod,fee,gst\nCN-A,1000.00,135.00,0\nCN-B,1000.00,480.00,0\nCN-C,1000.00,100.00,0\n";
    const invoice = {
      accountId: account.id, invoiceNumber: "R-1", periodStart: "2026-11-01", periodEnd: "2026-11-15", currency: "PKR",
      header: { grossCodMinor: "3000", deliveryChargesMinor: "715", returnChargesMinor: "0", taxMinor: "0", otherDeductionsMinor: "0", netPayableMinor: "2285" },
    };
    const { previewInvoiceImport } = await import("../app/services/courier-invoices.server");
    const preview = await previewInvoiceImport(actor, invoice, csv);
    const { invoiceId } = await confirmInvoiceImport(actor, invoice, csv, preview.checksum);
    const detail = await loadInvoiceDetail(shop, invoiceId);
    assert.ok(detail?.freightTotals);
    const byTracking = new Map(detail.lines.map((line) => [line.trackingNumber, line.freight]));
    assert.equal(byTracking.get("CN-A")?.status, "OK");
    assert.equal(byTracking.get("CN-A")?.expectedMinor, "13000");
    assert.equal(byTracking.get("CN-A")?.weightSource, "account default weight");
    assert.equal(byTracking.get("CN-B")?.status, "OVERCHARGED");
    assert.equal(byTracking.get("CN-B")?.expectedMinor, "46000");
    assert.equal(byTracking.get("CN-B")?.differenceMinor, "2000");
    assert.equal(byTracking.get("CN-B")?.weightSource, "booking preference");
    assert.equal(byTracking.get("CN-C")?.status, "UNCHECKED");
    assert.deepEqual(detail.freightTotals, {
      checkedLines: 2, uncheckedLines: 1, flaggedLines: 1, expectedMinor: "59000", chargedMinor: "61500", differenceMinor: "2500", toleranceMinor: "1000",
    });
    assert.equal((await loadInvoiceDetail(other, invoiceId)), null);

    const bare = await db.courierAccount.create({ data: { shop, provider: "LEOPARDS", label: "No card" } });
    const { freightCheckForInvoice } = await import("../app/services/courier-invoices-rate-card.server");
    assert.equal(await freightCheckForInvoice(shop, bare.id, "PKR", []), null);
  } finally {
    await db.courierInvoice.deleteMany({ where: { shop } });
    await db.courierRateCard.deleteMany({ where: { shop } });
    await db.bookingPreference.deleteMany({ where: { shop } });
    await db.shipment.deleteMany({ where: { shop } });
    await db.merchantOrder.deleteMany({ where: { shop } });
    await db.courierAccount.deleteMany({ where: { shop } });
  }
});
