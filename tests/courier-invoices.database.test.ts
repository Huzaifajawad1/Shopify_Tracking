import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres imports courier invoices idempotently and tracks payment status", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { confirmInvoiceImport, loadInvoiceDetail, loadInvoiceList, postInvoice, previewInvoiceImport, recordInvoicePayment, setInvoiceDispute, updateDraftHeader } =
    await import("../app/services/courier-invoices.server");
  const suffix = randomUUID();
  const shop = `invoices-${suffix}.myshopify.com`;
  const other = `invoices-other-${suffix}.myshopify.com`;
  const actor = { shop, actorId: "staff-1" };
  try {
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Invoice account" } });
    const order = await db.merchantOrder.create({ data: {
      shop, externalId: `o-${suffix}`, name: "#INV-1", source: "SHOPIFY", currency: "PKR", totalMinor: 150000n,
      paymentMethod: "COD", paymentStatus: "PENDING", orderDate: new Date("2026-11-10"), sourceUpdatedAt: new Date("2026-11-10"),
    } });
    for (const [tracking, cod] of [["CN-1", 150000n], ["CN-3", 5000n]] as const) {
      await db.shipment.create({ data: {
        shop, orderId: order.id, provider: account.provider, accountId: account.id, trackingNumber: tracking,
        status: "DELIVERED", statusAt: new Date("2026-11-10"), codMinor: cod, currency: "PKR",
      } });
    }
    const csv = "cn,cod,fee,gst\nCN-1,1500.00,150.00,24.00\nCN-2,200.00,0,0\n";
    const form = {
      accountId: account.id, invoiceNumber: "INV-100", periodStart: "2026-11-01", periodEnd: "2026-11-15", currency: "PKR",
      header: { grossCodMinor: "1700", deliveryChargesMinor: "150", returnChargesMinor: "0", taxMinor: "24", otherDeductionsMinor: "0", netPayableMinor: "1526" },
    };
    const preview = await previewInvoiceImport(actor, form, csv);
    assert.equal(preview.reconciliation.balanced, true);
    assert.equal(preview.counts.UNMATCHED, 1);
    await assert.rejects(confirmInvoiceImport(actor, form, csv, "0".repeat(64)), /changed since the preview/);
    const [first, second] = await Promise.all([
      confirmInvoiceImport(actor, form, csv, preview.checksum), confirmInvoiceImport(actor, form, csv, preview.checksum),
    ]);
    assert.equal(first.invoiceId, second.invoiceId);
    assert.deepEqual([first.created, second.created].sort(), [false, true]);
    assert.equal(await db.courierInvoiceLine.count({ where: { shop } }), 2);
    await assert.rejects(confirmInvoiceImport(actor, { ...form, header: { ...form.header, otherDeductionsMinor: "1" } }, csv,
      (await previewInvoiceImport(actor, { ...form, header: { ...form.header, otherDeductionsMinor: "1" } }, csv)).checksum), /different details/);
    await assert.rejects(previewInvoiceImport({ shop: other, actorId: "x" }, form, csv), /account in this store/);

    const id = first.invoiceId;
    assert.equal((await loadInvoiceDetail(shop, id))?.status, "POSTED");
    assert.equal((await loadInvoiceDetail(other, id)), null);
    assert.equal((await loadInvoiceDetail(shop, id))?.notInvoiced[0]?.trackingNumber, "CN-3");
    await assert.rejects(recordInvoicePayment(actor, { invoiceId: id, paidOn: "2026-11-20", amount: "20000", reference: "R0", bankTransactionId: null }), /overpay/);
    const pay = { invoiceId: id, paidOn: "2026-11-20", amount: "500", reference: "R1", bankTransactionId: null };
    await recordInvoicePayment(actor, pay);
    assert.equal((await recordInvoicePayment(actor, pay)).created, false);
    assert.equal((await loadInvoiceDetail(shop, id))?.status, "PARTIALLY_PAID");
    await setInvoiceDispute(actor, id, true, "Short paid");
    assert.equal((await loadInvoiceDetail(shop, id))?.status, "DISPUTED");
    await setInvoiceDispute(actor, id, false, "Resolved");
    await recordInvoicePayment(actor, { ...pay, amount: "1026", reference: "R2" });
    const paid = await loadInvoiceDetail(shop, id);
    assert.equal(paid?.status, "PAID");
    assert.equal(paid?.outstandingMinor, "0");
    await assert.rejects(recordInvoicePayment(actor, { ...pay, amount: "0.01", reference: "R3" }), /overpay/);
    assert.equal((await loadInvoiceList(shop)).outstanding.length, 0);

    // Unbalanced header stays DRAFT with an explicit difference, then can be corrected and posted.
    const csv2 = "cn,cod\nCN-3,50\n";
    const bad = { ...form, invoiceNumber: "INV-101", header: { ...form.header, grossCodMinor: "60", netPayableMinor: "36" } };
    const draft = await confirmInvoiceImport(actor, bad, csv2, (await previewInvoiceImport(actor, bad, csv2)).checksum);
    assert.equal(draft.status, "DRAFT");
    await assert.rejects(postInvoice(actor, draft.invoiceId), /differ/);
    await updateDraftHeader(actor, draft.invoiceId, { ...bad.header, grossCodMinor: "50", deliveryChargesMinor: "0", taxMinor: "0", netPayableMinor: "50" });
    await postInvoice(actor, draft.invoiceId);
    assert.equal((await loadInvoiceDetail(shop, draft.invoiceId))?.status, "POSTED");
  } finally {
    await db.courierInvoice.deleteMany({ where: { shop: { in: [shop, other] } } });
    await db.financeAudit.deleteMany({ where: { shop: { in: [shop, other] } } });
    await db.merchantOrder.deleteMany({ where: { shop: { in: [shop, other] } } });
    await db.courierAccount.deleteMany({ where: { shop: { in: [shop, other] } } });
  }
});
