import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("customer redaction anonymises order-linked khata rows and keeps balances", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const ledger = await import("../app/services/ledger/ledger.server");
  const { redactCustomerOrders } = await import("../app/services/privacy.server");
  const run = randomUUID().slice(0, 8);
  const shop = `redact-${run}.myshopify.com`;
  const other = `redact-other-${run}.myshopify.com`;
  const stamp = new Date("2026-11-10T08:00:00Z");
  const actor = { shop, actorId: "staff-1" };
  const orderData = (tenant: string, externalId: string, name: string) => ({
    shop: tenant, externalId, name, source: "web", currency: "PKR", totalMinor: 250_000n,
    paymentMethod: "PREPAID" as const, paymentStatus: "PAID" as const, orderDate: stamp, sourceUpdatedAt: stamp,
  });
  const party = (a: { shop: string; actorId: string }, displayName: string, phone: string) => ledger.createParty(a, {
    kind: "CUSTOMER", displayName, phone, whatsappOptIn: false, supplierId: "", creditLimitMinor: null, notes: "",
  });
  try {
    const gid = "gid://shopify/Order/9000001";
    const keepGid = "gid://shopify/Order/9000002";
    const order = await db.merchantOrder.create({ data: orderData(shop, gid, "#9001") });
    const keepOrder = await db.merchantOrder.create({ data: orderData(shop, keepGid, "#9002") });
    const otherOrder = await db.merchantOrder.create({ data: orderData(other, gid, "#9001") });
    const buyer = await party(actor, "Ali Raza", "0300 1234567");
    const bystander = await party(actor, "Sara Khan", "0301 7654321");
    const otherParty = await party({ shop: other, actorId: "staff-2" }, "Ali Raza", "0300 1234567");

    await ledger.postOrder(actor, { partyId: buyer.id, orderRef: order.id, dueOn: null, allowCod: false });
    await ledger.postOrder(actor, { partyId: bystander.id, orderRef: keepOrder.id, dueOn: null, allowCod: false });
    await ledger.postOrder({ shop: other, actorId: "staff-2" }, { partyId: otherParty.id, orderRef: otherOrder.id, dueOn: null, allowCod: false });
    const balanceBefore = await ledger.partyBalance(db, shop, buyer.id);
    assert.equal(balanceBefore, 250_000n);

    await redactCustomerOrders(shop, { customer: { id: 77, phone: "+92 300 1234567" }, orders_to_redact: [9000001] });

    const entries = await db.ledgerEntry.findMany({ where: { shop, partyId: buyer.id } });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].reference, "Redacted order");
    assert.match(entries[0].sourceId ?? "", /^redacted:[0-9a-f]{64}$/);
    assert.ok(!(entries[0].sourceId ?? "").includes(order.id));
    assert.equal(await ledger.partyBalance(db, shop, buyer.id), balanceBefore);
    const redacted = await db.ledgerParty.findUniqueOrThrow({ where: { id: buyer.id } });
    assert.match(redacted.displayName, /^Redacted customer/);
    assert.equal(redacted.phoneRef, null);
    assert.equal(redacted.phoneHint, null);

    const untouched = await db.ledgerEntry.findFirstOrThrow({ where: { shop, partyId: bystander.id } });
    assert.equal(untouched.reference, "#9002");
    assert.equal(untouched.sourceId, keepOrder.id);
    assert.equal((await db.ledgerParty.findUniqueOrThrow({ where: { id: bystander.id } })).displayName, "Sara Khan");
    const foreign = await db.ledgerEntry.findFirstOrThrow({ where: { shop: other } });
    assert.equal(foreign.reference, "#9001");
    assert.equal(foreign.sourceId, otherOrder.id);
    assert.equal((await db.ledgerParty.findUniqueOrThrow({ where: { id: otherParty.id } })).displayName, "Ali Raza");

    // Outside the redaction transaction the ledger stays append-only.
    await assert.rejects(db.ledgerEntry.updateMany({ where: { shop }, data: { reference: "x" } }), /append-only/);
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('ledger.allow_redaction', 'on', true)`;
      await tx.ledgerEntry.updateMany({ where: { shop, partyId: buyer.id }, data: { amountMinor: 1n } });
    }), /append-only/);
  } finally {
    await db.$executeRaw`SELECT set_config('ledger.allow_redaction', 'on', false)`;
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('ledger.allow_redaction', 'on', true)`;
      for (const tenant of [shop, other]) {
        await tx.ledgerEntry.deleteMany({ where: { shop: tenant } });
        await tx.ledgerParty.deleteMany({ where: { shop: tenant } });
        await tx.merchantOrder.deleteMany({ where: { shop: tenant } });
        await tx.redactedOrder.deleteMany({ where: { shop: tenant } });
        await tx.commerceSettings.deleteMany({ where: { shop: tenant } });
      }
    });
    await db.$disconnect();
  }
});
