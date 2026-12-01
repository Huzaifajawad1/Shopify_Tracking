import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("edit before booking, rebook and fulfilment settings", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { courierProviders } = await import("../app/services/couriers/providers");
  const prefs = await import("../app/services/couriers/booking-preferences.server");
  const { bookOrdersViaApi, processBookJob, rebookOrder, autoFulfillOrder } = await import("../app/services/couriers/booking.server");
  const { processCourierJob } = await import("../app/services/couriers/run-jobs.server");
  const { setDirectBooking } = await import("../app/services/logistics/courier-accounts.server");
  const { readyOrdersForBooking, startBookingBatch } = await import("../app/services/logistics/shipments.server");
  const { exportOrdersCsv, genericTemplateId } = await import("../app/services/dispatch/csv-export.server");
  const { loadLabelData } = await import("../app/services/labels/labels.server");
  const riders = await import("../app/services/riders/riders.server");
  const { CourierRequestError } = await import("../app/services/couriers/http.server");

  const trax = courierProviders.TRAX as unknown as { capabilities: readonly string[] };
  const originalCapabilities = trax.capabilities;
  trax.capabilities = ["book", "cancel"];

  const run = randomUUID();
  const shop = `edits-${run}.myshopify.com`;
  const outside = `edits-outside-${run}.myshopify.com`;
  const actor = "operator-1";
  const now = new Date();
  let n = 7000;
  const newOrder = (scope: string, overrides: Record<string, unknown> = {}) => {
    n++;
    return db.merchantOrder.create({ data: {
      shop: scope, externalId: `gid://shopify/Order/${n}`, name: `#${n}`, city: "Karachi", source: "SHOPIFY", currency: "PKR",
      totalMinor: 125099n, orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING",
      readiness: "READY", fulfillmentStatus: "UNFULFILLED", ...overrides,
    } });
  };

  // Fake Shopify. Holds the one address; records every mutation.
  const buyerName = "Zaid Fixturebuyer";
  const buyerPhone = "+923001119999";
  const address = { firstName: "Zaid", lastName: "Fixturebuyer", company: null, address1: "12 Fixture Road", address2: null, city: "Karachi", zip: "74000", provinceCode: "SD", countryCodeV2: "PK", phone: buyerPhone };
  const mutations: { query: string; variables: Record<string, unknown> }[] = [];
  const admin = {
    graphql: async (query: string, options: { variables: Record<string, unknown> }) => {
      if (query.includes("orderUpdate")) {
        mutations.push({ query, variables: options.variables });
        const input = options.variables.input as { shippingAddress: Record<string, string> };
        Object.assign(address, { firstName: input.shippingAddress.firstName, lastName: input.shippingAddress.lastName, address1: input.shippingAddress.address1, city: input.shippingAddress.city, phone: input.shippingAddress.phone });
        return Response.json({ data: { orderUpdate: { order: { id: "x" }, userErrors: [] } } });
      }
      if (query.includes("BookingEditOrder")) return Response.json({ data: { order: { cancelledAt: null, shippingAddress: address } } });
      if (query.includes("BookingConsignee")) {
        return Response.json({ data: { order: {
          name: "#X", phone: null, totalWeight: 800, cancelledAt: null,
          shippingAddress: { name: `${address.firstName} ${address.lastName}`, phone: address.phone, address1: address.address1, address2: null, city: address.city, province: "Sindh" },
          lineItems: { nodes: [{ title: "Widget", quantity: 2 }] },
        } } });
      }
      if (query.includes("FulfillmentOrdersForBooking")) return Response.json({ data: { order: { fulfillmentOrders: { nodes: [{ id: "gid://shopify/FulfillmentOrder/1", status: "OPEN" }] } } } });
      if (query.includes("fulfillmentCreate")) {
        mutations.push({ query, variables: options.variables });
        return Response.json({ data: { fulfillmentCreate: { fulfillment: { id: "f1" }, userErrors: [] } } });
      }
      // Label and CSV consignee reads.
      return Response.json({ data: { nodes: (options.variables.ids as string[]).map((id) => ({
        id, phone: null, note: null, totalWeight: 800, cancelledAt: null,
        shippingAddress: { name: buyerName, phone: buyerPhone, address1: "12 Fixture Road", address2: null, city: "Karachi" },
      })) } });
    },
  };
  const adminFor = async () => admin;

  try {
    await db.storeWorkspace.create({ data: { shop } });
    const profile = await db.shipperProfile.create({ data: {
      shop, label: "Main", businessName: "Shop", contactName: "Owner", contactPhone: "+923000000000", pickupAddress: "1 Lane", city: "Lahore", isDefault: true,
    } });
    const account = await db.courierAccount.create({ data: {
      shop, provider: "TRAX", label: "Fixture", connectionStatus: "VERIFIED", tokenCiphertext: "unused",
      settings: { originCity: "Lahore", shipperProfileId: profile.id, defaultWeightGrams: 500, autoFulfill: true },
    } });
    await setDirectBooking(shop, account.id, true);
    await db.courierAccount.create({ data: { shop, provider: "SELF", label: "Own riders" } });

    // --- Edit: Shopify gets the buyer fields, our database gets none of them. ---
    const edited = await newOrder(shop);
    await assert.rejects(prefs.saveBookingEdit(shop, actor, edited.id, { buyer: { name: "New Name", city: "Lahore" } }, { admin, writeOrdersGranted: false }), /write_orders/);
    assert.equal(mutations.length, 0, "no Shopify write without the scope");
    const result = await prefs.saveBookingEdit(shop, actor, edited.id, {
      buyer: { name: "Newname Buyerlast", phone: "+923002223333", address1: "99 New Street", address2: "", city: "Lahore" },
      weightGrams: "1200", pieces: "3", serviceType: "OVERNIGHT",
    }, { admin, writeOrdersGranted: true });
    assert.equal(result.buyerChanged, true);
    assert.equal(mutations.length, 1);
    const sent = (mutations[0].variables.input as { id: string; shippingAddress: Record<string, string> });
    assert.equal(sent.id, edited.externalId);
    assert.equal(sent.shippingAddress.address1, "99 New Street");
    assert.equal(sent.shippingAddress.zip, "74000", "the rest of the address is sent so nothing is cleared");
    assert.equal((await db.merchantOrder.findUniqueOrThrow({ where: { id: edited.id } })).readiness, "REVIEW");
    assert.equal((await db.orderReviewEvent.findFirstOrThrow({ where: { shop, orderId: edited.id } })).next, "REVIEW:BUYER_EDIT");
    const stored = JSON.stringify([
      await db.bookingPreference.findMany({ where: { shop } }), await db.bookingEditAudit.findMany({ where: { shop } }),
    ], (_, v) => typeof v === "bigint" ? v.toString() : v);
    for (const secret of ["Newname", "Buyerlast", "+923002223333", "99 New Street", buyerName, buyerPhone, "12 Fixture"]) {
      assert.equal(stored.includes(secret), false, `${secret} must not be stored`);
    }
    const pref = await db.bookingPreference.findUniqueOrThrow({ where: { shop_orderId: { shop, orderId: edited.id } } });
    assert.deepEqual([pref.weightGrams, pref.pieces, pref.serviceType], [1200, 3, "OVERNIGHT"]);
    await assert.rejects(prefs.saveBookingEdit(shop, actor, edited.id, { weightGrams: "10" }, { admin, writeOrdersGranted: true }), /ready/);
    await assert.rejects(prefs.saveBookingEdit(outside, actor, edited.id, { weightGrams: "10" }, { admin, writeOrdersGranted: true }), /from this store/);

    // --- COD override rules and audit ---
    const cod = await newOrder(shop);
    const save = (input: Parameters<typeof prefs.saveBookingEdit>[3]) => prefs.saveBookingEdit(shop, actor, cod.id, input, { admin, writeOrdersGranted: true });
    await assert.rejects(save({ codRupees: "1251" }), /more than the order still owes/);
    await assert.rejects(save({ codRupees: "0", codReason: "MERCHANT_ADJUSTMENT" }), /paid outside Shopify/);
    await save({ codRupees: "1000", codReason: "MERCHANT_ADJUSTMENT" });
    const audit = await db.bookingEditAudit.findMany({ where: { shop, orderId: cod.id, field: "codOverrideMinor" } });
    assert.deepEqual(audit.map((row) => [row.oldValue, row.newValue, row.actorId]), [[null, "100000", actor]]);
    await save({ codRupees: "1000", codReason: "MERCHANT_ADJUSTMENT" });
    assert.equal(await db.bookingEditAudit.count({ where: { shop, orderId: cod.id, field: "codOverrideMinor" } }), 1, "unchanged values are not audited again");
    const paidOrder = await newOrder(shop, { paymentStatus: "PAID" });
    await assert.rejects(prefs.saveBookingEdit(shop, actor, paidOrder.id, { codRupees: "10" }, { admin, writeOrdersGranted: true }), /unpaid COD/);

    // --- Every path honours the override: batch, rider assignment, CSV export, labels, API booking ---
    const ready = (await readyOrdersForBooking(shop)).find((order) => order.id === cod.id)!;
    assert.equal(ready.codOverrideMinor, 100000n);
    const { codToCollect } = await import("../app/services/cod-amount");
    assert.deepEqual(codToCollect(ready), { codMinor: 100000n });

    const csv = await exportOrdersCsv(shop, admin, [cod.id], genericTemplateId);
    assert.match(csv.csv, /1000(\.00)?/);
    assert.doesNotMatch(csv.csv, /1250/);

    const requests: { cod: bigint; pieces: number; weight: number; service: string; city: string }[] = [];
    const deps = {
      admin: adminFor,
      connectorFor: () => ({
        provider: "TRAX" as const, checkConnection: async () => undefined,
        book: async (request: import("../app/services/couriers/types").CourierBookingRequest) => {
          requests.push({ cod: request.codMinor, pieces: request.pieces, weight: request.weightGrams, service: request.serviceType, city: request.consignee.city });
          return { trackingNumber: `TRK-${requests.length}`, labelAvailable: false };
        },
      }),
    };
    const booked = await newOrder(shop);
    await prefs.saveBookingEdit(shop, actor, booked.id, { codRupees: "400", weightGrams: "2500", pieces: "2", serviceType: "EXPRESS" }, { admin, writeOrdersGranted: true });
    await prefs.saveFulfilmentSetting(shop, actor, account.id, { fulfilMode: "ALL", notifyCustomer: true });
    const queued = await bookOrdersViaApi(shop, actor, account.id, [booked.id], { batchToken: randomUUID() });
    await processBookJob(shop, { accountId: account.id, orderIds: [booked.id], actorId: actor, batchToken: queued.batchToken }, deps);
    assert.deepEqual(requests, [{ cod: 40000n, pieces: 2, weight: 2500, service: "EXPRESS", city: "Lahore" }]);
    const shipment = await db.shipment.findFirstOrThrow({ where: { shop, orderId: booked.id } });
    assert.equal(shipment.codMinor, 40000n);
    assert.equal(shipment.pieces, 2);
    // notifyCustomer true was passed through
    const fulfil = mutations.filter((m) => m.query.includes("fulfillmentCreate")).at(-1)!;
    assert.equal((fulfil.variables.fulfillment as { notifyCustomer: boolean }).notifyCustomer, true);

    // Rider assignment uses the override too.
    const rider = await riders.createRider(shop, "Ali Rider", "");
    const forRider = await newOrder(shop);
    await prefs.saveBookingEdit(shop, actor, forRider.id, { codRupees: "300" }, { admin, writeOrdersGranted: true });
    assert.equal((await riders.assignOrders(shop, actor, rider.id, [forRider.id])).assigned, 1);
    const riderShipment = await db.shipment.findFirstOrThrow({ where: { shop, orderId: forRider.id } });
    assert.equal(riderShipment.codMinor, 30000n);

    // A zero override ("paid outside Shopify") flows to labels as paid.
    const zero = await newOrder(shop);
    await prefs.saveBookingEdit(shop, actor, zero.id, { codRupees: "0", codReason: "PAID_OUTSIDE_SHOPIFY" }, { admin, writeOrdersGranted: true });
    assert.deepEqual(codToCollect({ ...(await readyOrdersForBooking(shop)).find((o) => o.id === zero.id)! }), { codMinor: 0n });
    const zeroQueue = randomUUID();
    await processBookJob(shop, { accountId: account.id, orderIds: [zero.id], actorId: actor, batchToken: zeroQueue }, deps);
    const zeroShipment = await db.shipment.findFirstOrThrow({ where: { shop, orderId: zero.id } });
    assert.equal(zeroShipment.codMinor, 0n);
    const labels = await loadLabelData(shop, admin, [zeroShipment.id, shipment.id]);
    assert.equal(labels.labels.find((l) => l.shipmentId === zeroShipment.id)?.paid, true);
    assert.equal(labels.labels.find((l) => l.shipmentId === shipment.id)?.paid, false);

    // Booking batch accepts the overridden orders.
    const batch = await startBookingBatch(shop, actor, account.id, randomUUID());
    assert.ok(batch.length >= 1);

    // --- Manual fulfilment and notify flag ---
    await prefs.saveFulfilmentSetting(shop, actor, account.id, { fulfilMode: "MANUAL", notifyCustomer: false });
    const manual = await newOrder(shop);
    const before = mutations.filter((m) => m.query.includes("fulfillmentCreate")).length;
    await processBookJob(shop, { accountId: account.id, orderIds: [manual.id], actorId: actor, batchToken: randomUUID() }, deps);
    assert.equal(mutations.filter((m) => m.query.includes("fulfillmentCreate")).length, before, "manual mode never calls fulfillmentCreate");
    assert.equal(await db.shipment.count({ where: { shop, orderId: manual.id } }), 1);
    await autoFulfillOrder(admin, "gid://shopify/Order/1", "TRK-X", "TRAX", { notifyCustomer: false });
    assert.equal((mutations.at(-1)!.variables.fulfillment as { notifyCustomer: boolean }).notifyCustomer, false);
    assert.deepEqual(await prefs.getFulfilmentSetting(shop, account.id), { fulfilMode: "MANUAL", notifyCustomer: false });
    assert.deepEqual(await prefs.getFulfilmentSetting(shop, "none"), { fulfilMode: "ALL", notifyCustomer: true });
    await assert.rejects(prefs.saveFulfilmentSetting(outside, actor, account.id, { fulfilMode: "ALL", notifyCustomer: true }), /from this store/);

    // --- Rebook ---
    const failing = await newOrder(shop);
    let reject = true;
    const rebookDeps = {
      admin: adminFor,
      connectorFor: () => ({
        provider: "TRAX" as const, checkConnection: async () => undefined,
        book: async () => {
          if (reject) throw new CourierRequestError("Fixture rejected the booking.");
          return { trackingNumber: "TRK-REBOOK", labelAvailable: false };
        },
      }),
    };
    await assert.rejects(rebookOrder(shop, actor, failing.id, account.id), /Only a cancelled/);
    await processBookJob(shop, { accountId: account.id, orderIds: [failing.id], actorId: actor, batchToken: randomUUID() }, rebookDeps);
    const failed = await db.courierBookingAttempt.findFirstOrThrow({ where: { shop, orderId: failing.id } });
    assert.equal(failed.state, "FAILED");
    // A PENDING attempt blocks a rebook.
    await db.courierBookingAttempt.update({ where: { id: failed.id }, data: { state: "PENDING" } });
    await assert.rejects(rebookOrder(shop, actor, failing.id, account.id), /pending or awaiting review/);
    await db.courierBookingAttempt.update({ where: { id: failed.id }, data: { state: "REVIEW" } });
    await assert.rejects(rebookOrder(shop, actor, failing.id, account.id), /pending or awaiting review/);
    await db.courierBookingAttempt.update({ where: { id: failed.id }, data: { state: "FAILED" } });
    await assert.rejects(rebookOrder(outside, actor, failing.id, account.id), /from this store/);

    reject = false;
    const { batchToken } = await rebookOrder(shop, actor, failing.id, account.id);
    await assert.rejects(rebookOrder(shop, actor, failing.id, account.id), /already queued/);
    const link = await db.bookingRebookLink.findFirstOrThrow({ where: { shop, orderId: failing.id } });
    assert.equal(link.previousAttemptId, failed.id);
    await processBookJob(shop, { accountId: account.id, orderIds: [failing.id], actorId: actor, batchToken }, rebookDeps);
    const second = await db.courierBookingAttempt.findFirstOrThrow({ where: { shop, orderId: failing.id, state: "BOOKED" } });
    assert.notEqual(second.idempotencyKey, failed.idempotencyKey);
    assert.equal(second.idempotencyKey, link.newIdempotencyKey, "history links the new attempt to the old one");
    await assert.rejects(rebookOrder(shop, actor, failing.id, account.id), /active shipment|not cancelled/);

    // Rebook after the shipment was cancelled (voided) frees the BOOKED attempt and books again.
    await db.shipment.updateMany({ where: { shop, orderId: failing.id }, data: { status: "VOIDED" } });
    const again = await rebookOrder(shop, actor, failing.id, account.id);
    assert.equal((await db.courierBookingAttempt.findUniqueOrThrow({ where: { id: second.id } })).state, "FAILED");
    assert.ok(again.batchToken);
    assert.equal(await db.bookingRebookLink.count({ where: { shop, orderId: failing.id } }), 2);
    void processCourierJob;
  } finally {
    trax.capabilities = originalCapabilities;
    for (const scope of [shop, outside]) {
      await db.bookingRebookLink.deleteMany({ where: { shop: scope } });
      await db.bookingEditAudit.deleteMany({ where: { shop: scope } });
      await db.bookingPreference.deleteMany({ where: { shop: scope } });
      await db.accountFulfilmentSetting.deleteMany({ where: { shop: scope } });
    }
  }
});
