import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres tracking lookup: uniform misses, phone check, limits, permission failure, no buyer data", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { lookupByOrderNumber, resolveLookupShop } = await import("../app/services/tracking-lookup.server");
  const { setLookupEnabled } = await import("../app/services/tracking-brand.server");
  const run = randomUUID();
  const shop = `lookup-${run}.myshopify.com`;
  const other = `lookup-other-${run}.myshopify.com`;
  const now = new Date("2026-12-02T10:00:00Z");
  const buyerName = "Fixture Buyer Qux";
  const buyerAddress = "99 Fixture Lane";
  let phones: { phone: string | null; shippingAddress: { phone: string | null } | null } = { phone: null, shippingAddress: { phone: "+92 300 1234567" } };
  let mode: "ok" | "denied" | "thrown" = "ok";
  let shopifyCalls = 0;
  const admin = async () => ({
    graphql: async (_q: string, options: { variables: Record<string, unknown> }) => {
      shopifyCalls++;
      if (mode === "thrown") {
        // The real admin.graphql throws this shape for GraphQL errors (see shopify-api clients/common.mjs).
        throw Object.assign(new Error("Access denied for phone field."), {
          name: "GraphqlQueryError", response: { status: 200 }, headers: {},
          body: { errors: { networkStatusCode: 200, message: "An error occurred", graphQLErrors: [{ message: "Access denied for phone field.", extensions: { code: "ACCESS_DENIED" } }] } },
        });
      }
      if (mode === "denied") return Response.json({ errors: [{ message: "not approved", extensions: { code: "ACCESS_DENIED" } }] });
      return Response.json({ data: { nodes: (options.variables.ids as string[]).map((id) => ({ id, ...phones, name: buyerName, address: buyerAddress })) } });
    },
  });
  const logs: string[] = [];
  const deps = { admin, now: () => now, minDurationMs: 0, log: (m: string) => logs.push(m) };
  const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
  const base = (slug: string, extra: Record<string, unknown> = {}) => ({ slug, orderNumber: "#1001", phone: "0300 1234567", ip: `${ip}`, ...extra });
  let orderId = "";
  try {
    for (const scope of [shop, other]) await db.storeWorkspace.create({ data: { shop: scope, displayName: `Store ${scope.slice(0, 8)}` } });
    const account = await db.courierAccount.create({ data: { shop, provider: "SELF", label: "Own riders" } });
    const order = await db.merchantOrder.create({ data: {
      shop, externalId: "gid://shopify/Order/1001", name: "#1001", city: "Lahore", source: "SHOPIFY", currency: "PKR",
      totalMinor: 125099n, orderDate: now, sourceUpdatedAt: now, paymentMethod: "COD", paymentStatus: "PENDING",
    } });
    orderId = order.id;
    const shipment = await db.shipment.create({ data: {
      shop, orderId: order.id, provider: "SELF", accountId: account.id, trackingNumber: "TRK-1", status: "IN_TRANSIT",
      statusAt: now, codMinor: 125099n, currency: "PKR", createdAt: now,
    } });
    await db.shipmentEvent.create({ data: {
      shop, shipmentId: shipment.id, accountId: account.id, eventKey: "e1", source: "TEST", status: "IN_TRANSIT", occurredAt: now, applied: true,
    } });
    // A later second parcel for the same order shows too; a voided one never does.
    await db.shipment.create({ data: {
      shop, orderId: order.id, provider: "SELF", accountId: account.id, trackingNumber: "TRK-2", status: "BOOKED",
      statusAt: now, codMinor: 0n, currency: "PKR", createdAt: new Date(now.getTime() + 1000),
    } });
    await db.shipment.create({ data: {
      shop, orderId: order.id, provider: "SELF", accountId: account.id, trackingNumber: "TRK-VOID", status: "VOIDED",
      statusAt: now, codMinor: 0n, currency: "PKR", createdAt: new Date(now.getTime() + 2000),
    } });

    // Off by default: the slug does not resolve until the merchant turns it on.
    assert.equal(await resolveLookupShop("A".repeat(22)), null);
    const off = await setLookupEnabled(shop, false);
    assert.equal(off.slug, null);
    const on = await setLookupEnabled(shop, true);
    assert.ok(on.slug && /^[A-Za-z0-9_-]{22}$/.test(on.slug));
    const slug = on.slug;
    assert.equal((await resolveLookupShop(slug))?.shop, shop);
    assert.equal((await setLookupEnabled(shop, true)).slug, slug);
    // Disabled pages stop resolving; rotation changes the address.
    await setLookupEnabled(shop, false);
    assert.equal(await resolveLookupShop(slug), null);
    const rotated = await setLookupEnabled(shop, true, true);
    assert.notEqual(rotated.slug, slug);
    assert.equal(await resolveLookupShop(slug), null);
    const live = rotated.slug as string;

    // Success: status and timeline only.
    const found = await lookupByOrderNumber(base(live, { ip: "198.51.100.1" }), deps);
    assert.equal(found.kind, "found");
    const text = JSON.stringify(found);
    for (const secret of [buyerName, buyerAddress, "1234567", "923001234567", shop]) assert.ok(!text.includes(secret), `leaked ${secret}`);
    assert.ok(found.kind === "found" && found.views.length === 2);
    assert.ok(found.kind === "found" && found.views[0].trackingNumber === "TRK-2" && found.views[1].trackingNumber === "TRK-1");
    assert.ok(found.kind === "found" && found.views[1].timeline.length === 1 && found.views[0].timeline.length === 0);
    assert.ok(!text.includes("TRK-VOID"));

    // Wrong order and wrong phone are indistinguishable.
    const wrongOrder = await lookupByOrderNumber(base(live, { orderNumber: "#9999", ip: "198.51.100.2" }), deps);
    const wrongPhone = await lookupByOrderNumber(base(live, { phone: "03009999999", ip: "198.51.100.3" }), deps);
    const badFormat = await lookupByOrderNumber(base(live, { phone: "12", ip: "198.51.100.4" }), deps);
    assert.deepEqual(wrongOrder, { kind: "no_match" });
    assert.deepEqual(wrongPhone, wrongOrder);
    assert.deepEqual(badFormat, wrongOrder);
    // A missing order makes zero Shopify calls; an existing order with a wrong phone makes one.
    let before = shopifyCalls;
    await lookupByOrderNumber(base(live, { orderNumber: "#8888", ip: "198.51.100.5" }), deps);
    assert.equal(shopifyCalls - before, 0);
    before = shopifyCalls;
    await lookupByOrderNumber(base(live, { phone: "03008888888", orderNumber: "#1001", ip: "198.51.100.6" }), deps);
    assert.equal(shopifyCalls - before, 1);

    // Unknown slug: same miss, no Shopify call.
    assert.deepEqual(await lookupByOrderNumber(base("B".repeat(22), { ip: "198.51.100.7" }), deps), { kind: "no_match" });

    // Another shop's slug cannot see this shop's order.
    const otherSlug = (await setLookupEnabled(other, true)).slug as string;
    assert.deepEqual(await lookupByOrderNumber(base(otherSlug, { ip: "198.51.100.8" }), deps), { kind: "no_match" });

    // Shipping-address phone absent but order phone present also matches.
    phones = { phone: "923001234567", shippingAddress: null };
    assert.equal((await lookupByOrderNumber(base(live, { ip: "198.51.100.9" }), deps)).kind, "found");
    phones = { phone: null, shippingAddress: { phone: "+92 300 1234567" } };

    // Order bucket: 5 failures from 5 different IPs lock the order, even with the right phone.
    for (let i = 0; i < 5; i++) {
      const miss = await lookupByOrderNumber(base(live, { orderNumber: "#7777", phone: "03001111111", ip: `198.51.101.${i}` }), deps);
      assert.equal(miss.kind, "no_match");
    }
    const locked = await lookupByOrderNumber(base(live, { orderNumber: "#7777", ip: "198.51.101.50" }), deps);
    assert.equal(locked.kind, "limited");
    // Successes are refunded, so a genuine buyer is never locked out of #1001 by their own checks.
    for (let i = 0; i < 8; i++) assert.equal((await lookupByOrderNumber(base(live, { ip: `198.51.102.${i}` }), deps)).kind, "found");

    // IP bucket: the 11th request from one address is limited, whatever it asks.
    const results = [];
    for (let i = 0; i < 12; i++) results.push((await lookupByOrderNumber(base(live, { orderNumber: `#5${i}`, ip: "198.51.103.1" }), deps)).kind);
    assert.deepEqual(results.filter((kind) => kind === "limited").length, 2);

    // No trusted IP: the fallback bucket is per slug, so exhausting one slug does not block another.
    const fallbackLimit = 120;
    for (let i = 0; i < fallbackLimit; i++) await lookupByOrderNumber(base(live, { orderNumber: "#6000", ip: null }), deps);
    assert.equal((await lookupByOrderNumber(base(live, { ip: null }), deps)).kind, "limited");
    assert.equal((await lookupByOrderNumber(base(otherSlug, { ip: null }), deps)).kind, "no_match");
    assert.deepEqual(await lookupByOrderNumber(base("short", { ip: null }), deps), { kind: "no_match" });

    // Permission failure is explicit, logged, and not charged to the order.
    mode = "denied";
    logs.length = 0;
    const denied = await lookupByOrderNumber(base(live, { ip: "198.51.104.1" }), deps);
    assert.deepEqual(denied, { kind: "unavailable", reason: "permission" });
    // Accepted oracle (documented): a missing order reads nothing from Shopify, so it answers no_match.
    assert.deepEqual(await lookupByOrderNumber(base(live, { orderNumber: "#4242", ip: "198.51.104.2" }), deps), { kind: "no_match" });
    assert.equal(logs.length, 1);
    assert.match(logs[0], /denied buyer phone access/);
    assert.ok(logs.every((line) => !line.includes("1234567")));
    // A THROWN GraphqlQueryError with ACCESS_DENIED is the same explicit permission outcome.
    mode = "thrown";
    const details: unknown[] = [];
    const thrownDeps = { ...deps, log: (_m: string, detail: unknown) => details.push(detail) };
    assert.deepEqual(await lookupByOrderNumber(base(live, { ip: "198.51.104.3" }), thrownDeps), { kind: "unavailable", reason: "permission" });
    assert.deepEqual(details, [{ shop, classification: "permission", codes: ["ACCESS_DENIED"] }]);
    mode = "ok";
  } finally {
    await db.rateLimitBucket.deleteMany({ where: { OR: [{ shop: { in: [shop, other] } }, { scope: "lookup-ip", key: { not: "" } }] } });
    for (const scope of [shop, other]) {
      await db.shipmentEvent.deleteMany({ where: { shop: scope } });
      await db.shipment.deleteMany({ where: { shop: scope } });
      await db.merchantOrder.deleteMany({ where: { shop: scope } });
      await db.courierAccount.deleteMany({ where: { shop: scope } });
      await db.trackingBrand.deleteMany({ where: { shop: scope } });
      await db.storeWorkspace.deleteMany({ where: { shop: scope } });
    }
    void orderId;
    await db.$disconnect();
  }
});
