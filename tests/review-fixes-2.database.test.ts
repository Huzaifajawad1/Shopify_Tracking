import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";
const now = new Date();

async function base(kind: string) {
  const { default: db } = await import("../app/db.server");
  const shop = `${kind}-${randomUUID().slice(0, 8)}.myshopify.com`;
  await db.storeWorkspace.create({ data: { shop } });
  let n = Math.floor(Math.random() * 900_000) + 10_000;
  const order = (extra: Record<string, unknown> = {}) => {
    n++;
    return db.merchantOrder.create({ data: {
      shop, externalId: `gid://shopify/Order/${n}`, name: `#${n}`, city: "Lahore", source: "SHOPIFY", currency: "PKR", totalMinor: 100_000n,
      orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING", readiness: "READY", fulfillmentStatus: "UNFULFILLED", ...extra,
    } });
  };
  return { db, shop, order };
}

test("tracking refresh survives one bad consignment number; payment refresh skips only the failing account", { skip: !enabled }, async () => {
  const { db, shop, order } = await base("trk");
  const { runTrackRefresh, runPaymentRefresh } = await import("../app/services/couriers/tracking-sync.server");
  const { CourierRequestError } = await import("../app/services/couriers/http.server");
  try {
    const make = (label: string) => db.courierAccount.create({ data: { shop, provider: "POSTEX", label, tokenCiphertext: "x", connectionStatus: "VERIFIED" } });
    const [one, two] = [await make("One"), await make("Two")];
    const ship = async (accountId: string, tracking: string, status: string) => db.shipment.create({ data: {
      shop, orderId: (await order()).id, provider: "POSTEX", accountId, trackingNumber: tracking, status, statusAt: now, codMinor: 100_000n, currency: "PKR",
    } });
    await ship(one.id, "GOOD1", "IN_TRANSIT"); await ship(one.id, "MISSING", "IN_TRANSIT"); await ship(one.id, "BROKEN", "IN_TRANSIT"); await ship(one.id, "GOOD2", "IN_TRANSIT");
    const calls: string[] = [];
    const failure = await runTrackRefresh(shop, { connectorFor: () => ({
      track: async (number: string) => {
        calls.push(number);
        if (number === "MISSING") throw new CourierRequestError("POSTEX could not find this record for the merchant account.", { status: 404 });
        if (number === "BROKEN") throw new CourierRequestError("POSTEX could not complete the request. Try again later.", { ambiguous: true });
        return { status: "DELIVERED", rawStatus: "Delivered" };
      },
    }) as never });
    assert.deepEqual(calls.sort(), ["BROKEN", "GOOD1", "GOOD2", "MISSING"], "every number was tried");
    assert.deepEqual((await db.shipment.findMany({ where: { shop, status: "DELIVERED" } })).map((row) => row.trackingNumber).sort(), ["GOOD1", "GOOD2"]);
    assert.match(failure ?? "", /BROKEN/);
    assert.doesNotMatch(failure ?? "", /MISSING/, "not found means no data yet, not a failure");

    // Payments: account One is rejected, account Two still refreshes.
    await db.shipment.deleteMany({ where: { shop } });
    await ship(one.id, "P-ONE", "DELIVERED"); await ship(two.id, "P-TWO", "DELIVERED");
    const asked: string[] = [];
    const paid = await runPaymentRefresh(shop, { connectorFor: (account: { id: string }) => ({
      paymentStatus: async (number: string) => {
        asked.push(number);
        if (account.id === one.id) throw new CourierRequestError("POSTEX did not authorize this merchant account.", { status: 401 });
        return { settledByProvider: true, settlementDate: null, upfrontReference: null, reserveReference: null };
      },
    }) as never });
    assert.ok(asked.includes("P-TWO"), "the other account was still refreshed");
    assert.match(paid ?? "", /did not authorize/);
    const failed = await db.courierAccount.findUniqueOrThrow({ where: { id: one.id } });
    assert.equal(failed.connectionStatus, "ERROR");
    assert.equal(failed.directBookingEnabled, false);
    assert.equal((await db.courierAccount.findUniqueOrThrow({ where: { id: two.id } })).connectionStatus, "VERIFIED");
  } finally {
    await db.$disconnect();
  }
});

test("a changed order clears its COD override and writes an audit row", { skip: !enabled }, async () => {
  const { db, shop, order } = await base("ovr");
  const orders = await import("../app/services/orders.server");
  try {
    const o = await order({ paymentMethod: "COD", paymentMethodOverride: "COD", totalMinor: 100_000n });
    await db.bookingPreference.create({ data: { shop, orderId: o.id, codOverrideMinor: 60_000n, codOverrideReason: "MERCHANT_ADJUSTMENT", updatedBy: "staff" } });
    const raw = (amount: string, updatedAt: Date) => ({
      id: o.externalId, name: o.name, sourceName: "web", processedAt: now.toISOString(), updatedAt: updatedAt.toISOString(), cancelledAt: null,
      displayFinancialStatus: "PENDING", displayFulfillmentStatus: "UNFULFILLED", paymentGatewayNames: ["Cash on Delivery (COD)"], shippingAddress: { city: "Lahore" },
      currentTotalPriceSet: { shopMoney: { amount, currencyCode: "PKR" } }, lineItems: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    });
    const admin = (data: unknown) => ({ graphql: async () => Response.json({ data: { order: data } }) }) as never;
    // Unchanged total: the override stays.
    await orders.syncShopifyOrder(admin(raw("1000.00", new Date(now.getTime() + 1000))), shop, o.externalId);
    assert.equal((await db.bookingPreference.findUniqueOrThrow({ where: { shop_orderId: { shop, orderId: o.id } } })).codOverrideMinor, 60_000n);
    // Changed total: the override is cleared with an audit row.
    await orders.syncShopifyOrder(admin(raw("1200.00", new Date(now.getTime() + 2000))), shop, o.externalId);
    const pref = await db.bookingPreference.findUniqueOrThrow({ where: { shop_orderId: { shop, orderId: o.id } } });
    assert.equal(pref.codOverrideMinor, null);
    const audit = await db.bookingEditAudit.findFirstOrThrow({ where: { shop, orderId: o.id } });
    assert.equal(audit.reason, "override cleared: order changed");
    assert.equal(audit.oldValue, "60000");
  } finally {
    await db.$disconnect();
  }
});

test("LOW fixes: invoice reversal blocked, archived receivables, phone number unique, redaction revokes links, stock paging, rebook checks", { skip: !enabled }, async () => {
  const { db, shop, order } = await base("low");
  const { reverseEntry } = await import("../app/services/ledger/ledger.server");
  const reports = await import("../app/services/reports.server");
  const support = await import("../app/services/support.server");
  const shares = await import("../app/services/documents/statement-share.server");
  const { redactCustomerOrders } = await import("../app/services/privacy.server");
  const { rebookOrder } = await import("../app/services/couriers/booking.server");
  try {
    // (b) INVOICE entries.
    const party = await db.ledgerParty.create({ data: { shop, kind: "CUSTOMER", displayName: "Zed" } });
    const entry = await db.ledgerEntry.create({ data: {
      shop, partyId: party.id, direction: "GAVE", amountMinor: 5_000n, occurredOn: new Date("2026-12-01T00:00:00Z"), method: "OTHER", reference: "INV-1",
      sourceType: "INVOICE", sourceId: "inv-1", createdBy: "x",
    } as never });
    await assert.rejects(reverseEntry({ shop, actorId: "a" }, entry.id, "mistake"), /Void the invoice/i);
    assert.equal(await db.ledgerEntry.count({ where: { shop, sourceType: "REVERSAL" } }), 0);

    // (f) An archived party that still has a balance stays in the receivables report.
    await db.ledgerParty.update({ where: { id: party.id }, data: { archivedAt: new Date() } });
    const receivables = await reports.readReceivables(shop);
    assert.equal(receivables.totalMinor, 5_000n);
    assert.equal(receivables.rows[0].archived, true);

    // (a) One WhatsApp phone number per store, with a friendly message.
    const setup = { phoneNumberId: `${Math.floor(1+Math.random()*8)}${String(Math.floor(Math.random() * 1e14)).padStart(14, "0")}`, graphVersion: "v21.0", templateName: "order_confirmation", language: "en", usesOrderName: false, accessToken: "x".repeat(24) };
    assert.equal(await support.saveWhatsAppSetup(shop, setup), true);
    const other = `low2-${randomUUID().slice(0, 8)}.myshopify.com`;
    await assert.rejects(support.saveWhatsAppSetup(other, setup), (error: unknown) => error instanceof Response && error.status === 409 && /another store/.test(support.whatsappNumberTakenMessage));
    await db.whatsAppConnection.deleteMany({ where: { shop } });

    // (c) Redaction revokes the redacted party's statement links.
    const { protectedReference } = await import("../app/services/secrets.server");
    const { phoneContext } = await import("../app/services/ledger/ledger.server");
    const redacted = await db.ledgerParty.create({ data: { shop, kind: "CUSTOMER", displayName: "Red", phoneRef: protectedReference("923001234567", phoneContext(shop)) } });
    const share = await shares.createStatementShare({ shop, actorId: "o" }, { partyId: redacted.id, from: null, to: null });
    const kept = await shares.createStatementShare({ shop, actorId: "o" }, { partyId: party.id, from: null, to: null });
    const o = await order();
    await redactCustomerOrders(shop, { customer: { id: 1, phone: "+923001234567" }, orders_to_redact: [Number(o.externalId.split("/").pop())] });
    assert.equal(await shares.loadSharedStatement(share.token, new Date(), false), null, "the redacted party's link is dead");
    assert.equal(await db.statementShare.count({ where: { shop, partyId: redacted.id, revokedAt: null } }), 0);
    assert.equal(await db.statementShare.count({ where: { shop, partyId: party.id, revokedAt: null } }), 1);
    void kept;

    // (e) Stock valuation pages through all locations and flags truncation when it cannot.
    const levelsPage = (count: number, more: boolean) => ({ nodes: Array.from({ length: count }, () => ({ location: { isActive: true }, quantities: [{ name: "available", quantity: 1 }] })), pageInfo: { hasNextPage: more, endCursor: more ? "c" : null } });
    let extra = 0;
    const admin = { graphql: async (query: string) => {
      if (query.includes("ReportInventoryLevels")) {
        extra++;
        return Response.json({ data: { inventoryItem: { inventoryLevels: levelsPage(10, extra < 2) } } });
      }
      return Response.json({ data: { inventoryItems: { nodes: [{ id: "gid://shopify/InventoryItem/1", sku: "A", tracked: true, variants: { nodes: [{ displayName: "A" }] }, inventoryLevels: levelsPage(25, true) }], pageInfo: { hasNextPage: false, endCursor: null } } } });
    } };
    const snapshot = await reports.readInventorySnapshot(admin as never);
    assert.equal(snapshot.items[0].quantity, 45, "25 + 10 + 10 locations counted");
    assert.equal(snapshot.truncated, false);
    const endless = { graphql: async (query: string) => query.includes("ReportInventoryLevels")
      ? Response.json({ data: { inventoryItem: { inventoryLevels: levelsPage(1, true) } } })
      : Response.json({ data: { inventoryItems: { nodes: [{ id: "gid://shopify/InventoryItem/2", sku: "B", tracked: true, variants: { nodes: [] }, inventoryLevels: levelsPage(25, true) }], pageInfo: { hasNextPage: false, endCursor: null } } } }) };
    assert.equal((await reports.readInventorySnapshot(endless as never)).truncated, true);

    // (d) Rebook validates the account first, allows a RETURNED parcel and explains a failed delivery.
    const booked = await order();
    const off = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "Off", tokenCiphertext: "x", connectionStatus: "VERIFIED", directBookingEnabled: false } });
    const on = await db.courierAccount.create({ data: { shop, provider: "POSTEX", label: "On", tokenCiphertext: "x", connectionStatus: "VERIFIED", directBookingEnabled: true } });
    await db.courierBookingAttempt.create({ data: { shop, orderId: booked.id, accountId: on.id, idempotencyKey: randomUUID(), requestChecksum: "c", state: "BOOKED", trackingNumber: "RB-1", createdBy: "a" } });
    const parcel = await db.shipment.create({ data: { shop, orderId: booked.id, provider: "POSTEX", accountId: on.id, trackingNumber: "RB-1", status: "DELIVERY_FAILED", statusAt: now, codMinor: 100_000n, currency: "PKR" } });
    await assert.rejects(rebookOrder(shop, "a", booked.id, off.id), /Direct booking is not enabled/);
    await assert.rejects(rebookOrder(shop, "a", booked.id, "no-such-account"), /active courier account/);
    assert.equal(await db.bookingRebookLink.count({ where: { shop } }), 0, "nothing is linked for an invalid account");
    await assert.rejects(rebookOrder(shop, "a", booked.id, on.id), /may still be in transit/);
    assert.equal((await db.courierBookingAttempt.findFirstOrThrow({ where: { shop, orderId: booked.id } })).state, "BOOKED", "a refused rebook changes nothing");
    await db.shipment.update({ where: { id: parcel.id }, data: { status: "RETURNED" } });
    const queued = await rebookOrder(shop, "a", booked.id, on.id);
    assert.ok(queued.batchToken);
    assert.equal(await db.bookingRebookLink.count({ where: { shop } }), 1);
  } finally {
    await db.$disconnect();
  }
});

test("export-all is throttled to one per minute, capped, and returns only generic errors", { skip: !enabled }, async () => {
  const { db, shop } = await base("exp");
  const exports = await import("../app/services/export-all.server");
  try {
    const ok = await exports.buildShopExportThrottled(shop, new Date());
    assert.ok(ok.zip.length > 0);
    await assert.rejects(exports.buildShopExportThrottled(shop, new Date()), (error: unknown) =>
      error instanceof exports.ExportRefusedError && error.status === 429 && /Try again in/.test(error.message));
    assert.match(exports.exportTooLargeMessage, /date range or contact support/);
  } finally {
    await db.$disconnect();
  }
});

test("shop rotation is deterministic and moves the starting shop on every pass", async () => {
  const { rotateShops } = await import("../app/services/rotation.server");
  const rows = ["c", "a", "b"].map((shop) => ({ shop }));
  const order = () => rotateShops("test-rotation", rows, (row) => row.shop).map((row) => row.shop).join("");
  assert.deepEqual([order(), order(), order(), order()], ["abc", "bca", "cab", "abc"]);
});
