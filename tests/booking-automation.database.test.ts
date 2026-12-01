import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("city matching, tags, cancel and re-book, rules and the sweep stay store-scoped and safe", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { courierProviders } = await import("../app/services/couriers/providers");
  const { CourierRequestError } = await import("../app/services/couriers/http.server");
  const { bookOrdersViaApi } = await import("../app/services/couriers/booking.server");
  const { processCourierJob, courierMaintenance } = await import("../app/services/couriers/run-jobs.server");
  const { setDirectBooking } = await import("../app/services/logistics/courier-accounts.server");
  const { refreshAccountCities, saveCityAlias, unmatchedCities } = await import("../app/services/couriers/automation/city-cache.server");
  const { cancelShipmentAtCourier, cancelShipmentsAtCourier } = await import("../app/services/couriers/automation/cancel.server");
  const rules = await import("../app/services/couriers/automation/rules.server");
  const { readTimeline } = await import("../app/services/couriers/automation/timeline.server");
  const { readyOrdersForBooking } = await import("../app/services/logistics/shipments.server");

  const trax = courierProviders.TRAX as unknown as { capabilities: readonly string[] };
  const originalCapabilities = trax.capabilities;
  trax.capabilities = ["book", "cancel", "cities"];

  const run = randomUUID();
  const shop = `automation-${run}.myshopify.com`;
  const outside = `automation-outside-${run}.myshopify.com`;
  const actor = "fixture-operator";
  const now = new Date();
  let orderNumber = 5000;
  const newOrder = (scope: string, overrides: Record<string, unknown> = {}) => {
    const number = ++orderNumber;
    return db.merchantOrder.create({
      data: {
        shop: scope, externalId: `gid://shopify/Order/${number}`, name: `#${number}`, city: "Karachi", source: "SHOPIFY",
        currency: "PKR", totalMinor: 125099n, orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD",
        paymentStatus: "PENDING", readiness: "READY", fulfillmentStatus: "UNFULFILLED", ...overrides,
      },
    });
  };
  let shopifyCity = "Pindi";
  let tagMode: "denied" | "ok" = "denied";
  const admin = async () => ({
    graphql: async (query: string) => {
      if (query.includes("tagsAdd")) {
        return tagMode === "denied"
          ? Response.json({ errors: [{ message: "Access denied for tagsAdd field.", extensions: { code: "ACCESS_DENIED" } }] })
          : Response.json({ data: { tagsAdd: { node: { id: "x" }, userErrors: [] } } });
      }
      return Response.json({ data: { order: {
        name: "#X", phone: null, totalWeight: 800, cancelledAt: null,
        shippingAddress: { name: "Fixture Buyer", phone: "+923001234567", address1: "12 Fixture Road", address2: null, city: shopifyCity, province: "Punjab" },
        lineItems: { nodes: [{ title: "Widget", quantity: 1 }] },
      } } });
    },
  });
  const booked: { city: { code?: string; name: string }; name: string }[] = [];
  const cancelled: string[] = [];
  let cancelMode: "ok" | "reject" | "unclear" = "ok";
  let counter = 0;
  const deps = {
    admin,
    connectorFor: () => ({
      provider: "TRAX" as const,
      checkConnection: async () => undefined,
      cities: async () => [{ code: "RWP", name: "Rawalpindi" }, { code: "KHI", name: "Karachi" }, { name: "Lahore" }],
      book: async (request: import("../app/services/couriers/types").CourierBookingRequest) => {
        booked.push({ city: request.destinationCity, name: request.orderReference });
        return { trackingNumber: `AUTO-${run.slice(0, 6)}-${++counter}`, labelAvailable: true };
      },
      cancel: async (tracking: string) => {
        if (cancelMode === "reject") throw new CourierRequestError("Courier said the parcel is already picked up.");
        if (cancelMode === "unclear") throw new CourierRequestError("Courier timed out.", { ambiguous: true });
        cancelled.push(tracking);
      },
    }),
  };

  try {
    const profile = await db.shipperProfile.create({ data: {
      shop, label: "Main", businessName: "Shop", contactName: "Owner", contactPhone: "+923000000000",
      pickupAddress: "1 Warehouse Lane", city: "Lahore", isDefault: true,
    } });
    const account = await db.courierAccount.create({ data: {
      shop, provider: "TRAX", label: "Fixture", connectionStatus: "VERIFIED", tokenCiphertext: "unused",
      settings: { originCity: "Lahore", shipperProfileId: profile.id, defaultWeightGrams: 500 },
    } });
    const foreign = await db.courierAccount.create({ data: { shop: outside, provider: "TRAX", label: "Other", connectionStatus: "VERIFIED", tokenCiphertext: "unused" } });
    await setDirectBooking(shop, account.id, true);

    // Without a cached city list the Shopify city is sent as typed.
    const first = await newOrder(shop);
    await bookOrdersViaApi(shop, actor, account.id, [first.id]);
    while (await processCourierJob(deps, { shop }));
    assert.equal(booked.at(-1)?.city.name, "Pindi");

    // City list refresh through the job queue.
    await db.courierJob.deleteMany({ where: { shop } });
    const { requestCityRefresh } = await import("../app/services/couriers/automation/city-cache.server");
    assert.equal(await requestCityRefresh(shop), true);
    assert.equal(await requestCityRefresh(shop), false, "one open refresh per shop");
    while (await processCourierJob(deps, { shop }));
    assert.equal(await db.courierCityCache.count({ where: { shop, accountId: account.id } }), 3);
    assert.equal(await refreshAccountCities(shop, account.id, deps), 3);
    assert.equal(await db.courierCityCache.count({ where: { shop: outside } }), 0);

    // Matching city fills destinationCity with the courier code. Unmatched fails before any courier call.
    const pindi = await newOrder(shop);
    shopifyCity = "Pindi";
    await bookOrdersViaApi(shop, actor, account.id, [pindi.id]);
    while (await processCourierJob(deps, { shop }));
    assert.deepEqual(booked.at(-1)?.city, { code: "RWP", name: "Rawalpindi" });
    const lahore = await newOrder(shop);
    shopifyCity = "Lahore";
    await bookOrdersViaApi(shop, actor, account.id, [lahore.id]);
    while (await processCourierJob(deps, { shop }));
    assert.deepEqual(booked.at(-1)?.city, { name: "Lahore" }, "a city without a code is sent by name");

    const atlantis = await newOrder(shop, { city: "Gulberg" });
    shopifyCity = "Gulberg";
    const callsBefore = booked.length;
    await bookOrdersViaApi(shop, actor, account.id, [atlantis.id]);
    while (await processCourierJob(deps, { shop }));
    assert.equal(booked.length, callsBefore, "the courier is not called for an unmatched city");
    const failed = await db.courierBookingAttempt.findFirst({ where: { shop, orderId: atlantis.id } });
    assert.equal(failed?.state, "FAILED");
    assert.match(failed?.errorMessage ?? "", /Map this city in City mapping/);
    const unmatched = await unmatchedCities(shop, account.id);
    assert.ok(unmatched.unmatched.some((row) => row.city === "Gulberg" && row.failedBookings === 1));

    await assert.rejects(saveCityAlias(shop, actor, account.id, "Gulberg", "NOPE"), /Choose a city/);
    await assert.rejects(saveCityAlias(shop, actor, foreign.id, "Gulberg", "RWP"), /Choose a city/);
    await saveCityAlias(shop, actor, account.id, "Gulberg", "KHI");
    await bookOrdersViaApi(shop, actor, account.id, [atlantis.id]);
    while (await processCourierJob(deps, { shop }));
    assert.deepEqual(booked.at(-1)?.city, { code: "KHI", name: "Karachi" });

    // Tags: a missing scope is recorded on the attempt and the log, and the booking stays BOOKED.
    await db.bookingAccountOption.create({ data: { shop, accountId: account.id, tagOrders: true } });
    const tagged = await newOrder(shop, { city: "Karachi" });
    shopifyCity = "Karachi";
    await bookOrdersViaApi(shop, actor, account.id, [tagged.id]);
    while (await processCourierJob(deps, { shop }));
    const taggedAttempt = await db.courierBookingAttempt.findFirst({ where: { shop, orderId: tagged.id } });
    assert.equal(taggedAttempt?.state, "BOOKED");
    assert.match(taggedAttempt?.errorMessage ?? "", /write_orders/);
    assert.equal(await db.bookingLogEntry.count({ where: { shop, kind: "TAG", outcome: "FAILED" } }), 1);
    tagMode = "ok";
    const tagged2 = await newOrder(shop, { city: "Karachi" });
    await bookOrdersViaApi(shop, actor, account.id, [tagged2.id]);
    while (await processCourierJob(deps, { shop }));
    assert.equal(await db.bookingLogEntry.count({ where: { shop, kind: "TAG", outcome: "OK" } }), 1);
    assert.equal((await db.courierBookingAttempt.findFirst({ where: { shop, orderId: tagged2.id } }))?.errorMessage, null);

    // Cancel and re-book.
    const shipment = await db.shipment.findFirstOrThrow({ where: { shop, orderId: tagged.id } });
    cancelMode = "unclear";
    const unclear = await cancelShipmentAtCourier(shop, actor, shipment.id, deps);
    assert.equal(unclear.state, "REVIEW");
    assert.equal((await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).status, "BOOKED", "an unclear cancel never voids");
    assert.equal(await db.shipmentEvent.count({ where: { shop, shipmentId: shipment.id, applied: false, source: "API" } }), 1);
    cancelMode = "reject";
    assert.equal((await cancelShipmentAtCourier(shop, actor, shipment.id, deps)).state, "REJECTED");
    assert.equal((await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).status, "BOOKED");
    await assert.rejects(cancelShipmentAtCourier(outside, actor, shipment.id, deps), /from this store/);
    cancelMode = "ok";
    const done = await cancelShipmentAtCourier(shop, actor, shipment.id, deps);
    assert.equal(done.state, "CANCELLED");
    assert.deepEqual(cancelled, [shipment.trackingNumber]);
    assert.equal((await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).status, "VOIDED");
    assert.equal(await db.shipmentEvent.count({ where: { shop, shipmentId: shipment.id, status: "VOIDED", source: "API", applied: true } }), 1);
    assert.equal((await cancelShipmentAtCourier(shop, actor, shipment.id, deps)).state, "SKIPPED");
    assert.ok((await readyOrdersForBooking(shop)).some((entry) => entry.id === tagged.id), "the order is ready to book again");
    await bookOrdersViaApi(shop, actor, account.id, [tagged.id]);
    while (await processCourierJob(deps, { shop }));
    assert.equal(await db.shipment.count({ where: { shop, orderId: tagged.id, status: "BOOKED" } }), 1);
    await assert.rejects(cancelShipmentsAtCourier(shop, actor, [], deps), /between 1 and 50/);
    await db.shipment.update({ where: { id: (await db.shipment.findFirstOrThrow({ where: { shop, orderId: tagged2.id } })).id }, data: { status: "DISPATCHED" } });
    const bulk = await cancelShipmentsAtCourier(shop, actor, [(await db.shipment.findFirstOrThrow({ where: { shop, orderId: tagged2.id } })).id], deps);
    assert.equal(bulk[0].state, "SKIPPED", "a handed-over parcel cannot be cancelled");

    // Rules and the sweep.
    const gated = await newOrder(shop, { city: "Karachi", totalMinor: 500000n });
    await assert.rejects(rules.saveRule(shop, actor, { name: "Bad", priority: 1, enabled: true, accountId: foreign.id, autoBook: true, conditions: {} }), /active courier account/);
    await assert.rejects(rules.saveRule(shop, actor, { name: "Bad", priority: 1, enabled: true, accountId: account.id, autoBook: true, conditions: { nope: 1 } }), /Unknown condition/);
    await rules.saveRule(shop, actor, {
      name: "Low risk COD", priority: 10, enabled: true, accountId: account.id, autoBook: true,
      conditions: { paymentMethod: "COD", maxRiskLevel: "LOW", citiesInclude: ["Karachi"] },
    });
    assert.equal((await rules.listRules("another-shop.myshopify.com")).length, 0);
    const suggestion = await rules.suggestForOrders(shop, [{ id: gated.id, paymentMethod: "COD", city: "Karachi", totalMinor: 500000n, confirmationRevision: 0 }]);
    assert.equal(suggestion.size, 0, "an order without a risk assessment is not eligible");
    assert.equal(await rules.runAutoBookSweep(shop), "Automatic booking is off.");
    await rules.setAutoBookEnabled(shop, actor, true);
    assert.equal(await rules.runAutoBookSweep(shop), null);
    assert.equal(await db.courierJob.count({ where: { shop, kind: "BOOK", state: "QUEUED" } }), 0);

    await db.orderRiskAssessment.create({ data: { shop, orderId: gated.id, score: 5, level: "LOW", sourceRevision: "t" } });
    const second = await newOrder(shop, { city: "Karachi" });
    await db.orderRiskAssessment.create({ data: { shop, orderId: second.id, score: 80, level: "HIGH", sourceRevision: "t" } });
    assert.equal(await rules.runAutoBookSweep(shop), null);
    const queuedJobs = await db.courierJob.findMany({ where: { shop, kind: "BOOK", state: "QUEUED" } });
    assert.equal(queuedJobs.length, 1);
    assert.deepEqual((queuedJobs[0].payload as { orderIds: string[] }).orderIds, [gated.id]);
    assert.equal((queuedJobs[0].payload as { actorId: string }).actorId, rules.autoBookActor);
    await rules.runAutoBookSweep(shop);
    assert.equal(await db.courierJob.count({ where: { shop, kind: "BOOK", state: "QUEUED" } }), 1, "an order in an open job is not queued twice");
    const before = booked.length;
    while (await processCourierJob(deps, { shop }));
    assert.equal(booked.length, before + 1);
    await rules.runAutoBookSweep(shop);
    assert.equal(await db.courierJob.count({ where: { shop, kind: "BOOK", state: "QUEUED" } }), 0, "a booked order is not swept again");

    // Periodic sweep job: one per ten minutes, only with an enabled auto-book rule.
    await db.courierJob.deleteMany({ where: { shop } });
    assert.equal(await rules.enqueueDueAutoBookSweeps(new Date(), { shops: [shop] }), 1);
    assert.equal(await rules.enqueueDueAutoBookSweeps(new Date(), { shops: [shop] }), 0);
    await courierMaintenance(new Date(), { shops: [shop] });
    assert.equal(await db.courierJob.count({ where: { shop, kind: "AUTO_BOOK_SWEEP" } }), 1);
    assert.equal(await processCourierJob(deps, { shop }), true);
    assert.equal((await db.courierJob.findFirstOrThrow({ where: { shop, kind: "AUTO_BOOK_SWEEP" } })).state, "DONE");

    // The shipment log is shop-scoped and covers attempts, cancels and tag outcomes.
    const log = await readTimeline(shop, { page: 1 });
    const types = new Set(log.rows.map((row) => row.type));
    assert.ok(types.has("BOOKING") && types.has("CANCEL") && types.has("TAG"));
    assert.equal((await readTimeline(shop, { type: "CANCEL", page: 1 })).rows.every((row) => row.type === "CANCEL"), true);
    assert.equal((await readTimeline(outside, { page: 1 })).rows.length, 0);
    assert.ok((await readTimeline(shop, { q: tagged.name, page: 1 })).rows.length > 0);
    const serialized = JSON.stringify(log.rows);
    assert.ok(!serialized.includes("Fixture Buyer") && !serialized.includes("923001234567") && !serialized.includes("12 Fixture Road"));
  } finally {
    trax.capabilities = originalCapabilities;
    await db.merchantOrder.deleteMany({ where: { shop: { in: [shop, outside] } } });
    for (const scope of [shop, outside]) {
      await db.orderRiskAssessment.deleteMany({ where: { shop: scope } });
      await db.courierBookingAttempt.deleteMany({ where: { shop: scope } });
      await db.courierJob.deleteMany({ where: { shop: scope } });
      await db.courierCityCache.deleteMany({ where: { shop: scope } });
      await db.courierCityAlias.deleteMany({ where: { shop: scope } });
      await db.bookingRule.deleteMany({ where: { shop: scope } });
      await db.bookingAutomationSettings.deleteMany({ where: { shop: scope } });
      await db.bookingAccountOption.deleteMany({ where: { shop: scope } });
      await db.bookingLogEntry.deleteMany({ where: { shop: scope } });
      await db.shipperProfile.deleteMany({ where: { shop: scope } });
      await db.courierAccount.deleteMany({ where: { shop: scope } });
    }
    await db.$disconnect();
  }
});
