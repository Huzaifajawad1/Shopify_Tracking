import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres invoices: gapless numbers, idempotent issue, void reversal, statements and share links", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const ledger = await import("../app/services/ledger/ledger.server");
  const invoices = await import("../app/services/documents/invoices.server");
  const shares = await import("../app/services/documents/statement-share.server");
  const { karachiToday } = await import("../app/services/ledger/ledger");
  const suffix = randomUUID();
  const shop = `inv-${suffix}.myshopify.com`;
  const other = `inv-other-${suffix}.myshopify.com`;
  const actor = { shop, actorId: "staff-1" };
  const line = { description: "Widget", quantity: 2, unitPriceMinor: 10_000n, discountMinor: 0n, taxRateBp: 1800 };
  const input = (partyId: string) => ({ partyId, dueOn: null, notes: "", fbrInvoiceNumber: "", lines: [line] });

  try {
    const party = await ledger.createParty(actor, { kind: "CUSTOMER", displayName: "Ali Traders", phone: "0300 1234567", whatsappOptIn: false, supplierId: "", creditLimitMinor: null, notes: "" });
    const supplier = await ledger.createParty(actor, { kind: "SUPPLIER", displayName: "Supplier Co", phone: "", whatsappOptIn: false, supplierId: "", creditLimitMinor: null, notes: "" });
    await assert.rejects(invoices.createDraft(actor, input(supplier.id)), /not suppliers/);

    // 20 parallel issues: 20 distinct sequential numbers, one ledger entry each.
    const drafts = await Promise.all(Array.from({ length: 20 }, () => invoices.createDraft(actor, input(party.id))));
    const issued = await Promise.all(drafts.map((draft) => invoices.issueInvoice(actor, draft.id)));
    const year = Number(karachiToday().slice(0, 4));
    const expected = Array.from({ length: 20 }, (_, i) => `INV-${year}-${String(i + 1).padStart(4, "0")}`);
    assert.deepEqual(issued.map((row) => row.number).sort(), expected);
    assert.equal(await db.ledgerEntry.count({ where: { shop, sourceType: "INVOICE" } }), 20);
    // total = 2 x 100.00 = 200.00 + 18% = 236.00
    assert.equal(await ledger.partyBalance(db, shop, party.id), 20n * 23_600n);

    // Issue is idempotent, also under a race.
    const again = await Promise.all([invoices.issueInvoice(actor, drafts[0].id), invoices.issueInvoice(actor, drafts[0].id)]);
    assert.ok(again.every((row) => row.alreadyIssued));
    assert.equal(await db.ledgerEntry.count({ where: { shop, sourceType: "INVOICE" } }), 20);
    assert.equal((await db.invoiceCounter.findUnique({ where: { shop_year: { shop, year } } }))?.next, 21);

    // Issued invoices are immutable; drafts cannot be voided.
    await assert.rejects(invoices.updateDraft(actor, drafts[0].id, input(party.id)), /draft/);
    await assert.rejects(invoices.deleteDraft(actor, drafts[0].id), /draft/);
    const spare = await invoices.createDraft(actor, input(party.id));
    await assert.rejects(invoices.voidInvoice(actor, spare.id, "mistake"), /issued/);

    // Void posts one reversal, keeps the number, and the next issue continues the series without a gap.
    const first = drafts[0].id;
    await invoices.voidInvoice(actor, first, "Wrong customer");
    await invoices.voidInvoice(actor, first, "Wrong customer");
    const voided = await db.invoice.findUniqueOrThrow({ where: { shop_id: { shop, id: first } } });
    assert.equal(voided.status, "VOID");
    assert.ok(voided.number);
    assert.equal(await db.ledgerEntry.count({ where: { shop, sourceType: "REVERSAL", reversesEntryId: voided.ledgerEntryId } }), 1);
    assert.equal(await ledger.partyBalance(db, shop, party.id), 19n * 23_600n);
    await assert.rejects(invoices.issueInvoice(actor, first), /void/);
    assert.equal((await invoices.issueInvoice(actor, spare.id)).number, `INV-${year}-0021`);

    // Another shop cannot see or issue it.
    await assert.rejects(invoices.issueInvoice({ shop: other, actorId: "x" }, spare.id), /not found/);
    assert.equal(await invoices.invoicePdf(other, spare.id), null);
    const pdf = await invoices.invoicePdf(shop, spare.id);
    assert.equal(Buffer.from(pdf!.bytes.slice(0, 5)).toString("latin1"), "%PDF-");

    // Statement totals equal the ledger balance, in the PDF model and the shared view.
    const balance = await ledger.partyBalance(db, shop, party.id);
    const statement = await ledger.loadStatement(shop, party.id, null, null);
    assert.equal(statement!.closingMinor, balance);
    const statementPdf = await shares.loadStatementPdf(shop, party.id, null, null);
    assert.equal(Buffer.from(statementPdf!.bytes.slice(0, 5)).toString("latin1"), "%PDF-");

    // Share links: hashed, scoped, expiring, revocable, no phone.
    const now = new Date();
    const share = await shares.createStatementShare(actor, { partyId: party.id, from: null, to: null }, now);
    assert.match(share.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(share.expiresAt.getTime() - now.getTime(), 7 * 86_400_000);
    const stored = await db.statementShare.findMany({ where: { shop } });
    assert.equal(stored.length, 1);
    assert.ok(!JSON.stringify(stored).includes(share.token));
    const view = await shares.loadSharedStatement(share.token, now);
    assert.equal(view!.closingMinor, balance);
    assert.equal(view!.partyName, "Ali Traders");
    assert.ok(!JSON.stringify(view, (_, v) => (typeof v === "bigint" ? v.toString() : v)).includes("1234567"));
    assert.equal(await shares.loadSharedStatement(share.token, new Date(now.getTime() + 7 * 86_400_000 + 1)), null);
    assert.equal(await shares.loadSharedStatement("A".repeat(43), now), null);
    await assert.rejects(shares.createStatementShare(actor, { partyId: party.id, from: null, to: null, days: 31 }, now), /1 to 30/);
    await assert.rejects(shares.createStatementShare({ shop: other, actorId: "x" }, { partyId: party.id, from: null, to: null }, now), /not found/);
    assert.equal(await shares.revokeStatementShare(other, stored[0].id), false);
    assert.equal(await shares.revokeStatementShare(shop, stored[0].id), true);
    assert.equal(await shares.loadSharedStatement(share.token, now), null);
  } finally {
    await db.statementShare.deleteMany({ where: { shop } });
    await db.invoice.deleteMany({ where: { shop } });
    await db.invoiceCounter.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
