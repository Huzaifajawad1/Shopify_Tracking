import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";
const LOC = "gid://shopify/Location/11";
const money = (amount: string) => ({ shopMoney: { amount, currencyCode: "PKR" } });

/** Reads the stored entries of a ZIP built by buildZip. */
function unzip(buffer: Buffer) {
  const files = new Map<string, string>();
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < count; i += 1) {
    const method = buffer.readUInt16LE(at + 10);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extra = buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(start, start + size);
    files.set(name, (method === 8 ? inflateRawSync(data) : data).toString("utf8"));
    at += 46 + nameLength + extra;
  }
  return files;
}
const lastLine = (csv: string) => csv.trimEnd().split("\r\n").at(-1)!;

test("POS channel sync, cash posting (off by default, idempotent, refund reversal), location reports and the accountant pack", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const orders = await import("../app/services/orders.server");
  const pos = await import("../app/services/pos.server");
  const reports = await import("../app/services/reports.server");
  const pack = await import("../app/services/accountant-export.server");
  const { karachiDay } = await import("../app/services/pos");
  const run = randomUUID();
  const shop = `pos-${run}.myshopify.com`;
  const other = `pos-other-${run}.myshopify.com`;
  let tick = 0;
  const raw = (n: number, extra: object = {}) => {
    tick += 1;
    return {
      id: `gid://shopify/Order/${n}`, name: `#${n}`, sourceName: "pos", app: { name: "Point of Sale" },
      retailLocation: { id: LOC, name: "Mall Road" }, processedAt: new Date().toISOString(),
      updatedAt: new Date(Date.now() + tick * 1000).toISOString(), cancelledAt: null, displayFinancialStatus: "PAID",
      displayFulfillmentStatus: "FULFILLED", paymentGatewayNames: ["cash"], shippingAddress: null,
      currentTotalPriceSet: money("1000.00"), totalRefundedSet: money("0.00"),
      lineItems: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }, ...extra,
    };
  };
  const sync = async (scope: string, order: ReturnType<typeof raw>) => {
    await orders.syncShopifyOrder({ graphql: async () => Response.json({ data: { order } }) } as never, scope, order.id);
  };
  const cash = (scope: string) => db.cashbookEntry.findMany({ where: { shop: scope }, orderBy: [{ createdAt: "asc" }] });
  const rowFor = (scope: string, n: number) => db.merchantOrder.findUniqueOrThrow({ where: { shop_externalId: { shop: scope, externalId: `gid://shopify/Order/${n}` } } });

  try {
    for (const scope of [shop, other]) await db.storeWorkspace.create({ data: { shop: scope } });

    // Sync stores channel and location. Cash posting is off by default.
    await sync(shop, raw(1));
    const first = await rowFor(shop, 1);
    assert.deepEqual([first.channel, first.locationId, first.locationName, first.appName], ["POS", LOC, "Mall Road", "Point of Sale"]);
    assert.equal((await cash(shop)).length, 0, "off by default: nothing posts");
    assert.deepEqual(await pos.listPosLocations(shop), [{ locationId: LOC, name: "Mall Road", orders: 1, cashPostingEnabled: false }]);

    // The switch needs a real, synced POS location and is shop-scoped.
    await assert.rejects(pos.setPosCashPosting(shop, "owner", "bogus", true), /valid Shopify location/);
    await assert.rejects(pos.setPosCashPosting(other, "owner", LOC, true), /no synced POS orders/);
    await pos.setPosCashPosting(shop, "owner", LOC, true);

    // New cash sale posts once, however many times it re-syncs; web, card and unpaid orders never post.
    const sale = raw(2);
    await sync(shop, sale);
    await sync(shop, sale);
    await sync(shop, { ...sale, updatedAt: new Date(Date.now() + 99_000).toISOString() });
    await sync(shop, raw(3, { paymentGatewayNames: ["Shopify Payments"] }));
    await sync(shop, raw(4, { displayFinancialStatus: "PENDING" }));
    await sync(shop, raw(5, { sourceName: "web", app: { name: "Online Store" }, retailLocation: null }));
    const second = await rowFor(shop, 2);
    const entries = await cash(shop);
    assert.equal(entries.length, 1);
    assert.deepEqual(
      { account: entries[0].account, direction: entries[0].direction, amountMinor: entries[0].amountMinor, category: entries[0].category,
        sourceType: entries[0].sourceType, sourceId: entries[0].sourceId },
      { account: "CASH", direction: "IN", amountMinor: 100000n, category: "SALES", sourceType: "POS_CASH", sourceId: second.id },
    );

    // A partial refund posts one reversal for the delta; repeating it is a no-op; a larger refund posts only the difference.
    const refunded = raw(2, { currentTotalPriceSet: money("900.00"), totalRefundedSet: money("100.00"), displayFinancialStatus: "PARTIALLY_REFUNDED" });
    await sync(shop, refunded);
    await sync(shop, { ...refunded, updatedAt: new Date(Date.now() + 120_000).toISOString() });
    let after = await cash(shop);
    assert.equal(after.length, 2);
    assert.deepEqual([after[1].direction, after[1].amountMinor, after[1].sourceType], ["OUT", 10000n, "POS_CASH_REFUND"]);
    await sync(shop, raw(2, { currentTotalPriceSet: money("0.00"), totalRefundedSet: money("1000.00"), displayFinancialStatus: "REFUNDED", updatedAt: new Date(Date.now() + 240_000).toISOString() }));
    after = await cash(shop);
    assert.equal(after.length, 3);
    assert.equal(after[2].amountMinor, 90000n);
    const net = after.reduce((sum, row) => sum + (row.direction === "IN" ? row.amountMinor : -row.amountMinor), 0n);
    assert.equal(net, 0n, "a fully refunded sale nets to zero in the cash book");

    // A sale fully refunded before it was ever posted leaves no entries; turning the location off stops new postings.
    await sync(shop, raw(6, { currentTotalPriceSet: money("0.00"), totalRefundedSet: money("500.00"), displayFinancialStatus: "REFUNDED" }));
    assert.equal((await cash(shop)).length, 3);
    await pos.setPosCashPosting(shop, "owner", LOC, false);
    await sync(shop, raw(7));
    assert.equal((await cash(shop)).length, 3);
    assert.equal((await cash(other)).length, 0);

    // Reports: location filter applies to orders and shipments; the unknown bucket holds the web order.
    const period = { from: "2020-01-01", to: "2099-01-01", date: { gte: new Date("2020-01-01T00:00:00+05:00"), lt: new Date("2099-01-02T00:00:00+05:00") } };
    const all = await reports.readOperationsReport(shop, period, true);
    const bucket = Object.fromEntries(all.locations.map((row) => [row.name, row]));
    assert.equal(bucket["Mall Road"].orders, "6");
    assert.equal(bucket["Unknown location"].orders, "1");
    assert.equal(all.orders.reduce((sum, row) => sum + row.count, 0), 7);
    const mall = await reports.readOperationsReport(shop, period, true, LOC);
    assert.equal(mall.orders.reduce((sum, row) => sum + row.count, 0), 6);
    const unknown = await reports.readOperationsReport(shop, period, true, "none");
    assert.equal(unknown.orders.reduce((sum, row) => sum + row.count, 0), 1);
    assert.equal((await reports.readOperationsReport(other, period, true, LOC)).locations.length, 0);
    assert.match(reports.reportCsv(all), /"location","Mall Road"/);

    // Accountant pack for a saved close reconciles with the source rows.
    // The pack buckets orders by Pakistan business day, so take the day the synced orders landed in rather than the UTC date.
    const day = karachiDay((await rowFor(shop, 1)).orderDate);
    const date = new Date(`${day}T00:00:00.000Z`);
    const imp = await db.financeRemittanceImport.create({ data: { shop, accountId: "acct", digest: "d1", rowCount: 1, actorId: "f" } });
    const batch = await db.financeRemittance.create({ data: { shop, accountId: "acct", provider: "POSTEX", importId: imp.id, batchReference: "B1", payoutReference: "P1", payoutDate: date, currency: "PKR", netMinor: 125099n } });
    await db.financeRemittanceRow.create({ data: { shop, remittanceId: batch.id, rowReference: "r1", sourceLine: 2, trackingNumber: "CN1", collectedMinor: 130000n, freightMinor: 4901n, feesMinor: 0n, incomeWithholdingMinor: 0n, salesWithholdingMinor: 0n, serviceTaxMinor: 0n, adjustmentMinor: 0n, netMinor: 125099n } });
    const bankImp = await db.financeBankImport.create({ data: { shop, bankLabel: "HBL", digest: "d2", rowCount: 1, actorId: "f" } });
    const credit = await db.financeBankCredit.create({ data: { shop, importId: bankImp.id, bankLabel: "HBL", creditReference: "C1", sourceLine: 2, bookedDate: date, currency: "PKR", amountMinor: 125099n } });
    await db.financeAllocation.create({ data: { shop, remittanceId: batch.id, requestKey: "k1", bankCreditId: credit.id, amountMinor: 125099n, method: "EXACT", note: "n", actorId: "f" } });
    await db.financeDispute.create({ data: { shop, remittanceId: batch.id, reference: "D1", reason: "short", openedBy: "f" } });
    const category = await db.expenseCategory.create({ data: { shop, name: "Rent", nameKey: "rent" } });
    await db.expense.create({ data: { shop, categoryId: category.id, amountMinor: 5050n, occurredOn: date, account: "CASH", createdBy: "f" } });
    const supplier = await db.supplier.create({ data: { shop, name: "Acme", nameKey: "acme" } });
    await db.supplierPayment.create({ data: { shop, supplierId: supplier.id, amountMinor: 20000n, paidOn: date, method: "BANK", nonce: "n1", createdBy: "f" } });
    await db.courierInvoice.create({ data: { shop, accountId: "acct", provider: "POSTEX", invoiceNumber: "INV1", periodStart: date, periodEnd: date, currency: "PKR", grossCodMinor: 130000n, deliveryChargesMinor: 4901n, returnChargesMinor: 0n, taxMinor: 0n, otherDeductionsMinor: 0n, netPayableMinor: 125099n, sourceChecksum: "x", createdBy: "f" } });
    const close = await db.financeClose.create({ data: { shop, requestKey: "rk", from: date, to: date, currency: "PKR", actorId: "f", note: "", totals: {}, ledgerDigest: "l", snapshotCsv: "\"metric\"\r\n\"x\"\r\n", snapshotDigest: "s" } });

    assert.equal(await pack.buildAccountantPack(other, close.id, "x"), null, "another shop cannot read this close");
    const built = await pack.buildAccountantPack(shop, close.id, "finance-1");
    assert.ok(built);
    const files = unzip(built.zip);
    for (const name of ["README.txt", "manifest.csv", "sales_summary.csv", "sales_orders.csv", "cod_remittances.csv", "cod_remittance_rows.csv", "bank_credits.csv", "allocations.csv",
      "disputes.csv", "courier_invoices.csv", "courier_invoice_payments.csv", "expenses.csv", "supplier_payables.csv", "supplier_payments.csv", "cashbook.csv", "finance_close_snapshot.csv"]) {
      assert.ok(files.has(name), `${name} is in the pack`);
    }
    // The summary total equals the order list total (6 POS orders at 1000.00 each, 1 web order at 1000.00 minus none refunded: current totals).
    const orderTotal = lastLine(files.get("sales_orders.csv")!).split(",")[5];
    assert.equal(lastLine(files.get("sales_summary.csv")!), `"TOTAL","","","7",${orderTotal}`);
    assert.equal(orderTotal, '"5000.00"', "five orders at 1000.00; the two fully refunded sales are 0.00");
    assert.match(lastLine(files.get("cod_remittances.csv")!), /"TOTAL","","","","1250\.99","1250\.99","0\.00",""/);
    assert.match(lastLine(files.get("cod_remittance_rows.csv")!), /"TOTAL".*"1300\.00".*"1250\.99"/);
    assert.match(lastLine(files.get("bank_credits.csv")!), /"1250\.99","1250\.99"/);
    assert.match(files.get("allocations.csv")!, /"ACTIVE","EXACT","1250\.99"/);
    assert.match(files.get("disputes.csv")!, /"OPEN","D1","short"/);
    assert.match(lastLine(files.get("courier_invoices.csv")!), /"1300\.00","49\.01","0\.00","0\.00","0\.00","1250\.99","0\.00"/);
    assert.match(lastLine(files.get("expenses.csv")!), /"TOTAL".*"50\.50"/);
    assert.match(lastLine(files.get("supplier_payments.csv")!), /"TOTAL".*"200\.00"/);
    // Cash book: 1000.00 in, 1000.00 refunded out for the posted POS sale, and no buyer data anywhere.
    assert.match(lastLine(files.get("cashbook.csv")!), /"TOTAL","","","1000\.00","1000\.00"/);
    assert.match(files.get("cashbook.csv")!, /"POS_CASH","/);
    assert.match(files.get("manifest.csv")!, /"cashbook\.csv","3"/);
    assert.equal(await db.financeAudit.count({ where: { shop, action: "ACCOUNTANT_EXPORT", referenceId: close.id } }), 1);
  } finally {
    await db.$disconnect();
  }
});
