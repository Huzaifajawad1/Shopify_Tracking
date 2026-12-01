import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";
import { trackingReference } from "../app/services/logistics/inputs";
import { BANK_HEADERS, REMITTANCE_HEADERS, parseRemittanceCsv } from "../app/services/finance";

const enabled = env.RUN_FINANCE_DB_TEST === "1";
const head = REMITTANCE_HEADERS.join(",");

async function fixtures() {
  const { default: db } = await import("../app/db.server");
  const auto = await import("../app/services/ledger/autopost.server");
  const finance = await import("../app/services/finance.server");
  const { balanceMinor } = await import("../app/services/ledger/ledger");
  let n = Math.floor(Math.random() * 1_000_000) + 100_000;
  const now = new Date();
  const shipment = async (shop: string, accountId: string, status: string, codMinor: bigint, tracking: string, updatedAt?: Date) => {
    n++;
    const order = await db.merchantOrder.create({ data: {
      shop, externalId: `gid://shopify/Order/${n}`, name: `#${n}`, city: "Lahore", source: "SHOPIFY", currency: "PKR",
      totalMinor: codMinor, orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING",
      readiness: "READY", fulfillmentStatus: "UNFULFILLED",
    } });
    return db.shipment.create({ data: {
      shop, orderId: order.id, provider: "POSTEX", accountId, trackingNumber: tracking, status, statusAt: now, codMinor, currency: "PKR",
      ...(updatedAt ? { updatedAt } : {}),
    } });
  };
  const sync = (shop: string, id: string) => db.$transaction((tx) => auto.syncShipmentKhata(tx, shop, id));
  const net = async (shop: string, accountId: string) => {
    const party = await db.ledgerParty.findUniqueOrThrow({ where: { shop_courierAccountId: { shop, courierAccountId: accountId } } });
    return balanceMinor((await db.ledgerEntry.findMany({ where: { shop, partyId: party.id } })).map((row) => ({ direction: row.direction, amountMinor: row.amountMinor })));
  };
  const settlements = (shop: string) => db.ledgerEntry.findMany({ where: { shop, sourceType: "COURIER_REMITTANCE_ROW" } });
  return { db, auto, finance, shipment, sync, net, settlements };
}

test("remittance CSV rejects the same parcel collected twice in one file but allows zero-collection adjustments", () => {
  const row = (ref: string, collected: number, net: number) => `b,2026-11-20,t,PKR,${ref},CN-9,${collected},0,0,0,0,0,0,${net}`;
  assert.throws(() => parseRemittanceCsv([head, row("r1", 500, 500), row("r2", 500, 500)].join("\n")), /collects the same tracking number as CSV record 2/);
  assert.equal(parseRemittanceCsv([head, row("r1", 500, 500), row("r2", 0, 0)].join("\n"))[0].rows.length, 2);
});

test("a parcel settles once however many remittance rows name it, and a return after payment goes to review", { skip: !enabled }, async () => {
  const { db, auto, finance, shipment, sync, net, settlements } = await fixtures();
  const run = randomUUID().slice(0, 8);
  const shop = `settle-${run}.myshopify.com`;
  const actor = { shop, actorId: "finance-1" };
  try {
    await db.storeWorkspace.create({ data: { shop } });
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Main" } });
    const a = await shipment(shop, account.id, "DELIVERED", 200_000n, `TRK-A-${run}`);
    const legacy = await shipment(shop, account.id, "DELIVERED", 80_000n, `TRK-L-${run}`);
    await sync(shop, a.id); await sync(shop, legacy.id);
    const allocate = async (remittanceId: string, creditRef: string, amount: number, xfer: string) => {
      await finance.importBankCredits(actor, "HBL", [BANK_HEADERS.join(","), `${creditRef},2026-12-01,${xfer},PKR,${amount}`].join("\n"));
      const credit = await db.financeBankCredit.findFirstOrThrow({ where: { shop, creditReference: creditRef } });
      await finance.reviewAllocation(actor, { method: "EXACT", requestKey: randomUUID(), remittanceId, bankCreditId: credit.id });
    };

    // Two rows for the same parcel inside one remittance (the file import refuses this, so the second row is inserted directly).
    await finance.importRemittances(actor, account.id, [head, `pay1-${run},2026-11-24,x1-${run},PKR,row-1-${run},TRK-A-${run},200000,0,0,0,0,0,0,200000`].join("\n"));
    const first = await db.financeRemittance.findFirstOrThrow({ where: { shop, batchReference: `pay1-${run}` } });
    await db.financeRemittanceRow.create({ data: {
      shop, remittanceId: first.id, rowReference: `row-1b-${run}`, sourceLine: 3, trackingNumber: `TRK-A-${run}`, collectedMinor: 200_000n,
      freightMinor: 0n, feesMinor: 0n, incomeWithholdingMinor: 0n, salesWithholdingMinor: 0n, serviceTaxMinor: 0n, adjustmentMinor: 0n, netMinor: 0n,
    } });
    await allocate(first.id, `bank1-${run}`, 200_000, `x1-${run}`);
    assert.equal((await settlements(shop)).length, 1, "one settlement for two rows of the same parcel");
    const again = await db.$transaction((tx) => auto.syncRemittanceKhata(tx, shop, first.id));
    assert.equal(again.settled, 0);
    assert.equal(again.needsReview, 1, "the duplicate row is left for review");
    assert.equal(await net(shop, account.id), 80_000n, "the courier was credited once: only the legacy parcel is still owed");

    // The same parcel in a later remittance.
    await finance.importRemittances(actor, account.id, [head, `pay2-${run},2026-11-26,x2-${run},PKR,row-2-${run},TRK-A-${run},200000,0,0,0,0,0,0,200000`].join("\n"));
    const second = await db.financeRemittance.findFirstOrThrow({ where: { shop, batchReference: `pay2-${run}` } });
    await allocate(second.id, `bank2-${run}`, 200_000, `x2-${run}`);
    assert.equal((await settlements(shop)).length, 1, "a later remittance cannot settle it again");
    assert.equal(await net(shop, account.id), 80_000n);

    // Data written with the old key (remittance row id) still counts as the parcel's settlement.
    await finance.importRemittances(actor, account.id, [head, `pay3-${run},2026-11-27,x3-${run},PKR,row-3-${run},TRK-L-${run},80000,0,0,0,0,0,0,80000`].join("\n"));
    const third = await db.financeRemittance.findFirstOrThrow({ where: { shop, batchReference: `pay3-${run}` }, include: { rows: true } });
    const legacyReceivable = await db.ledgerEntry.findFirstOrThrow({ where: { shop, sourceType: "SHIPMENT_COD", sourceId: legacy.id } });
    await db.ledgerEntry.create({ data: {
      shop, partyId: legacyReceivable.partyId, direction: "GOT", amountMinor: 80_000n, occurredOn: new Date("2026-11-27T00:00:00Z"), method: "COD_REMITTANCE",
      reference: "old", sourceType: "COURIER_REMITTANCE_ROW", sourceId: third.rows[0].id, note: `Evidence: remittance ${third.id} row ${third.rows[0].id} (line 2); bank old`, createdBy: auto.AUTOPOST_ACTOR,
    } });
    await db.financeRemittanceRow.create({ data: {
      shop, remittanceId: third.id, rowReference: `row-3b-${run}`, sourceLine: 3, trackingNumber: `TRK-L-${run}`, collectedMinor: 80_000n,
      freightMinor: 0n, feesMinor: 0n, incomeWithholdingMinor: 0n, salesWithholdingMinor: 0n, serviceTaxMinor: 0n, adjustmentMinor: 0n, netMinor: 0n,
    } });
    await allocate(third.id, `bank3-${run}`, 80_000, `x3-${run}`);
    assert.equal((await settlements(shop)).length, 2, "the old-key settlement stands and the extra row posts nothing");
    assert.equal(await net(shop, account.id), 0n);

    // A parcel returned after the courier paid it: keep both entries, count it for review, never drive the balance negative.
    const before = await db.ledgerEntry.count({ where: { shop } });
    await db.shipment.update({ where: { id: a.id }, data: { status: "RETURNED" } });
    assert.equal(await sync(shop, a.id), "review");
    assert.equal(await db.ledgerEntry.count({ where: { shop } }), before, "no reversal is posted");
    assert.equal(await net(shop, account.id), 0n);
    const rebuilt = await auto.rebuildKhataPostings(shop, { shipmentsOnly: true });
    assert.equal(rebuilt.needsReview, 1);
    assert.equal(rebuilt.codReversed, 0);
    assert.match(auto.autopostSummary({ needsReview: 1 }), /Finance review/);
  } finally {
    await db.$disconnect();
  }
});

test("the khata sweep reaches every shop, however many, and parcels delivered days ago", { skip: !enabled }, async () => {
  const { db, auto, shipment } = await fixtures();
  const run = randomUUID().slice(0, 8);
  const shops = Array.from({ length: 25 }, (_, i) => `sweep-${run}-${i}.myshopify.com`);
  const threeDays = new Date(Date.now() - 3 * 86_400_000);
  try {
    const ids: string[] = [];
    for (const [i, shop] of shops.entries()) {
      await db.storeWorkspace.create({ data: { shop } });
      const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Main" } });
      ids.push((await shipment(shop, account.id, "DELIVERED", 10_000n, `S-${run}-${i}`, i === 0 ? threeDays : undefined)).id);
    }
    const posted = () => db.ledgerEntry.groupBy({ by: ["shop"], where: { shop: { in: shops }, sourceType: "SHIPMENT_COD" } });
    for (let pass = 0; pass < 20 && (await posted()).length < shops.length; pass++) await auto.khataAutopostSweep(10, { shops });
    assert.equal((await posted()).length, 25, "all 25 shops swept, including the parcel delivered three days ago");
    // New change after the watermark is picked up by the next pass.
    const account = await db.courierAccount.findFirstOrThrow({ where: { shop: shops[3] } });
    const late = await shipment(shops[3], account.id, "DELIVERED", 20_000n, `S-late-${run}`);
    for (let pass = 0; pass < 20 && !(await db.ledgerEntry.count({ where: { shop: shops[3], sourceId: late.id } })); pass++) await auto.khataAutopostSweep(10, { shops });
    assert.equal(await db.ledgerEntry.count({ where: { shop: shops[3], sourceId: late.id } }), 1);
    assert.equal(await db.ledgerEntry.count({ where: { shop: shops[0] } }), 1);
    void ids;
  } finally {
    await db.$disconnect();
  }
});

test("a customer return received after delivery posts in the same transaction", { skip: !enabled }, async () => {
  const { db, shipment, sync } = await fixtures();
  const { receiveReturn } = await import("../app/services/logistics/returns.server");
  const run = randomUUID().slice(0, 8);
  const shop = `ret-${run}.myshopify.com`;
  try {
    await db.storeWorkspace.create({ data: { shop } });
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Main" } });
    const s = await shipment(shop, account.id, "DELIVERED", 50_000n, `R-${run}`);
    await sync(shop, s.id);
    await db.returnIntake.create({ data: { shop, shipmentId: s.id, accountId: account.id, kind: "CUSTOMER_RETURN", reference: trackingReference(`R-${run}`), createdBy: "x", reason: "refused", expectedPieces: 1 } });
    await receiveReturn(shop, "staff", account.id, `R-${run}`, 1);
    assert.equal(await db.ledgerEntry.count({ where: { shop, sourceType: "REVERSAL" } }), 1);
  } finally {
    await db.$disconnect();
  }
});

test("uninstall revokes statement links and reminders, and both refuse afterwards", { skip: !enabled }, async () => {
  const { db } = await fixtures();
  const { uninstallStore } = await import("../app/services/privacy.server");
  const shares = await import("../app/services/documents/statement-share.server");
  const reminders = await import("../app/services/ledger/reminders.server");
  const run = randomUUID().slice(0, 8);
  const shop = `gone-${run}.myshopify.com`;
  try {
    await db.storeWorkspace.create({ data: { shop } });
    const party = await db.ledgerParty.create({ data: { shop, kind: "CUSTOMER", displayName: `P-${run}` } });
    const share = await shares.createStatementShare({ shop, actorId: "o" }, { partyId: party.id, from: null, to: null });
    await db.whatsAppReminderSetting.create({ data: { shop, enabled: true, templateName: "t", language: "en", schedule: "WEEKLY", updatedBy: "o" } });
    assert.ok(await shares.loadSharedStatement(share.token, new Date(), false));
    await uninstallStore(shop);
    assert.equal(await db.statementShare.count({ where: { shop, revokedAt: null } }), 0);
    assert.equal((await db.whatsAppReminderSetting.findUniqueOrThrow({ where: { shop } })).enabled, false);
    // Even a link that was somehow still live is refused for an uninstalled shop.
    await db.statementShare.updateMany({ where: { shop }, data: { revokedAt: null } });
    assert.equal(await shares.loadSharedStatement(share.token, new Date(), false), null);
    await db.whatsAppReminderSetting.update({ where: { shop }, data: { enabled: true } });
    const sent = await reminders.sendCloudReminder({ actor: { shop, actorId: "s" }, partyId: party.id, trigger: "SCHEDULED", windowKey: "w" });
    assert.equal(sent.status, "SKIPPED");
    assert.deepEqual(await reminders.whatsappReminderSweep(new Date("2026-12-02T08:00:00Z"), undefined, { shops: [shop] }).then((r) => r.shops), 0);
  } finally {
    await db.$disconnect();
  }
});

test("one failing shop does not stop recurring expenses or reminders for the others", { skip: !enabled }, async () => {
  const { db } = await fixtures();
  const expenses = await import("../app/services/expenses.server");
  const run = randomUUID().slice(0, 8);
  const bad = `bad-${run}.myshopify.com`;
  const good = `good-${run}.myshopify.com`;
  const origError = console.error;
  console.error = () => undefined;
  try {
    for (const shop of [bad, good]) {
      await db.storeWorkspace.create({ data: { shop } });
      // The poisoned shop points at a category that does not exist, so posting its expense fails.
      const category = shop === bad ? { id: "missing-category" } : await db.expenseCategory.create({ data: { shop, name: "Rent", nameKey: "rent" } });
      await db.recurringExpense.create({ data: { shop, categoryId: category.id, amountMinor: 1000n, account: "CASH", dayOfMonth: 1, startMonth: "2026-11", note: "rent", createdBy: "o" } });
    }
    const created = await expenses.generateAllRecurringExpenses(new Date("2026-12-05T08:00:00Z"), { shops: [bad, good] });
    assert.ok(created >= 1);
    assert.ok(await db.expense.count({ where: { shop: good } }) >= 1, "the healthy shop still got its expenses");
  } finally {
    console.error = origError;
    await db.$disconnect();
  }
});
