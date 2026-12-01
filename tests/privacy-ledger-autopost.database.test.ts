import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";
import { BANK_HEADERS, REMITTANCE_HEADERS } from "../app/services/finance";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Customer redaction scrubs auto-posted courier references, keeps money, and store redaction removes settings", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const auto = await import("../app/services/ledger/autopost.server");
  const ledger = await import("../app/services/ledger/ledger.server");
  const finance = await import("../app/services/finance.server");
  const { redactCustomerOrders, redactStore } = await import("../app/services/privacy.server");
  const run = randomUUID().slice(0, 8);
  const shop = `privauto-${run}.myshopify.com`;
  const actor = { shop, actorId: "finance-1" };
  const now = new Date();
  const base = 81000 + Math.floor(Math.random() * 5000);

  try {
    await db.storeWorkspace.create({ data: { shop } });
    const account = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Main" } });
    const make = async (offset: number, status: string, cod: bigint, tracking: string) => {
      const order = await db.merchantOrder.create({ data: {
        shop, externalId: `gid://shopify/Order/${base + offset}`, name: `#${base + offset}`, city: "Lahore", source: "SHOPIFY", currency: "PKR",
        totalMinor: cod, orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING",
        readiness: "READY", fulfillmentStatus: "UNFULFILLED",
      } });
      const shipment = await db.shipment.create({ data: {
        shop, orderId: order.id, provider: "POSTEX", accountId: account.id, trackingNumber: tracking, status, statusAt: now, codMinor: cod, currency: "PKR",
      } });
      await db.$transaction((tx) => auto.syncShipmentKhata(tx, shop, shipment.id));
      return shipment;
    };
    const mine = await make(1, "DELIVERED", 200_000n, `TRK-MINE-${run}`);
    const gone = await make(2, "DELIVERED", 50_000n, `TRK-GONE-${run}`);
    await make(3, "DELIVERED", 70_000n, `TRK-KEEP-${run}`);

    // Settle mine and keep through a verified remittance; reverse gone's receivable.
    await finance.importRemittances(actor, account.id, [
      REMITTANCE_HEADERS.join(","),
      `pay-${run},2026-11-24,xfer-${run},PKR,row-1-${run},TRK-MINE-${run},200000,0,0,0,0,0,0,200000`,
      `pay-${run},2026-11-24,xfer-${run},PKR,row-3-${run},TRK-KEEP-${run},70000,0,0,0,0,0,0,70000`,
    ].join("\n"));
    await finance.importBankCredits(actor, "HBL", [BANK_HEADERS.join(","), `bank-${run},2026-11-25,xfer-${run},PKR,270000`].join("\n"));
    const remittance = await db.financeRemittance.findFirstOrThrow({ where: { shop } });
    const credit = await db.financeBankCredit.findFirstOrThrow({ where: { shop } });
    await finance.reviewAllocation(actor, { method: "EXACT", requestKey: randomUUID(), remittanceId: remittance.id, bankCreditId: credit.id });
    await db.shipment.update({ where: { id: gone.id }, data: { status: "RETURNED" } });
    await db.$transaction((tx) => auto.syncShipmentKhata(tx, shop, gone.id));
    // Also reverse "mine" so a REVERSAL entry carries its tracking number.
    await db.shipment.update({ where: { id: mine.id }, data: { status: "RETURNED" } });
    await db.$transaction((tx) => auto.syncShipmentKhata(tx, shop, mine.id));
    await ledger.setReversalThreshold({ ...actor, role: "OWNER" }, 100_000n);

    const snapshot = async () => (await db.ledgerEntry.findMany({ where: { shop }, orderBy: { id: "asc" } }));
    const before = await snapshot();
    const mineBefore = before.filter((row) => row.reference.includes(`TRK-MINE-${run}`));
    assert.deepEqual(mineBefore.map((row) => row.sourceType).sort(), ["COURIER_REMITTANCE_ROW", "SHIPMENT_COD"]);
    const keepBefore = before.filter((row) => row.reference.includes(`TRK-KEEP-${run}`));
    assert.ok(keepBefore.length >= 2);
    const net = (rows: typeof before) => rows.reduce((sum, row) => sum + (row.direction === "GAVE" ? row.amountMinor : -row.amountMinor), 0n);

    await redactCustomerOrders(shop, { customer: { id: 555001 }, orders_to_redact: [base + 1] });

    const after = await snapshot();
    assert.equal(after.length, before.length);
    assert.equal(net(after), net(before), "the courier balance is unchanged");
    for (const row of mineBefore) {
      const saved = after.find((entry) => entry.id === row.id)!;
      assert.equal(saved.reference, "Redacted order");
      assert.equal(saved.amountMinor, row.amountMinor);
      assert.equal(saved.direction, row.direction);
    }
    assert.ok(!after.some((row) => row.reference.includes(`TRK-MINE-${run}`) || row.note.includes(`TRK-MINE-${run}`)));
    for (const row of keepBefore) assert.deepEqual(after.find((entry) => entry.id === row.id), row, "another order's entries are untouched");
    assert.ok(after.filter((row) => row.reference.includes(`TRK-GONE-${run}`)).length >= 2);

    await redactStore(shop);
    assert.equal(await db.ledgerSetting.count({ where: { shop } }), 0);
    assert.equal(await db.ledgerEntry.count({ where: { shop } }), 0);
  } finally {
    await redactStore(shop).catch(() => undefined);
    await db.$disconnect();
  }
});
