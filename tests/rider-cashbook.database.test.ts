import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres rider handover posts one idempotent cash book entry in the same transaction", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const svc = await import("../app/services/riders/riders.server");
  const cashbook = await import("../app/services/ledger/cashbook.server");
  const run = randomUUID();
  const shop = `rcash-${run}.myshopify.com`;
  const other = `rcash-other-${run}.myshopify.com`;
  const now = new Date();
  let n = 9000;
  const heldCash = async (scope: string, riderId: string, minor: bigint) => {
    n++;
    const order = await db.merchantOrder.create({ data: {
      shop: scope, externalId: `gid://shopify/Order/${n}`, name: `#${n}`, city: "Lahore", source: "SHOPIFY", currency: "PKR",
      totalMinor: minor, orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING",
      readiness: "READY", fulfillmentStatus: "UNFULFILLED",
    } });
    assert.equal((await svc.assignOrders(scope, "staff", riderId, [order.id])).assigned, 1);
    const shipment = await db.shipment.findFirstOrThrow({ where: { shop: scope, orderId: order.id } });
    await db.riderAssignment.updateMany({ where: { shop: scope, shipmentId: shipment.id }, data: { codCollectedMinor: minor, codExpectedMinor: minor, collectedAt: now } });
  };

  try {
    for (const scope of [shop, other]) {
      await db.storeWorkspace.create({ data: { shop: scope } });
      await db.courierAccount.create({ data: { shop: scope, provider: "SELF", label: "Own riders" } });
    }
    const ali = await svc.createRider(shop, "Ali Rider", "");
    const zed = await svc.createRider(other, "Zed Rider", "");
    await heldCash(shop, ali.id, 300000n);
    await heldCash(other, zed.id, 90000n);
    const held = await svc.riderCash(shop, ali.id);
    assert.equal(held.outstandingMinor, 300000n, "fixture should leave the rider holding cash");

    // One handover posts exactly one cash-in entry.
    const nonce = randomUUID();
    const first = await svc.recordHandover(shop, "finance-1", ali.id, 100000n, "evening", nonce);
    assert.equal(first.created, true);
    const rows = await db.cashbookEntry.findMany({ where: { shop } });
    assert.equal(rows.length, 1);
    assert.deepEqual(
      { account: rows[0].account, direction: rows[0].direction, amountMinor: rows[0].amountMinor, category: rows[0].category,
        sourceType: rows[0].sourceType, sourceId: rows[0].sourceId, reference: rows[0].reference, createdBy: rows[0].createdBy },
      { account: "CASH", direction: "IN", amountMinor: 100000n, category: "RIDER_HANDOVER",
        sourceType: "RIDER_HANDOVER", sourceId: first.id, reference: "Rider handover · Ali Rider", createdBy: "finance-1" },
    );

    // Retrying the same nonce returns the prior result and posts nothing.
    const retry = await svc.recordHandover(shop, "finance-1", ali.id, 100000n, "evening", nonce);
    assert.deepEqual(retry, { created: false, id: first.id });
    assert.equal(await db.cashbookEntry.count({ where: { shop } }), 1);
    assert.equal(await db.riderCashHandover.count({ where: { shop } }), 1);

    // The cash book keys on its own source too: a direct repeat of the same source is a no-op.
    const direct = await db.$transaction((tx) => cashbook.postCashFromSource(tx, {
      shop, sourceType: "RIDER_HANDOVER", sourceId: first.id, account: "CASH", direction: "IN", amountMinor: 100000n,
      category: "RIDER_HANDOVER", occurredOn: "2026-12-01", reference: "again", createdBy: "x",
    }));
    assert.equal(direct.created, false);
    assert.equal(await db.cashbookEntry.count({ where: { shop } }), 1);

    // The handover entry shows on the cash book with a readable reference, and cannot be reversed there.
    const book = await cashbook.loadCashbook(shop, "CASH");
    assert.equal(book.position.CASH, "100000");
    assert.equal(book.entries[0].reference, "Rider handover · Ali Rider");
    assert.equal(book.entries[0].sourced, true);
    await assert.rejects(cashbook.reverseCashEntry({ shop, actorId: "finance-1" } as never, rows[0].id, "oops"), /cannot be reversed here/);

    // A failing cash book insert rolls the handover back.
    await db.$executeRawUnsafe(`CREATE FUNCTION "test_cashbook_fail"() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'cashbook insert blocked'; END; $$ LANGUAGE plpgsql`);
    // Scoped to this test's shop: the database is shared with test files running in parallel, whose cash book inserts must not fail.
    await db.$executeRawUnsafe(`CREATE TRIGGER "test_cashbook_fail" BEFORE INSERT ON "CashbookEntry" FOR EACH ROW WHEN (NEW."shop" = '${shop.replace(/'/g, "''")}') EXECUTE FUNCTION "test_cashbook_fail"()`);
    try {
      await assert.rejects(svc.recordHandover(shop, "finance-1", ali.id, 50000n, "", randomUUID()), /cashbook insert blocked/);
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER "test_cashbook_fail" ON "CashbookEntry"`);
      await db.$executeRawUnsafe(`DROP FUNCTION "test_cashbook_fail"()`);
    }
    assert.equal(await db.riderCashHandover.count({ where: { shop } }), 1);
    assert.equal(await db.cashbookEntry.count({ where: { shop } }), 1);

    // Store scoping: another shop's handover never reaches this shop's cash book.
    const theirs = await svc.recordHandover(other, "finance-2", zed.id, 40000n, "", randomUUID());
    assert.equal(theirs.created, true);
    assert.equal((await db.cashbookEntry.findMany({ where: { shop } })).length, 1);
    const otherRows = await db.cashbookEntry.findMany({ where: { shop: other } });
    assert.deepEqual(otherRows.map((row) => row.sourceId), [theirs.id]);
    assert.ok(!(await cashbook.loadCashbook(shop, "CASH")).entries.some((entry) => entry.reference.includes("Zed")));
    // The same source id in two shops does not collide.
    assert.equal((await db.$transaction((tx) => cashbook.postCashFromSource(tx, {
      shop: other, sourceType: "RIDER_HANDOVER", sourceId: first.id, account: "CASH", direction: "IN", amountMinor: 1n,
      category: "RIDER_HANDOVER", occurredOn: "2026-12-01", reference: "x", createdBy: "x",
    }))).created, true);
  } finally {
    for (const scope of [shop, other]) {
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('ledger.allow_redaction', 'on', true)`;
        await tx.cashbookEntry.deleteMany({ where: { shop: scope } });
      });
      await db.riderCashHandover.deleteMany({ where: { shop: scope } });
      await db.riderActionLog.deleteMany({ where: { shop: scope } });
      await db.riderAssignment.deleteMany({ where: { shop: scope } });
      await db.riderAccessToken.deleteMany({ where: { shop: scope } });
      await db.riderCounter.deleteMany({ where: { shop: scope } });
      await db.rider.deleteMany({ where: { shop: scope } });
      await db.shipment.deleteMany({ where: { shop: scope } });
      await db.merchantOrder.deleteMany({ where: { shop: scope } });
      await db.courierAccount.deleteMany({ where: { shop: scope } });
      await db.storeWorkspace.deleteMany({ where: { shop: scope } });
    }
    await db.$disconnect();
  }
});
