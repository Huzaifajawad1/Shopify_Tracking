import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres loadsheets number sequentially, scan once per parcel and dispatch idempotently", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { closeLoadsheet, loadsheetDetail, openLoadsheet, removeLoadsheetItem, scanIntoLoadsheet } = await import("../app/services/dispatch/dispatch.server");
  const run = randomUUID();
  const shop = `dispatch-${run}.myshopify.com`;
  const outside = `dispatch-outside-${run}.myshopify.com`;
  const now = new Date();
  const order = (scope: string, name: string) => db.merchantOrder.create({
    data: {
      shop: scope, externalId: `gid://shopify/Order/${Math.floor(Math.random() * 1e12)}`, name, city: "Karachi", source: "SHOPIFY",
      currency: "PKR", totalMinor: 120000n, orderDate: now, sourceUpdatedAt: now,
      paymentMethod: "COD", paymentStatus: "PENDING", readiness: "READY", fulfillmentStatus: "UNFULFILLED",
    },
  });
  const parcel = async (scope: string, accountId: string, provider: string, name: string, tracking: string, status = "BOOKED") => {
    const created = await order(scope, name);
    return db.shipment.create({
      data: { shop: scope, orderId: created.id, provider, accountId, trackingNumber: tracking, status, statusAt: now, codMinor: 120000n, currency: "PKR", pieces: 2 },
    });
  };
  try {
    const [account, other] = await Promise.all([
      db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "A" } }),
      db.courierAccount.create({ data: { shop, provider: "TCS", label: "B" } }),
    ]);
    const outsideAccount = await db.courierAccount.create({ data: { shop: outside, provider: "POSTEX", label: "A" } });
    const [one, two] = await Promise.all([
      parcel(shop, account.id, "POSTEX", "#1", "CN1"),
      parcel(shop, account.id, "POSTEX", "#2", "CN2"),
      parcel(shop, account.id, "POSTEX", "#3", "CN3", "VOIDED").then(() => null),
      parcel(shop, other.id, "TCS", "#4", "CN4").then(() => null),
    ]);
    await parcel(outside, outsideAccount.id, "POSTEX", "#5", "CN5");

    const [first, again] = await Promise.all([openLoadsheet(shop, "u", account.id), openLoadsheet(shop, "u", account.id)]);
    assert.equal(first.id, again.id);
    assert.match(first.number, /^LS-\d{6}$/);
    const second = await openLoadsheet(shop, "u", other.id);
    assert.equal(Number(second.number.slice(3)), Number(first.number.slice(3)) + 1);

    assert.equal((await scanIntoLoadsheet(shop, "u", first.id, "cn1")).state, "added");
    assert.equal((await scanIntoLoadsheet(shop, "u", first.id, "CN1")).state, "already_scanned");
    const byOrder = await scanIntoLoadsheet(shop, "u", first.id, "#2");
    assert.equal(byOrder.state, "added");
    assert.equal(byOrder.count, 2);
    assert.equal(byOrder.pieces, 4);
    assert.equal(byOrder.codMinor, "240000");
    assert.equal((await scanIntoLoadsheet(shop, "u", first.id, "CN3")).state, "voided");
    assert.equal((await scanIntoLoadsheet(shop, "u", first.id, "CN4")).state, "wrong_account");
    assert.equal((await scanIntoLoadsheet(shop, "u", first.id, "CN5")).state, "not_found");
    assert.equal((await scanIntoLoadsheet(shop, "u", first.id, "CN999")).state, "not_found");
    assert.equal((await scanIntoLoadsheet(shop, "u", second.id, "CN1")).state, "wrong_account");

    await removeLoadsheetItem(shop, first.id, two.id);
    assert.equal((await loadsheetDetail(shop, first.id))?.items.length, 1);
    assert.equal((await scanIntoLoadsheet(shop, "u", first.id, "CN2")).state, "added");

    await assert.rejects(() => closeLoadsheet(shop, "u", first.id, "", ""), /Enter the name/);
    await assert.rejects(() => closeLoadsheet(outside, "u", first.id, "Rider", ""), /Choose a loadsheet/);
    await closeLoadsheet(shop, "u", first.id, "Rider Ali", "morning run");
    const statuses = await db.shipment.findMany({ where: { shop, id: { in: [one.id, two.id] } }, select: { status: true } });
    assert.deepEqual(statuses.map((row) => row.status), ["DISPATCHED", "DISPATCHED"]);
    assert.match(await closeLoadsheet(shop, "u", first.id, "Rider Ali", ""), /already closed/);
    await assert.rejects(() => scanIntoLoadsheet(shop, "u", first.id, "CN1"), /closed/);
    assert.ok((await loadsheetDetail(shop, first.id))?.sheet.closedAt);
    assert.equal(await loadsheetDetail(outside, first.id), null);

    const next = await openLoadsheet(shop, "u", account.id);
    assert.notEqual(next.id, first.id);
    assert.equal((await scanIntoLoadsheet(shop, "u", next.id, "CN1")).state, "already_dispatched");
  } finally {
    for (const scope of [shop, outside]) {
      await db.loadsheetItem.deleteMany({ where: { shop: scope } });
      await db.loadsheet.deleteMany({ where: { shop: scope } });
      await db.loadsheetCounter.deleteMany({ where: { shop: scope } });
      await db.merchantOrder.deleteMany({ where: { shop: scope } });
      await db.courierAccount.deleteMany({ where: { shop: scope } });
    }
    await db.$disconnect();
  }
});
