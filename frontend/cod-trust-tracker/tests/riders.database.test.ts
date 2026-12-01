import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres riders: assignment, token access, idempotent actions, cash and store scoping", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const svc = await import("../app/services/riders/riders.server");
  const run = randomUUID();
  const shop = `riders-${run}.myshopify.com`;
  const other = `riders-other-${run}.myshopify.com`;
  const now = new Date();
  let n = 5000;
  const order = (scope: string, overrides: Record<string, unknown> = {}) => {
    n++;
    return db.merchantOrder.create({ data: {
      shop: scope, externalId: `gid://shopify/Order/${n}`, name: `#${n}`, city: "Lahore", source: "SHOPIFY", currency: "PKR",
      totalMinor: 125099n, orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING",
      readiness: "READY", fulfillmentStatus: "UNFULFILLED", ...overrides,
    } });
  };
  const buyer = "Fixture Buyer Zed";
  const admin = async () => ({
    graphql: async (_query: string, options: { variables: Record<string, unknown> }) => Response.json({ data: {
      nodes: (options.variables.ids as string[]).map((id) => ({
        id, phone: null,
        shippingAddress: { name: buyer, phone: "+923001234567", address1: "12 Fixture Road", address2: null, city: "Lahore", province: "Punjab" },
      })),
    } }),
  });

  try {
    for (const scope of [shop, other]) await db.storeWorkspace.create({ data: { shop: scope } });
    await assert.rejects(svc.assignOrders(shop, "staff", "x", ["y"]), /Self courier account/);
    await db.courierAccount.create({ data: { shop, provider: "SELF", label: "Own riders" } });
    const ali = await svc.createRider(shop, "Ali", "0300 1234567");
    const bilal = await svc.createRider(shop, "Bilal", "");
    const outsider = await svc.createRider(other, "Zed", "");
    assert.equal(ali.phoneHint, "67");
    const [a, b, c] = await Promise.all([order(shop), order(shop), order(shop, { paymentMethod: "PREPAID", paymentStatus: "PAID" })]);
    const foreign = await order(other);

    const first = await svc.assignOrders(shop, "staff", ali.id, [a.id, b.id, c.id, foreign.id]);
    assert.equal(first.assigned, 3);
    assert.equal(first.failures.length, 1);
    const shipments = await db.shipment.findMany({ where: { shop }, orderBy: { trackingNumber: "asc" } });
    assert.deepEqual(shipments.map((row) => row.trackingNumber), ["SELF-1", "SELF-2", "SELF-3"]);
    assert.deepEqual(shipments.map((row) => row.codMinor).sort(), [0n, 125099n, 125099n]);
    assert.equal(await db.shipment.count({ where: { shop: other } }), 0);
    // Already-shipped orders cannot be assigned twice.
    assert.equal((await svc.assignOrders(shop, "staff", ali.id, [a.id])).assigned, 0);
    await assert.rejects(svc.assignOrders(shop, "staff", outsider.id, [a.id]), /active rider/);

    // Reassign before out-for-delivery.
    const sa = shipments.find((row) => row.orderId === a.id)!;
    assert.equal(await svc.reassignShipment(shop, "staff", sa.id, bilal.id), true);
    await assert.rejects(svc.reassignShipment(shop, "staff", sa.id, outsider.id), /active rider/);
    assert.equal(await svc.reassignShipment(shop, "staff", sa.id, ali.id), true);

    // Tokens: only a hash is stored, scoped, expiring and revocable.
    const issued = await svc.issueRiderToken(shop, "staff", ali.id, 24, now);
    const stored = await db.riderAccessToken.findMany({ where: { shop } });
    assert.equal(stored.length, 1);
    assert.ok(!JSON.stringify(stored).includes(issued.token));
    await assert.rejects(svc.issueRiderToken(shop, "staff", ali.id, 200), /48 hours/);
    await assert.rejects(svc.loadRiderBoard("A".repeat(43), { admin }), /not valid/);
    await assert.rejects(svc.authenticateRider(issued.token, new Date(now.getTime() + 25 * 3_600_000)), /not valid/);

    const board = await svc.loadRiderBoard(issued.token, { admin });
    assert.equal(board.parcels.length, 3);
    assert.equal(board.parcels[0].address, "12 Fixture Road, Lahore, Punjab");
    assert.equal(board.parcels[0].phone, "+923001234567");
    assert.equal((await svc.loadRiderBoard(issued.token, { admin: async () => { throw new Error("down"); } })).detailsUnavailable, true);
    // Buyer details are never persisted.
    const dump = JSON.stringify([
      await db.rider.findMany({ where: { shop } }), await db.riderAssignment.findMany({ where: { shop } }),
      await db.riderActionLog.findMany({ where: { shop } }), await db.shipmentEvent.findMany({ where: { shop } }),
    ], (_key, value) => typeof value === "bigint" ? value.toString() : value);
    assert.ok(!dump.includes(buyer) && !dump.includes("1234567") && !dump.includes("Fixture Road"));

    // Rider actions are idempotent and ownership-checked.
    const nonce = randomUUID();
    const out = { shipmentId: sa.id, action: "OUT_FOR_DELIVERY", nonce };
    assert.equal((await svc.performRiderAction(issued.token, out)).duplicate, false);
    assert.equal((await svc.performRiderAction(issued.token, out)).duplicate, true);
    await assert.rejects(svc.reassignShipment(shop, "staff", sa.id, bilal.id), /before it is out/);
    const event = await db.shipmentEvent.findFirstOrThrow({ where: { shop, shipmentId: sa.id, status: "OUT_FOR_DELIVERY" } });
    assert.equal(event.source, "MANUAL");
    assert.equal(event.note, "Rider Ali");
    await assert.rejects(svc.performRiderAction(issued.token, { shipmentId: sa.id, action: "DELIVERED", nonce: randomUUID(), collected: "1000" }), /Expected Rs 1,250.99/);
    await assert.rejects(svc.performRiderAction(issued.token, { shipmentId: sa.id, action: "DELIVERED", nonce: randomUUID(), collected: "abc" }), /rupees/);
    await assert.rejects(svc.performRiderAction(issued.token, { shipmentId: sa.id, action: "FAILED", nonce: randomUUID() }), /why/);
    await svc.performRiderAction(issued.token, { shipmentId: sa.id, action: "FAILED", nonce: randomUUID(), failure: "NOT_REACHABLE" });
    await svc.performRiderAction(issued.token, { shipmentId: sa.id, action: "OUT_FOR_DELIVERY", nonce: randomUUID() });
    const delivery = { shipmentId: sa.id, action: "DELIVERED", nonce: randomUUID(), collected: "1,250.99" };
    const both = await Promise.all([svc.performRiderAction(issued.token, delivery), svc.performRiderAction(issued.token, delivery)]);
    assert.deepEqual(both.map((row) => row.duplicate).sort(), [false, true]);
    assert.equal((await db.shipment.findUniqueOrThrow({ where: { id: sa.id } })).status, "DELIVERED");

    // A rider cannot act on a parcel assigned to someone else or in another store.
    const sb = shipments.find((row) => row.orderId === b.id)!;
    const bilalToken = await svc.issueRiderToken(shop, "staff", bilal.id, 24, now);
    await assert.rejects(svc.performRiderAction(bilalToken.token, { shipmentId: sb.id, action: "OUT_FOR_DELIVERY", nonce: randomUUID() }), /not assigned to you/);

    // Prepaid parcel needs no cash. Short collection needs a reason.
    const sc = shipments.find((row) => row.orderId === c.id)!;
    await svc.performRiderAction(issued.token, { shipmentId: sc.id, action: "OUT_FOR_DELIVERY", nonce: randomUUID() });
    await assert.rejects(svc.performRiderAction(issued.token, { shipmentId: sc.id, action: "DELIVERED", nonce: randomUUID(), collected: "5000", reason: "extra" }), /prepaid/);
    await svc.performRiderAction(issued.token, { shipmentId: sc.id, action: "DELIVERED", nonce: randomUUID() });
    await svc.performRiderAction(issued.token, { shipmentId: sb.id, action: "OUT_FOR_DELIVERY", nonce: randomUUID() });
    await svc.performRiderAction(issued.token, { shipmentId: sb.id, action: "DELIVERED", nonce: randomUUID(), collected: "1000", reason: "Customer short, balance tomorrow" });
    const detail = await svc.riderDetail(shop, ali.id);
    assert.equal(detail?.cash.outstandingMinor, 125099n + 100000n);
    assert.equal(detail?.assignments.find((row) => row.shipmentId === sb.id)?.shortfallReason, "Customer short, balance tomorrow");

    // Handovers: idempotent, never above what is held, store-scoped.
    const handNonce = randomUUID();
    assert.equal((await svc.recordHandover(shop, "finance-1", ali.id, 100000n, "evening", handNonce)).created, true);
    assert.equal((await svc.recordHandover(shop, "finance-1", ali.id, 100000n, "evening", handNonce)).created, false);
    await assert.rejects(svc.recordHandover(shop, "finance-1", ali.id, 125100n, "", randomUUID()), /more than the cash/);
    await assert.rejects(svc.recordHandover(other, "finance-2", ali.id, 100n, "", randomUUID()), /from this store/);
    assert.equal((await svc.riderCash(shop, ali.id)).outstandingMinor, 125099n);
    const list = await svc.listRiders(shop);
    assert.equal(list.find((row) => row.id === ali.id)?.deliveredToday, 3);
    assert.equal(list.find((row) => row.id === ali.id)?.activeParcels, 0);

    // Revoking or deactivating stops access.
    const row = await db.riderAccessToken.findFirstOrThrow({ where: { shop, riderId: bilal.id } });
    assert.equal(await svc.revokeRiderToken(other, bilal.id, row.id), false);
    assert.equal(await svc.revokeRiderToken(shop, bilal.id, row.id), true);
    await assert.rejects(svc.authenticateRider(bilalToken.token), /not valid/);
    await svc.setRiderActive(shop, ali.id, false);
    await assert.rejects(svc.authenticateRider(issued.token), /not valid/);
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
      await db.merchantOrder.deleteMany({ where: { shop: scope } });
      await db.courierAccount.deleteMany({ where: { shop: scope } });
      await db.storeWorkspace.deleteMany({ where: { shop: scope } });
    }
    await db.$disconnect();
  }
});
