import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("API booking is idempotent, scoped, never retries unclear calls and stores no buyer details", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { courierProviders } = await import("../app/services/couriers/providers");
  const { CourierRequestError } = await import("../app/services/couriers/http.server");
  const { bookOrdersViaApi, processBookJob, resolveReviewAttempt, sweepStaleBookingAttempts } = await import("../app/services/couriers/booking.server");
  const { processCourierJob } = await import("../app/services/couriers/run-jobs.server");
  const { setDirectBooking } = await import("../app/services/logistics/courier-accounts.server");

  // No provider can book yet, so grant the capability to one registry entry for this test only.
  const trax = courierProviders.TRAX as unknown as { capabilities: readonly string[] };
  const originalCapabilities = trax.capabilities;
  trax.capabilities = ["book"];

  const run = randomUUID();
  const shop = `booking-${run}.myshopify.com`;
  const outside = `booking-outside-${run}.myshopify.com`;
  const actor = "fixture-operator";
  const now = new Date();
  let orderNumber = 1000;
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
  const buyerName = "Fixture Buyer Zed";
  const admin = async () => ({
    graphql: async () => Response.json({ data: { order: {
      name: "#X", phone: null, totalWeight: 800, cancelledAt: null,
      shippingAddress: { name: buyerName, phone: "+923001234567", address1: "12 Fixture Road", address2: null, city: "Karachi", province: "Sindh" },
      lineItems: { nodes: [{ title: "Widget", quantity: 2 }] },
    } } }),
  });

  try {
    const profile = await db.shipperProfile.create({ data: {
      shop, label: "Main", businessName: "Shop", contactName: "Owner", contactPhone: "+923000000000",
      pickupAddress: "1 Warehouse Lane", city: "Lahore", isDefault: true,
    } });
    const account = await db.courierAccount.create({ data: {
      shop, provider: "TRAX", label: "Fixture", connectionStatus: "VERIFIED", tokenCiphertext: "unused",
      settings: { originCity: "Lahore", shipperProfileId: profile.id, defaultWeightGrams: 500 },
    } });
    const [a, b, c, d, e, outsideOrder] = await Promise.all([
      newOrder(shop), newOrder(shop), newOrder(shop), newOrder(shop), newOrder(shop), newOrder(outside),
    ]);

    await assert.rejects(bookOrdersViaApi(shop, actor, account.id, [a.id]), /not enabled/);
    assert.match(await setDirectBooking(shop, account.id, true), /enabled/);
    await assert.rejects(bookOrdersViaApi(shop, actor, account.id, [outsideOrder.id]), /from this store/);
    await assert.rejects(bookOrdersViaApi(shop, actor, account.id, []), /between 1 and/);

    const calls: { name: string; cod: bigint; key: string; city: string }[] = [];
    let counter = 0;
    const behave = (orderName: string): "ok" | "reject" | "unclear" | "crash" =>
      orderName === c.name ? "reject" : orderName === d.name ? "unclear" : orderName === e.name ? "crash" : "ok";
    const deps = {
      admin,
      connectorFor: () => ({
        provider: "TRAX" as const,
        checkConnection: async () => undefined,
        book: async (request: import("../app/services/couriers/types").CourierBookingRequest) => {
          calls.push({ name: request.orderReference, cod: request.codMinor, key: request.idempotencyKey, city: request.consignee.city });
          const mode = behave(request.orderReference);
          if (mode === "reject") throw new CourierRequestError("Fixture rejected the destination city.");
          if (mode === "unclear") throw new CourierRequestError("Fixture is unreachable.", { ambiguous: true });
          if (mode === "crash") throw new Error(`boom ${request.consignee.phone}`);
          return { trackingNumber: `TRK-${++counter}`, labelAvailable: true };
        },
      }),
    };

    // Queue through the real job queue and drain it with the worker entry point.
    const { queued } = await bookOrdersViaApi(shop, actor, account.id, [a.id, b.id, c.id, d.id, e.id]);
    assert.equal(queued, 5);
    while (await processCourierJob(deps, { shop }));
    assert.equal(calls.length, 5);
    assert.equal(calls.find((call) => call.name === a.name)?.cod, 125099n);

    const attempts = await db.courierBookingAttempt.findMany({ where: { shop } });
    const state = (order: { id: string }) => attempts.find((attempt) => attempt.orderId === order.id);
    assert.equal(state(a)?.state, "BOOKED");
    assert.equal(state(b)?.state, "BOOKED");
    assert.equal(state(c)?.state, "FAILED");
    assert.match(state(c)?.errorMessage ?? "", /rejected the destination city/);
    assert.equal(state(d)?.state, "REVIEW");
    assert.equal(state(e)?.state, "REVIEW");
    assert.ok(!(state(e)?.errorMessage ?? "").includes("+9230"), "unexpected errors never echo buyer data");
    assert.equal((await db.courierJob.findMany({ where: { shop } })).every((job) => job.state === "DONE"), true);

    const shipments = await db.shipment.findMany({ where: { shop }, include: { events: true } });
    assert.equal(shipments.length, 2);
    assert.ok(shipments.every((shipment) => shipment.events.some((event) => event.source === "API" && event.status === "BOOKED")));
    assert.equal(shipments.find((shipment) => shipment.orderId === a.id)?.codMinor, 125099n);

    // No buyer detail reaches any table this module writes.
    const stored = JSON.stringify([
      attempts, await db.courierJob.findMany({ where: { shop } }), shipments, await db.courierAccount.findMany({ where: { shop } }),
    ], (_, v) => typeof v === "bigint" ? v.toString() : v);
    for (const secret of [buyerName, "+923001234567", "12 Fixture Road"]) assert.ok(!stored.includes(secret), secret);

    // Replaying the same job (a worker retry) never calls the courier again.
    const payload = { accountId: account.id, orderIds: [a.id, b.id, c.id, d.id, e.id], actorId: actor };
    const before = calls.length;
    const job = await db.courierJob.findFirstOrThrow({ where: { shop, kind: "BOOK" } });
    await processBookJob(shop, job.payload, deps);
    assert.equal(calls.length, before);

    // A new request for a booked order fails without a courier call and leaves one live attempt.
    await bookOrdersViaApi(shop, actor, account.id, [a.id]);
    while (await processCourierJob(deps, { shop }));
    assert.equal(calls.length, before);
    assert.equal(await db.courierBookingAttempt.count({ where: { shop, orderId: a.id, state: "BOOKED" } }), 1);
    assert.equal(await db.courierBookingAttempt.count({ where: { shop, orderId: a.id, state: "FAILED" } }), 1);

    // A failed order can be retried by a new request; two concurrent requests make one courier call.
    const fresh = await newOrder(shop);
    const race = [randomUUID(), randomUUID()];
    await Promise.all(race.map((batchToken) => processBookJob(shop, { ...payload, orderIds: [fresh.id], batchToken }, deps)));
    assert.equal(calls.filter((call) => call.name === fresh.name).length, 1);
    assert.equal(await db.courierBookingAttempt.count({ where: { shop, orderId: fresh.id, state: { in: ["PENDING", "REVIEW", "BOOKED"] } } }), 1);

    // A PENDING attempt older than ten minutes is swept to REVIEW, never retried.
    const stuck = await newOrder(shop);
    const stale = await db.courierBookingAttempt.create({ data: {
      shop, accountId: account.id, orderId: stuck.id, idempotencyKey: randomUUID(), requestChecksum: "x", createdBy: actor,
    } });
    assert.equal(await sweepStaleBookingAttempts(new Date(), { shops: [shop] }), 0);
    await db.courierBookingAttempt.update({
      where: { id: stale.id }, data: { updatedAt: new Date(stale.updatedAt.getTime() - 11 * 60_000) },
    });
    assert.equal(await sweepStaleBookingAttempts(new Date(), { shops: [shop] }), 1);
    assert.equal((await db.courierBookingAttempt.findUniqueOrThrow({ where: { id: stale.id } })).state, "REVIEW");

    // Review resolution: record the courier-portal tracking number, or release the order.
    assert.match(await resolveReviewAttempt(shop, actor, stale.id, "portal-777"), /recorded/);
    assert.equal(await db.shipment.count({ where: { shop, orderId: stuck.id, trackingNumber: "PORTAL-777" } }), 1);
    await assert.rejects(resolveReviewAttempt(shop, actor, stale.id, ""), /awaiting review/);
    const attemptD = state(d)!;
    assert.match(await resolveReviewAttempt(shop, actor, attemptD.id, ""), /released/);
    assert.equal((await db.courierBookingAttempt.findUniqueOrThrow({ where: { id: attemptD.id } })).state, "FAILED");
    await assert.rejects(resolveReviewAttempt(outside, actor, state(e)!.id, ""), /awaiting review/);

    // Pausing the account stops a queued job before any courier call.
    await db.courierAccount.updateMany({ where: { id: account.id }, data: { status: "PAUSED" } });
    const paused = await newOrder(shop);
    await processBookJob(shop, { ...payload, orderIds: [paused.id], batchToken: randomUUID() }, deps);
    assert.equal(calls.filter((call) => call.name === paused.name).length, 0);
    assert.equal(await db.courierBookingAttempt.count({ where: { shop, orderId: paused.id, state: "FAILED" } }), 1);
    assert.equal(await db.courierBookingAttempt.count({ where: { shop: outside } }), 0);
    void d; void e;
  } finally {
    trax.capabilities = originalCapabilities;
    await db.merchantOrder.deleteMany({ where: { shop: { in: [shop, outside] } } });
    await db.courierBookingAttempt.deleteMany({ where: { shop } });
    await db.courierJob.deleteMany({ where: { shop } });
    await db.shipperProfile.deleteMany({ where: { shop } });
    await db.courierAccount.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
