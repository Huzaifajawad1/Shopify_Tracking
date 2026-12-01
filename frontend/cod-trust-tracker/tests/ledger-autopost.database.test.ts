import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";
import { BANK_HEADERS, REMITTANCE_HEADERS } from "../app/services/finance";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres khata auto-posts courier COD, settlements and bank credits idempotently", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const auto = await import("../app/services/ledger/autopost.server");
  const ledger = await import("../app/services/ledger/ledger.server");
  const finance = await import("../app/services/finance.server");
  const { balanceMinor } = await import("../app/services/ledger/ledger");
  const run = randomUUID().slice(0, 8);
  const shop = `autopost-${run}.myshopify.com`;
  const other = `autopost-other-${run}.myshopify.com`;
  const actor = { shop, actorId: "finance-1" };
  const now = new Date();
  let n = 70000;

  const shipment = async (scope: string, accountId: string, provider: string, status: string, codMinor: bigint, tracking: string) => {
    n++;
    const order = await db.merchantOrder.create({ data: {
      shop: scope, externalId: `gid://shopify/Order/${n}`, name: `#${n}`, city: "Lahore", source: "SHOPIFY", currency: "PKR",
      totalMinor: codMinor, orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING",
      readiness: "READY", fulfillmentStatus: "UNFULFILLED",
    } });
    return db.shipment.create({ data: {
      shop: scope, orderId: order.id, provider, accountId, trackingNumber: tracking, status, statusAt: now, codMinor, currency: "PKR",
    } });
  };
  const sync = (scope: string, id: string) => db.$transaction((tx) => auto.syncShipmentKhata(tx, scope, id));
  const entries = (scope: string, sourceType?: string) => db.ledgerEntry.findMany({
    where: { shop: scope, ...(sourceType ? { sourceType: sourceType as "SHIPMENT_COD" } : {}) }, orderBy: { createdAt: "asc" },
  });
  const courierNet = async (scope: string, accountId: string) => {
    const party = await db.ledgerParty.findUniqueOrThrow({ where: { shop_courierAccountId: { shop: scope, courierAccountId: accountId } } });
    return { party, net: balanceMinor((await db.ledgerEntry.findMany({ where: { shop: scope, partyId: party.id } })).map((row) => ({ direction: row.direction, amountMinor: row.amountMinor }))) };
  };

  try {
    for (const scope of [shop, other]) await db.storeWorkspace.create({ data: { shop: scope } });
    const postex = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Main" } });
    const rider = await db.courierAccount.create({ data: { shop, provider: "SELF", label: "Own riders" } });
    const otherAccount = await db.courierAccount.create({ data: { shop: other, provider: "POSTEX", label: "Main" } });

    // Delivered COD posts once on the courier party; a second sync adds nothing.
    const a = await shipment(shop, postex.id, "POSTEX", "DELIVERED", 250_000n, `TRK-A-${run}`);
    assert.equal(await sync(shop, a.id), "posted");
    assert.equal(await sync(shop, a.id), "unchanged");
    const [codEntry] = await entries(shop, "SHIPMENT_COD");
    assert.equal((await entries(shop)).length, 1);
    assert.equal(codEntry.direction, "GAVE");
    assert.equal(codEntry.amountMinor, 250_000n);
    assert.equal(codEntry.sourceId, a.id);
    assert.match(codEntry.reference, new RegExp(`^#\\d+ · TRK-A-${run}$`));
    const { party, net } = await courierNet(shop, postex.id);
    assert.equal(party.kind, "COURIER");
    assert.equal(net, 250_000n);
    assert.equal(await db.ledgerParty.count({ where: { shop, kind: "CUSTOMER" } }), 0, "buyers never become parties");

    // Own-rider parcels, zero COD and non-delivered parcels post nothing.
    const own = await shipment(shop, rider.id, "SELF", "DELIVERED", 90_000n, `TRK-S-${run}`);
    const zero = await shipment(shop, postex.id, "POSTEX", "DELIVERED", 0n, `TRK-Z-${run}`);
    const transit = await shipment(shop, postex.id, "POSTEX", "IN_TRANSIT", 70_000n, `TRK-T-${run}`);
    for (const row of [own, zero, transit]) assert.notEqual(await sync(shop, row.id), "posted");
    assert.equal((await entries(shop)).length, 1);
    assert.equal(await db.cashbookEntry.count({ where: { shop } }), 0);

    // A return reverses once, append-only; a second sync adds nothing.
    await db.shipment.update({ where: { id: a.id }, data: { status: "RETURNED" } });
    assert.equal(await sync(shop, a.id), "reversed");
    assert.equal(await sync(shop, a.id), "unchanged");
    assert.equal((await courierNet(shop, postex.id)).net, 0n);
    const afterReturn = await entries(shop);
    assert.equal(afterReturn.length, 2);
    assert.equal(afterReturn[1].reversesEntryId, codEntry.id);
    assert.equal(afterReturn[1].sourceType, "REVERSAL");

    // A customer return received after delivery reverses too.
    const b = await shipment(shop, postex.id, "POSTEX", "DELIVERED", 100_000n, `TRK-B-${run}`);
    await sync(shop, b.id);
    await db.returnIntake.create({ data: {
      shop, shipmentId: b.id, accountId: postex.id, kind: "CUSTOMER_RETURN", reference: `RET-${run}`, status: "RECEIVED",
      expectedPieces: 1, createdBy: "ops", reason: "Customer returned",
    } });
    assert.equal(await sync(shop, b.id), "reversed");
    assert.equal((await courierNet(shop, postex.id)).net, 0n);

    // A person who reverses an auto posting by hand is respected: it is not posted again.
    const m = await shipment(shop, postex.id, "POSTEX", "DELIVERED", 40_000n, `TRK-M-${run}`);
    await sync(shop, m.id);
    const manual = await db.ledgerEntry.findFirstOrThrow({ where: { shop, sourceId: m.id } });
    await ledger.reverseEntry(actor, manual.id, "Courier disputes this parcel");
    assert.equal(await sync(shop, m.id), "unchanged");

    // Remittance settlement and bank verification.
    const e = await shipment(shop, postex.id, "POSTEX", "DELIVERED", 200_000n, `TRK-E-${run}`);
    const f = await shipment(shop, postex.id, "POSTEX", "DELIVERED", 100_000n, `TRK-F-${run}`);
    await sync(shop, e.id); await sync(shop, f.id);
    const owedBefore = (await courierNet(shop, postex.id)).net;
    assert.equal(owedBefore, 300_000n);
    await finance.importRemittances(actor, postex.id, [
      REMITTANCE_HEADERS.join(","),
      `pay-${run},2026-11-24,xfer-${run},PKR,row-e-${run},TRK-E-${run},200000,10000,0,0,0,0,0,190000`,
      `pay-${run},2026-11-24,xfer-${run},PKR,row-f-${run},TRK-F-${run},90000,0,0,0,0,0,0,90000`,
      `pay-${run},2026-11-24,xfer-${run},PKR,row-g-${run},TRK-UNKNOWN-${run},50000,0,0,0,0,0,0,50000`,
    ].join("\n"));
    const remittance = await db.financeRemittance.findFirstOrThrow({ where: { shop } });
    await db.$transaction((tx) => auto.syncRemittanceKhata(tx, shop, remittance.id));
    assert.equal((await entries(shop, "COURIER_REMITTANCE_ROW")).length, 0, "an unverified remittance claim posts nothing");
    assert.equal(await db.cashbookEntry.count({ where: { shop } }), 0, "a courier claim never posts to the bank book");

    await finance.importBankCredits(actor, "HBL", [BANK_HEADERS.join(","), `bank-${run},2026-11-25,xfer-${run},PKR,330000`].join("\n"));
    const credit = await db.financeBankCredit.findFirstOrThrow({ where: { shop } });
    const allocate = () => finance.reviewAllocation(actor, { method: "EXACT", requestKey: randomUUID(), remittanceId: remittance.id, bankCreditId: credit.id });
    const first = await allocate();
    assert.match(first?.khata ?? "", /1 remittance row\(s\) settled/);
    assert.match(first?.khata ?? "", /2 row\(s\) left in Finance review/);
    const settlements = await entries(shop, "COURIER_REMITTANCE_ROW");
    assert.equal(settlements.length, 1, "only the exactly matched row settles; mismatched and unknown rows stay in review");
    assert.equal(settlements[0].direction, "GOT");
    assert.equal(settlements[0].amountMinor, 200_000n);
    assert.match(settlements[0].note, new RegExp(`remittance ${remittance.id} row`));
    assert.equal((await courierNet(shop, postex.id)).net, owedBefore - 200_000n);
    const bank = await db.cashbookEntry.findMany({ where: { shop } });
    assert.equal(bank.length, 1);
    assert.deepEqual(
      { account: bank[0].account, direction: bank[0].direction, amountMinor: bank[0].amountMinor, sourceType: bank[0].sourceType, sourceId: bank[0].sourceId },
      { account: "BANK", direction: "IN", amountMinor: 330_000n, sourceType: "BANK_CREDIT", sourceId: credit.id },
    );
    // Idempotent re-sync and rebuild.
    await db.$transaction(async (tx) => { await auto.syncAllocationKhata(tx, shop, remittance.id, credit.id); });
    assert.equal(await db.cashbookEntry.count({ where: { shop } }), 1);
    assert.equal((await entries(shop, "COURIER_REMITTANCE_ROW")).length, 1);

    // Undoing the match reverses both.
    const allocation = await db.financeAllocation.findFirstOrThrow({ where: { shop, reversedAt: null } });
    const undone = await finance.reverseAllocation(actor, allocation.id, "Wrong bank credit");
    assert.match(undone?.khata ?? "", /1 settlement\(s\) reversed/);
    assert.match(undone?.khata ?? "", /1 bank posting\(s\) reversed/);
    assert.equal((await courierNet(shop, postex.id)).net, owedBefore);
    const bankRows = await db.cashbookEntry.findMany({ where: { shop }, orderBy: { createdAt: "asc" } });
    assert.equal(bankRows.length, 2);
    assert.equal(bankRows[1].direction, "OUT");
    assert.equal(bankRows[1].reversesId, bankRows[0].id);
    // Matching again posts a fresh generation, once.
    await allocate();
    assert.equal(await db.cashbookEntry.count({ where: { shop } }), 3);
    assert.equal((await courierNet(shop, postex.id)).net, owedBefore - 200_000n);

    // Backfill only creates what is missing.
    const h = await shipment(shop, postex.id, "POSTEX", "DELIVERED", 11_000n, `TRK-H-${run}`);
    const i = await shipment(shop, postex.id, "POSTEX", "DELIVERED", 12_000n, `TRK-I-${run}`);
    const before = (await entries(shop)).length;
    const cash = await db.cashbookEntry.count({ where: { shop } });
    const rebuilt = await auto.rebuildKhataPostings(shop);
    assert.equal(rebuilt.codPosted, 2);
    assert.equal((await entries(shop)).length, before + 2);
    assert.equal(await db.cashbookEntry.count({ where: { shop } }), cash);
    const again = await auto.rebuildKhataPostings(shop);
    assert.equal(again.codPosted + again.codReversed + again.settled + again.settlementReversed + again.bankPosted + again.bankReversed, 0);
    assert.equal((await entries(shop)).length, before + 2);
    assert.ok(await db.ledgerEntry.findFirst({ where: { shop, sourceId: h.id } }) && await db.ledgerEntry.findFirst({ where: { shop, sourceId: i.id } }));

    // Store scoping: another shop never sees or posts these, and cannot sync them.
    assert.equal(await sync(other, h.id), "skipped");
    assert.equal((await entries(other)).length, 0);
    const o = await shipment(other, otherAccount.id, "POSTEX", "DELIVERED", 5_000n, `TRK-O-${run}`);
    assert.equal((await auto.rebuildKhataPostings(other)).codPosted, 1);
    assert.equal((await entries(other)).length, 1);
    assert.equal((await courierNet(other, otherAccount.id)).net, 5_000n);
    assert.notEqual((await courierNet(other, otherAccount.id)).party.id, party.id);
    assert.equal(o.shop, other);

    // Duplicate entry and credit-limit warnings, plus the audit list and reversal threshold.
    const customer = await ledger.createParty(actor, {
      kind: "CUSTOMER", displayName: "Ali Traders", phone: "", whatsappOptIn: false, supplierId: "", creditLimitMinor: 100_000n, notes: "",
    });
    const base = {
      partyId: customer.id, direction: "GAVE" as const, amountMinor: 150_000n, occurredOn: "2026-11-10", method: "CASH" as const,
      reference: "", dueOn: null, note: "", cashAccount: null,
    };
    const one = await ledger.recordEntry(actor, { ...base, nonce: `form:one-${run}-aaaa` });
    assert.ok("warning" in one && /above the credit limit of Rs 1,000/.test(one.warning ?? ""), "credit limit warns but does not block");
    const dupe = await ledger.recordEntry(actor, { ...base, nonce: `form:two-${run}-aaaa` });
    assert.ok("duplicate" in dupe && dupe.duplicate);
    assert.equal(await db.ledgerEntry.count({ where: { shop, partyId: customer.id } }), 1);
    const forced = await ledger.recordEntry(actor, { ...base, nonce: `form:two-${run}-aaaa`, confirmDuplicate: true });
    assert.ok(!("duplicate" in forced));
    assert.equal(await db.ledgerEntry.count({ where: { shop, partyId: customer.id } }), 2);
    const quiet = await ledger.recordEntry(actor, { ...base, amountMinor: 1_000n, nonce: `form:three-${run}-aaaa` });
    assert.ok(!("duplicate" in quiet));

    const audit = await ledger.loadAudit(shop, { partyId: customer.id, from: null, to: null });
    assert.equal(audit.entries.length, 3);
    assert.ok(audit.entries.every((row) => row.actor === "finance-1" && row.action === "Created" && row.partyId === customer.id));
    const courierAudit = await ledger.loadAudit(shop, { partyId: party.id, from: "2020-01-01", to: "2099-01-01" });
    assert.ok(courierAudit.entries.some((row) => row.action === "Reversal" && row.actor === auto.AUTOPOST_ACTOR));
    assert.ok(courierAudit.entries.some((row) => row.reversal?.actor === "finance-1"), "manual reversal shows who reversed it");
    assert.equal((await ledger.loadAudit(other, { partyId: customer.id, from: null, to: null })).entries.length, 0);

    await assert.rejects(ledger.setReversalThreshold({ ...actor, role: "FINANCE" }, 100_000n), /owner/);
    await ledger.setReversalThreshold({ ...actor, role: "OWNER" }, 100_000n);
    const big = await db.ledgerEntry.findFirstOrThrow({ where: { shop, partyId: customer.id, amountMinor: 150_000n } });
    await assert.rejects(ledger.reverseEntry({ ...actor, role: "OPERATIONS" }, big.id, "Entered twice"), /owner or finance/);
    assert.match((await ledger.reverseEntry({ ...actor, role: "FINANCE" }, big.id, "Entered twice")).message, /reversed/);
  } finally {
    await db.$disconnect();
  }
});
