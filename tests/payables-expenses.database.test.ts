import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test("Postgres supplier payables, payments, expenses, reports and export reconcile with the ledger and cash book", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const purchasing = await import("../app/services/purchasing.server");
  const payables = await import("../app/services/purchasing-payables.server");
  const expenses = await import("../app/services/expenses.server");
  const reports = await import("../app/services/reports.server");
  const ledger = await import("../app/services/ledger/ledger.server");
  const cashbook = await import("../app/services/ledger/cashbook.server");
  const { LedgerInputError } = await import("../app/services/ledger/ledger");
  const { buildShopExport } = await import("../app/services/export-all.server");
  const { unitsSoldBySku, readLowStockAlerts } = await import("../app/services/inventory-stock-watch.server");

  const suffix = randomUUID();
  const shop = `payables-${suffix}.myshopify.com`;
  const other = `payables-other-${suffix}.myshopify.com`;
  const actor = { shop, actorId: "staff-1" };

  try {
    // ---- supplier payable: receive 10 x Rs 250 => Rs 2,500 ----
    const supplier = await db.supplier.create({ data: { shop, name: "Karachi Wholesale", nameKey: "karachi wholesale" } });
    const order = await db.purchaseOrder.create({
      data: { shop, supplierId: supplier.id, reference: "PO-1", locationId: "gid://shopify/Location/1", locationName: "Main", createdBy: "staff-1", paymentTermsDays: 15 },
    });
    const costed = await db.purchaseOrderLine.create({
      data: { shop, purchaseOrderId: order.id, itemId: "gid://shopify/InventoryItem/1", itemLabel: "Shirt", sku: "SHIRT", ordered: 20, unitCostMinor: 25_000n },
    });
    const uncosted = await db.purchaseOrderLine.create({
      data: { shop, purchaseOrderId: order.id, itemId: "gid://shopify/InventoryItem/2", itemLabel: "Cap", ordered: 5 },
    });
    const first = await purchasing.recordPurchaseReceipt(shop, "staff-1", order.id, "GRN-1", [{ id: costed.id, quantity: 10 }, { id: uncosted.id, quantity: 2 }]);
    assert.match(first.message ?? "", /supplier payable added/);
    const replay = await purchasing.recordPurchaseReceipt(shop, "staff-1", order.id, "GRN-1", [{ id: costed.id, quantity: 10 }, { id: uncosted.id, quantity: 2 }]);
    assert.match(replay.message ?? "", /already recorded/);
    const bills = await db.supplierPayable.findMany({ where: { shop } });
    assert.equal(bills.length, 1);
    assert.equal(bills[0].amountMinor, 250_000n);
    assert.ok(bills[0].dueOn && bills[0].dueOn.getTime() - bills[0].receivedOn.getTime() === 15 * 86_400_000);
    assert.equal((await payables.supplierPayableState(db, shop, supplier.id)).outstandingMinor, 250_000n);

    // ---- payment Rs 1,000: reduces to Rs 1,500; one cash OUT even on concurrent retry ----
    const pay = (nonce: string, amount = 100_000n) => payables.recordSupplierPayment(actor, {
      supplierId: supplier.id, amountMinor: amount, paidOn: "2026-12-02", method: "CASH", reference: "Cheque 12", nonce,
    });
    const attempts = await Promise.all([pay("pay-nonce-0001"), pay("pay-nonce-0001"), pay("pay-nonce-0001")]);
    assert.equal(attempts.filter(({ message }) => message === "Supplier payment recorded.").length, 1);
    assert.equal((await payables.supplierPayableState(db, shop, supplier.id)).outstandingMinor, 150_000n);
    const cashRows = await db.cashbookEntry.findMany({ where: { shop, sourceType: "SUPPLIER_PAYMENT" } });
    assert.equal(cashRows.length, 1);
    assert.deepEqual([cashRows[0].direction, cashRows[0].amountMinor, cashRows[0].account, cashRows[0].category], ["OUT", 100_000n, "CASH", "SUPPLIER_PAYMENT"]);
    assert.equal((await pay("pay-nonce-0001")).message, "This supplier payment was already recorded.");
    await assert.rejects(pay("pay-nonce-0002", 150_001n), /more than the amount owed/);
    await assert.rejects(payables.recordSupplierPayment({ shop: other, actorId: "x" }, {
      supplierId: supplier.id, amountMinor: 100n, paidOn: "2026-12-02", method: "CASH", reference: "", nonce: "pay-nonce-0003",
    }), /Supplier not found/);
    await pay("pay-nonce-0004", 50_000n);
    const balances = await payables.supplierBalances(shop, "2026-12-01");
    assert.equal(balances[0].outstandingMinor, 100_000n);

    // ---- expenses: categories, idempotent posting, attachment, recurring ----
    await expenses.ensureDefaultCategories(shop);
    await expenses.ensureDefaultCategories(shop);
    const categories = await db.expenseCategory.findMany({ where: { shop } });
    assert.equal(categories.length, 7);
    await assert.rejects(expenses.addExpenseCategory(shop, "rent"), /already exists/);
    await expenses.addExpenseCategory(shop, "Zakat");
    const rent = categories.find((category) => category.name === "Rent")!;
    const add = (nonce: string, attachment: Uint8Array | null = null) => expenses.addExpense(actor, {
      categoryId: rent.id, amountMinor: 3_000_000n, occurredOn: "2026-12-01", account: "BANK", note: "December shop rent", nonce, attachment,
    });
    const posts = await Promise.all([add("expense-aaaa1", png), add("expense-aaaa1", png)]);
    assert.equal(posts.filter(({ message }) => message.includes("posted to the cash book")).length, 1);
    const expenseRows = await db.expense.findMany({ where: { shop } });
    assert.equal(expenseRows.length, 1);
    const expenseCash = await db.cashbookEntry.findMany({ where: { shop, sourceType: "EXPENSE" } });
    assert.equal(expenseCash.length, 1);
    assert.deepEqual([expenseCash[0].sourceId, expenseCash[0].direction, expenseCash[0].account, expenseCash[0].amountMinor], [expenseRows[0].id, "OUT", "BANK", 3_000_000n]);
    const stored = await expenses.readExpenseAttachment(shop, expenseRows[0].id);
    assert.equal(stored?.contentType, "image/png");
    assert.deepEqual([...stored!.data], [...png]);
    assert.equal(await expenses.readExpenseAttachment(other, expenseRows[0].id), null);
    await assert.rejects(add("expense-aaaa2", new TextEncoder().encode("<script>alert(1)</script>")), /JPEG, PNG/);
    assert.equal(await db.expense.count({ where: { shop } }), 1);
    await assert.rejects(expenses.addExpense(actor, { categoryId: "nope", amountMinor: 100n, occurredOn: "2026-12-01", account: "CASH", note: "", nonce: "expense-aaaa3", attachment: null }), LedgerInputError);

    const result = await expenses.addRecurringExpense(actor, { categoryId: rent.id, amountMinor: 5_000_000n, account: "BANK", dayOfMonth: 1, startMonth: "2026-10", note: "Office" });
    assert.match(result.message, /\d+ due expense/);
    const now = new Date("2026-12-10T08:00:00Z");
    const created = await Promise.all([expenses.generateRecurringExpenses(shop, now), expenses.generateRecurringExpenses(shop, now), expenses.generateAllRecurringExpenses(now, { shops: [shop] })]);
    assert.ok(created.every((count) => count >= 0));
    const recurring = await db.expense.findMany({ where: { shop, recurringId: { not: null } }, orderBy: { period: "asc" } });
    const periods = recurring.map((row) => row.period);
    assert.equal(new Set(periods).size, periods.length);
    for (const period of ["2026-10", "2026-11", "2026-12"]) assert.ok(periods.includes(period), period);
    const again = await expenses.generateRecurringExpenses(shop, now);
    assert.equal(again, 0);
    assert.equal(await db.cashbookEntry.count({ where: { shop, sourceType: "EXPENSE" } }), 1 + recurring.length);
    const recurringItem = await db.recurringExpense.findFirstOrThrow({ where: { shop } });
    await expenses.endRecurringExpense(shop, recurringItem.id);
    assert.equal(await expenses.generateRecurringExpenses(shop, new Date("2027-03-10T00:00:00Z")), 0);

    // ---- reports reconcile with the ledger and cash book ----
    const customer = await ledger.createParty(actor, { kind: "CUSTOMER", displayName: "Ali", phone: "", whatsappOptIn: false, supplierId: "", creditLimitMinor: null, notes: "" });
    const courier = await ledger.createParty(actor, { kind: "COURIER", displayName: "Leopards", phone: "", whatsappOptIn: false, supplierId: "", creditLimitMinor: null, notes: "" });
    const entry = (partyId: string, direction: "GAVE" | "GOT", amountMinor: bigint, nonce: string) => ({
      partyId, direction, amountMinor, occurredOn: "2026-11-10", method: "CASH" as const, reference: "", dueOn: null, note: "", nonce: `form:${nonce}`, cashAccount: null,
    });
    await ledger.recordEntry(actor, entry(customer.id, "GAVE", 900_000n, "recv-0000001"));
    await ledger.recordEntry(actor, entry(customer.id, "GOT", 300_000n, "recv-0000002"));
    await ledger.recordEntry(actor, entry(courier.id, "GAVE", 500_000n, "recv-0000003"));
    const receivables = await reports.readReceivables(shop);
    const nets = await Promise.all([customer.id, courier.id].map((id) => ledger.partyBalance(db, shop, id)));
    assert.equal(receivables.totalMinor, nets.reduce((sum, net) => sum + net, 0n));
    assert.equal(receivables.totalMinor, 1_100_000n);
    assert.equal(receivables.customersMinor, 600_000n);
    assert.equal(receivables.couriersMinor, 500_000n);

    await cashbook.setOpeningBalance(actor, { account: "BANK", direction: "IN", amountMinor: 100_000_000n, occurredOn: "2026-11-01" });
    const cash = await reports.readCashPosition(shop);
    const allCash = await db.cashbookEntry.findMany({ where: { shop } });
    const signed = (account: string) => allCash.filter((row) => row.account === account).reduce((sum, row) => sum + (row.direction === "IN" ? row.amountMinor : -row.amountMinor), 0n);
    assert.equal(cash.position.CASH, signed("CASH"));
    assert.equal(cash.position.CASH, -150_000n);
    assert.equal(cash.position.BANK, signed("BANK"));
    assert.equal(cash.totalMinor, cash.position.CASH + cash.position.BANK + cash.position.WALLET);

    const payableReport = await reports.readPayables(shop, "2026-12-20");
    assert.equal(payableReport.totalMinor, 100_000n);
    const paidOut = allCash.filter((row) => row.sourceType === "SUPPLIER_PAYMENT").reduce((sum, row) => sum + row.amountMinor, 0n);
    assert.equal(payableReport.rows[0].billedMinor - payableReport.rows[0].paidMinor, payableReport.totalMinor);
    assert.equal(paidOut, payableReport.rows[0].paidMinor);
    assert.equal(payableReport.overdueMinor, 100_000n);

    const expenseReport = await reports.readExpenseReport(shop, { from: "2026-10-01", to: "2026-12-31" });
    const expenseOut = allCash.filter((row) => row.sourceType === "EXPENSE").reduce((sum, row) => sum + row.amountMinor, 0n);
    const expenseTotal = (await db.expense.aggregate({ where: { shop }, _sum: { amountMinor: true } }))._sum.amountMinor;
    assert.equal(expenseReport.totalMinor, expenseTotal);
    assert.equal(expenseReport.totalMinor, expenseOut + 0n);
    assert.equal(expenseReport.byCategory[0][0], "Rent");
    const narrow = await reports.readExpenseReport(shop, { from: "2026-12-01", to: "2026-12-31" });
    assert.ok(narrow.totalMinor < expenseReport.totalMinor);
    const csv = await reports.businessReportCsv("receivables", shop, {} as never, { from: "2026-10-01", to: "2026-12-31", days: 90 });
    assert.match(csv, /"TOTAL","","1100000",""/);
    assert.match(await reports.businessReportCsv("cash", shop, {} as never, { from: "2026-10-01", to: "2026-12-31", days: 90 }), /"TOTAL"/);

    // ---- stock: valuation uses the latest PO cost; sales rates feed the reorder suggestion ----
    const later = await db.purchaseOrder.create({
      data: { shop, supplierId: supplier.id, reference: "PO-2", locationId: "gid://shopify/Location/1", locationName: "Main", createdBy: "staff-1", createdAt: new Date(Date.now() + 60_000) },
    });
    await db.purchaseOrderLine.create({ data: { shop, purchaseOrderId: later.id, itemId: "gid://shopify/InventoryItem/1", itemLabel: "Shirt", ordered: 1, unitCostMinor: 30_000n } });
    const admin = {
      graphql: async (query: string) => ({
        ok: true,
        json: async () => query.includes("ReportInventory")
          ? { data: { inventoryItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [
            { id: "gid://shopify/InventoryItem/1", sku: "SHIRT", tracked: true, variants: { nodes: [{ displayName: "Shirt" }] }, inventoryLevels: { nodes: [{ location: { isActive: true }, quantities: [{ name: "available", quantity: 4 }] }] } },
            { id: "gid://shopify/InventoryItem/9", sku: "MYSTERY", tracked: true, variants: { nodes: [{ displayName: "Mystery" }] }, inventoryLevels: { nodes: [{ location: { isActive: true }, quantities: [{ name: "available", quantity: 6 }] }] } },
          ] } } }
          : { data: {} },
      }),
    };
    const stock = await reports.readStockValuation(admin as never, shop);
    assert.equal(stock.totalMinor, 4n * 30_000n);
    assert.deepEqual(stock.unknownCost.map((item) => item.sku), ["MYSTERY"]);
    assert.equal(stock.unitsUnknown, 6);

    // stock alert math from stored order lines
    const orderDate = new Date();
    await db.merchantOrder.create({
      data: {
        shop, externalId: `o-${suffix}`, name: "#1", source: "SHOPIFY", currency: "PKR", totalMinor: 100n, paymentMethod: "COD", paymentStatus: "PENDING",
        orderDate, sourceUpdatedAt: orderDate,
        lines: { create: [{ externalId: "l1", title: "Shirt", sku: "SHIRT", quantity: 60, currentQuantity: 60, unitPriceMinor: 100n }] },
      },
    });
    assert.equal((await unitsSoldBySku(shop, ["SHIRT", "NONE"])).get("SHIRT"), 60);
    assert.equal((await unitsSoldBySku(other, ["SHIRT"])).size, 0);
    await db.storeWorkspace.create({ data: { shop } });
    await db.inventoryStockWatch.create({ data: { shop, itemId: "gid://shopify/InventoryItem/1", locationId: "gid://shopify/Location/1", itemLabel: "Shirt", locationName: "Main", threshold: 5 } });
    const alertAdmin = {
      graphql: async () => ({ ok: true, json: async () => ({ data: { level0: { sku: "SHIRT", tracked: true, variants: { nodes: [{ title: "Default Title", product: { title: "Shirt" } }] },
        inventoryLevel: { location: { name: "Main", isActive: true }, quantities: [{ name: "available", quantity: 5 }] } } } }) }),
    };
    const alerts = await readLowStockAlerts(alertAdmin as never, shop);
    assert.equal(alerts.length, 1);
    assert.deepEqual([alerts[0].available, alerts[0].leadTimeDays, alerts[0].unitsSold30, alerts[0].suggestedQuantity], [5, 7, 60, 9]);
    assert.equal((await readLowStockAlerts(alertAdmin as never, other)).length, 0);

    // ---- full export: every section, store-scoped, with source evidence ids ----
    await db.expense.findFirstOrThrow({ where: { shop } });
    const exported = await buildShopExport(shop);
    const byFile = new Map(exported.manifest.map((entry) => [entry.file, entry.rows]));
    assert.equal(byFile.get("purchasing/payables.csv"), 1);
    assert.equal(byFile.get("purchasing/payments.csv"), 2);
    assert.equal(byFile.get("expenses/attachments.csv"), 1);
    assert.equal(byFile.get("cashbook/entries.csv"), allCash.length);
    assert.equal(byFile.get("ledger/parties.csv"), 2);
    assert.equal(exported.zip.readUInt32LE(0), 0x04034b50);
    const text = exported.zip.toString("latin1");
    assert.ok(text.includes("source_id") && text.includes("SUPPLIER_PAYMENT"));
    const otherExport = await buildShopExport(other);
    assert.equal(otherExport.manifest.reduce((sum, entry) => sum + entry.rows, 0), 0);

    // store erasure helpers should find nothing left to block deletion
    assert.equal(await db.supplierPayment.count({ where: { shop } }), 2);
  } finally {
    await db.$executeRaw`SELECT set_config('ledger.allow_redaction', 'on', false)`;
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('ledger.allow_redaction', 'on', true)`;
      for (const name of [shop, other]) {
        await tx.cashbookEntry.deleteMany({ where: { shop: name } });
        await tx.ledgerEntry.deleteMany({ where: { shop: name } });
        await tx.ledgerParty.deleteMany({ where: { shop: name } });
        await tx.expenseAttachment.deleteMany({ where: { shop: name } });
        await tx.expense.deleteMany({ where: { shop: name } });
        await tx.recurringExpense.deleteMany({ where: { shop: name } });
        await tx.expenseCategory.deleteMany({ where: { shop: name } });
        await tx.supplierPayment.deleteMany({ where: { shop: name } });
        await tx.supplierPayable.deleteMany({ where: { shop: name } });
        await tx.stockReorderSetting.deleteMany({ where: { shop: name } });
        await tx.inventoryStockWatch.deleteMany({ where: { shop: name } });
        await tx.merchantOrder.deleteMany({ where: { shop: name } });
        await tx.purchaseOrder.deleteMany({ where: { shop: name } });
        await tx.supplier.deleteMany({ where: { shop: name } });
        await tx.storeWorkspace.deleteMany({ where: { shop: name } });
      }
    }).catch(() => undefined);
  }
});
