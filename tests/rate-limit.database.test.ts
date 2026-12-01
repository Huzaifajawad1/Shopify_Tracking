import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("Postgres rate limiter: atomic, windowed, shop-scoped, prunable", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const rl = await import("../app/services/rate-limit.server");
  const run = randomUUID();
  const rule = { limit: 5, windowMs: 60_000 };
  const t0 = new Date("2026-12-02T10:00:00Z");
  const keys: string[] = [];
  const key = (value: string, shop?: string) => { const k = rl.bucketKey("test", `${run}-${value}`, shop); keys.push(k); return k; };
  try {
    // 20 parallel hits: exactly 5 allowed.
    const hot = key("hot");
    const decisions = await Promise.all(Array.from({ length: 20 }, () => rl.hitRateLimit({ scope: "test", key: hot, ...rule }, t0)));
    assert.equal(decisions.filter((d) => d.allowed).length, 5);
    assert.deepEqual(decisions.map((d) => d.count).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));

    // Still blocked inside the window, with a sensible retry hint; allowed again after it.
    const inside = await rl.hitRateLimit({ scope: "test", key: hot, ...rule }, new Date(t0.getTime() + 59_000));
    assert.equal(inside.allowed, false);
    assert.equal(inside.retryAfterSeconds, 1);
    const after = await rl.hitRateLimit({ scope: "test", key: hot, ...rule }, new Date(t0.getTime() + 60_000));
    assert.deepEqual([after.allowed, after.count], [true, 1]);

    // Refund gives one hit back and never goes negative.
    const refunded = key("refund");
    for (let i = 0; i < 5; i++) await rl.hitRateLimit({ scope: "test", key: refunded, ...rule }, t0);
    assert.equal((await rl.hitRateLimit({ scope: "test", key: refunded, ...rule }, t0)).allowed, false);
    await rl.refundRateLimit(refunded, t0);
    await rl.refundRateLimit(refunded, t0);
    assert.equal((await rl.hitRateLimit({ scope: "test", key: refunded, ...rule }, t0)).allowed, true);
    const empty = key("empty");
    await rl.hitRateLimit({ scope: "test", key: empty, ...rule }, t0);
    for (let i = 0; i < 4; i++) await rl.refundRateLimit(empty, t0);
    assert.equal((await db.rateLimitBucket.findUniqueOrThrow({ where: { key: empty } })).count, 0);

    // Same order number in two shops uses separate buckets.
    const shopA = `rl-a-${run}.myshopify.com`, shopB = `rl-b-${run}.myshopify.com`;
    const a = key("#1001", shopA), b = key("#1001", shopB);
    assert.notEqual(a, b);
    for (let i = 0; i < 5; i++) await rl.hitRateLimit({ scope: "test", key: a, shop: shopA, ...rule }, t0);
    assert.equal((await rl.hitRateLimit({ scope: "test", key: a, shop: shopA, ...rule }, t0)).allowed, false);
    assert.equal((await rl.hitRateLimit({ scope: "test", key: b, shop: shopB, ...rule }, t0)).allowed, true);

    // No raw value is stored.
    const stored = await db.rateLimitBucket.findMany({ where: { key: { in: keys } } });
    for (const row of stored) assert.match(row.key, /^[0-9a-f]{64}$/);

    // Shop redaction removes only that shop's buckets.
    assert.equal((await rl.deleteShopRateLimits(shopA)).count, 1);
    assert.ok(await db.rateLimitBucket.findUnique({ where: { key: b } }));

    // Prune removes expired rows only.
    const fresh = key("fresh");
    await rl.hitRateLimit({ scope: "test", key: fresh, ...rule }, new Date(t0.getTime() + 3_600_000));
    const removed = await rl.pruneRateLimits(new Date(t0.getTime() + 3_600_000));
    assert.ok(removed >= 4);
    assert.equal(await db.rateLimitBucket.findUnique({ where: { key: hot } }), null);
    assert.ok(await db.rateLimitBucket.findUnique({ where: { key: fresh } }));
  } finally {
    await db.rateLimitBucket.deleteMany({ where: { key: { in: keys } } });
    await db.$disconnect();
  }
});
