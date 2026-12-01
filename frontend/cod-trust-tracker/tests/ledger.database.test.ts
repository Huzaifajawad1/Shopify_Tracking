import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres khata is append-only, idempotent, store-scoped and links cash and sources", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const ledger = await import("../app/services/ledger/ledger.server");
  const cashbook = await import("../app/services/ledger/cashbook.server");
  const { LedgerInputError, balanceMinor } = await import("../app/services/ledger/ledger");
  const suffix = randomUUID();
  const shop = `khata-${suffix}.myshopify.com`;
  const other = `khata-other-${suffix}.myshopify.com`;
  const actor = { shop, actorId: "staff-1" };
  const otherActor = { shop: other, actorId: "staff-2" };
  const entry = (partyId: string, direction: "GAVE" | "GOT", amountMinor: bigint, nonce: string, extra = {}) => ({
    partyId, direction, amountMinor, occurredOn: "2026-11-10", method: "CASH" as const, reference: "", dueOn: null, note: "",
    nonce: `form:${nonce}`, cashAccount: null, ...extra,
  });

  try {
    const customer = await ledger.createParty(actor, {
      kind: "CUSTOMER", displayName: "Ali Traders", phone: "0300 1234567", whatsappOptIn: true, supplierId: "",
      creditLimitMinor: 500_000n, notes: "",
    });
    assert.equal(customer.phoneHint, "67");
    assert.ok(customer.phoneRef && !customer.phoneRef.includes("1234567"));
    await assert.rejects(ledger.createParty(actor, {
      kind: "CUSTOMER", displayName: "Ali Traders", phone: "", whatsappOptIn: false, supplierId: "", creditLimitMinor: null, notes: "",
    }), /already exists/);
    await ledger.createParty(otherActor, {
      kind: "CUSTOMER", displayName: "Ali Traders", phone: "", whatsappOptIn: false, supplierId: "", creditLimitMinor: null, notes: "",
    });

    // Entries are idempotent per form nonce and the balance is derived.
    const sale = entry(customer.id, "GAVE", 1_000_000n, "a1b2c3d4-sale", { dueOn: "2026-11-20" });
    const first = await Promise.all([ledger.recordEntry(actor, sale), ledger.recordEntry(actor, sale)]);
    assert.equal(first.filter(({ message }) => message.startsWith("Entry recorded")).length, 1);
    assert.match(first.map((row) => ("warning" in row ? row.warning : "")).join(" "), /Warning: the balance of Rs 10,000.* is above the credit limit/);
    // The same party, amount and day needs an explicit "add anyway"; without it nothing is written.
    const twin = await ledger.recordEntry(actor, entry(customer.id, "GAVE", 1_000_000n, "a1b2c3d4-twin", { dueOn: "2026-11-20" }));
    assert.ok("duplicate" in twin && twin.duplicate && /Confirm to add it anyway/.test(twin.message));
    assert.equal(await ledger.partyBalance(db, shop, customer.id), 1_000_000n);
    const forcedTwin = await ledger.recordEntry(actor, entry(customer.id, "GAVE", 1_000_000n, "a1b2c3d4-twin", { dueOn: "2026-11-20", confirmDuplicate: true }));
    assert.ok(!("duplicate" in forcedTwin));
    assert.equal(await ledger.partyBalance(db, shop, customer.id), 2_000_000n);
    await ledger.reverseEntry(actor, (await db.ledgerEntry.findFirstOrThrow({ where: { shop, sourceId: "form:a1b2c3d4-twin" } })).id, "Test twin");
    assert.equal(await ledger.partyBalance(db, shop, customer.id), 1_000_000n);
    assert.equal(await ledger.partyBalance(db, shop, customer.id), 1_000_000n);
    assert.equal(await ledger.partyBalance(db, other, customer.id), 0n);
    await assert.rejects(ledger.recordEntry(otherActor, entry(customer.id, "GOT", 100n, "a1b2c3d4-xshop")), /Party not found/);

    // A payment can post to the cash book; reversing it reverses both and nets to zero.
    await ledger.recordEntry(actor, entry(customer.id, "GOT", 400_000n, "a1b2c3d4-pay", { cashAccount: "CASH" }));
    await assert.rejects(ledger.recordEntry(actor, entry(customer.id, "GAVE", 100n, "a1b2c3d4-bad", { cashAccount: "CASH" })), /does not move cash/);
    assert.equal(await ledger.partyBalance(db, shop, customer.id), 600_000n);
    const payment = await db.ledgerEntry.findFirstOrThrow({ where: { shop, amountMinor: 400_000n } });
    assert.equal((await db.cashbookEntry.findMany({ where: { shop, ledgerEntryId: payment.id } })).length, 1);
    const reversals = await Promise.all([ledger.reverseEntry(actor, payment.id, "Entered twice"), ledger.reverseEntry(actor, payment.id, "Entered twice")]);
    assert.deepEqual(reversals.map(({ message }) => message).sort(), ["Entry reversed.", "This entry was already reversed."]);
    assert.equal(await ledger.partyBalance(db, shop, customer.id), 1_000_000n);
    const cashRows = await db.cashbookEntry.findMany({ where: { shop } });
    assert.equal(cashRows.length, 2);
    assert.equal(cashRows.reduce((sum, row) => sum + (row.direction === "IN" ? row.amountMinor : -row.amountMinor), 0n), 0n);
    const reversal = await db.ledgerEntry.findFirstOrThrow({ where: { shop, reversesEntryId: payment.id } });
    await assert.rejects(ledger.reverseEntry(actor, reversal.id, "Undo the undo"), /cannot be reversed/);
    await assert.rejects(ledger.reverseEntry(otherActor, payment.id, "Not mine"), /Entry not found/);

    // The database refuses edits and deletes.
    await assert.rejects(db.ledgerEntry.update({ where: { id: payment.id }, data: { note: "tamper" } }), /append-only/);
    await assert.rejects(db.ledgerEntry.delete({ where: { id: payment.id } }), /append-only/);
    await assert.rejects(db.cashbookEntry.deleteMany({ where: { shop } }), /append-only/);
    await assert.rejects(db.ledgerEntry.create({ data: {
      shop, partyId: customer.id, direction: "GOT", amountMinor: 0n, occurredOn: new Date("2026-11-10"), createdBy: "x",
    } }), /amountMinor_positive/);

    // Orders post once, by id or name, and COD needs explicit confirmation.
    const order = await db.merchantOrder.create({ data: {
      shop, externalId: `o-${suffix}`, name: "#W-1", source: "SHOPIFY", currency: "PKR", totalMinor: 250_000n,
      paymentMethod: "MANUAL", paymentStatus: "PENDING", orderDate: new Date("2026-11-05"), sourceUpdatedAt: new Date("2026-11-05"),
    } });
    const codOrder = await db.merchantOrder.create({ data: {
      shop, externalId: `c-${suffix}`, name: "#W-2", source: "SHOPIFY", currency: "PKR", totalMinor: 100n,
      paymentMethod: "COD", paymentStatus: "PENDING", orderDate: new Date("2026-11-05"), sourceUpdatedAt: new Date("2026-11-05"),
    } });
    assert.match((await ledger.postOrder(actor, { partyId: customer.id, orderRef: "W-1", dueOn: "2026-12-05", allowCod: false })).message, /posted as a credit sale/);
    assert.match((await ledger.postOrder(actor, { partyId: customer.id, orderRef: order.id, dueOn: null, allowCod: false })).message, /already posted/);
    await assert.rejects(ledger.postOrder(actor, { partyId: customer.id, orderRef: "#W-2", dueOn: null, allowCod: false }), /COD orders/);
    await assert.rejects(ledger.postOrder(otherActor, { partyId: (await db.ledgerParty.findFirstOrThrow({ where: { shop: other } })).id, orderRef: codOrder.id, dueOn: null, allowCod: true }), /not found/);
    assert.equal(await ledger.partyBalance(db, shop, customer.id), 1_250_000n);

    // Supplier bills post once from a purchase receipt and only for the linked supplier.
    const supplier = await db.supplier.create({ data: { shop, name: `Supplier ${suffix}`, nameKey: `supplier-${suffix}` } });
    const otherSupplier = await db.supplier.create({ data: { shop, name: `Other ${suffix}`, nameKey: `other-${suffix}` } });
    const po = await db.purchaseOrder.create({ data: { shop, supplierId: supplier.id, reference: "PO-1", locationId: "gid://shopify/Location/1", locationName: "Main", createdBy: "staff-1" } });
    const receipt = await db.purchaseReceipt.create({ data: { shop, purchaseOrderId: po.id, reference: "R-1", receivedBy: "staff-1" } });
    const payable = await ledger.createParty(actor, {
      kind: "SUPPLIER", displayName: "Supplier party", phone: "", whatsappOptIn: false, supplierId: supplier.id, creditLimitMinor: null, notes: "",
    });
    const wrongSupplier = await ledger.createParty(actor, {
      kind: "SUPPLIER", displayName: "Other supplier party", phone: "", whatsappOptIn: false, supplierId: otherSupplier.id, creditLimitMinor: null, notes: "",
    });
    await assert.rejects(ledger.createParty(actor, {
      kind: "SUPPLIER", displayName: "Ghost", phone: "", whatsappOptIn: false, supplierId: "nope", creditLimitMinor: null, notes: "",
    }), /supplier not found/);
    const bill = { partyId: payable.id, receiptId: receipt.id, amountMinor: 5_000_000n, dueOn: "2027-01-01", note: "" };
    await assert.rejects(ledger.postPurchaseReceipt(actor, { ...bill, partyId: wrongSupplier.id }), /different supplier/);
    assert.match((await ledger.postPurchaseReceipt(actor, bill)).message, /posted from the receipt/);
    assert.match((await ledger.postPurchaseReceipt(actor, bill)).message, /already posted/);
    await ledger.recordEntry(actor, entry(payable.id, "GAVE", 2_000_000n, "a1b2c3d4-supplierpay", { cashAccount: "BANK" }));
    assert.equal(await ledger.partyBalance(db, shop, payable.id), -3_000_000n);
    const home = await ledger.loadHome(shop, "supplier", null);
    assert.equal(home.parties.length, 2);
    assert.equal(home.totals.youWillGive, 3_000_000n);
    assert.equal(home.totals.youWillGet, 1_250_000n);
    assert.equal((await ledger.loadParty(shop, payable.id))?.unposted.length, 0);
    assert.equal(await ledger.loadParty(other, payable.id), null);
    await assert.rejects(ledger.setPartyArchived(actor, payable.id, true), /Settle the balance/);

    // Reminders need consent, a matching number, no suppression, and one per 24 hours.
    await assert.rejects(ledger.sendReminder(actor, customer.id, "0300 7654321"), /does not match/);
    await assert.rejects(ledger.sendReminder(actor, payable.id, "0300 1234567"), /not given WhatsApp consent/);
    const sent = await ledger.sendReminder(actor, customer.id, "0300-1234567");
    assert.ok(sent.link.startsWith("https://wa.me/923001234567?text="));
    assert.match(sent.text, /baqaya Rs 12,500 hai/);
    await assert.rejects(ledger.sendReminder(actor, customer.id, "03001234567"), /last 24 hours/);
    assert.equal(await db.ledgerReminder.count({ where: { shop, partyId: customer.id } }), 1);

    // Cash book: opening balance once, running balance, manual reversal.
    await cashbook.setOpeningBalance(actor, { account: "CASH", direction: "IN", amountMinor: 100_000n, occurredOn: "2026-11-01" });
    await assert.rejects(cashbook.setOpeningBalance(actor, { account: "CASH", direction: "IN", amountMinor: 1n, occurredOn: "2026-11-02" }), /already set/);
    await cashbook.addCashEntry(actor, { account: "CASH", direction: "OUT", amountMinor: 25_000n, category: "EXPENSE", occurredOn: "2026-11-02", reference: "tea" });
    const book = await cashbook.loadCashbook(shop, "CASH");
    assert.equal(book.position.CASH, "75000");
    assert.equal(book.position.BANK, "-2000000");
    assert.equal(book.days.at(-1)?.openingMinor, "100000");
    const expense = await db.cashbookEntry.findFirstOrThrow({ where: { shop, category: "EXPENSE" } });
    await cashbook.reverseCashEntry(actor, expense.id, "Wrong amount");
    assert.equal((await cashbook.loadCashbook(shop, "CASH")).position.CASH, "100000");
    assert.match((await cashbook.reverseCashEntry(actor, expense.id, "Again")).message, /already reversed/);
    await assert.rejects(cashbook.reverseCashEntry(actor, (await db.cashbookEntry.findFirstOrThrow({ where: { shop, category: "OPENING" } })).id, "no"), /opening/);
    assert.equal((await cashbook.loadCashbook(other, "CASH")).position.CASH, "0");

    // Statement and exports stay inside the store.
    const statement = await ledger.loadStatement(shop, customer.id, "2026-11-01", "2026-12-31");
    assert.equal(statement?.closingMinor, balanceMinor((await db.ledgerEntry.findMany({ where: { shop, partyId: customer.id } })).map((row) => ({ direction: row.direction, amountMinor: row.amountMinor }))));
    assert.equal(await ledger.loadStatement(other, customer.id, null, null), null);
    const csv = await ledger.exportEntries(shop, "2026-11-01", "2026-12-31", null);
    assert.match(csv, /Ali Traders/);
    assert.doesNotMatch(await ledger.exportEntries(other, "2026-11-01", "2026-12-31", null), /Ali Traders/);
    await assert.rejects(ledger.exportEntries(shop, "2026-12-01", "2026-11-01", null), LedgerInputError);
  } finally {
    // Shop redaction path: the append-only trigger allows deletes only inside a transaction that opts in.
    for (const name of [shop, other]) {
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('ledger.allow_redaction', 'on', true)`;
        await tx.ledgerReminder.deleteMany({ where: { shop: name } });
        await tx.cashbookEntry.deleteMany({ where: { shop: name } });
        await tx.ledgerEntry.deleteMany({ where: { shop: name } });
        await tx.ledgerParty.deleteMany({ where: { shop: name } });
        await tx.purchaseOrder.deleteMany({ where: { shop: name } });
        await tx.supplier.deleteMany({ where: { shop: name } });
        await tx.merchantOrder.deleteMany({ where: { shop: name } });
      });
    }
    assert.equal(await db.ledgerEntry.count({ where: { shop: { in: [shop, other] } } }), 0);
    await db.$disconnect();
  }
});
