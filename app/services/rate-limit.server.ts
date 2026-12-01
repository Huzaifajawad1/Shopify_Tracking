import { Prisma } from "@prisma/client";
import db from "../db.server";
import { protectedReference } from "./secrets.server";

export type RateLimitRule = { limit: number; windowMs: number };
export type RateLimitDecision = { allowed: boolean; count: number; limit: number; retryAfterSeconds: number };
type Client = Pick<typeof db, "$queryRaw" | "$executeRaw">;

/** HMAC-keyed bucket id. The raw value (IP, order number) is never stored. */
export function bucketKey(scope: string, value: string, shop = "") {
  return protectedReference(`${shop}\u0000${value}`, `rate-limit:${scope}`);
}

// Postgres evaluates the whole upsert atomically per key, so parallel instances cannot over-admit.
// Time is bound as epoch milliseconds so the caller's clock (and the fake clock in tests) decides expiry.
const utc = (ms: number) => Prisma.sql`(to_timestamp(${ms}::double precision / 1000.0) AT TIME ZONE 'UTC')`;

/** Counts one hit in a fixed window. `allowed` is false once `limit` hits are used in the window. */
export async function hitRateLimit(
  input: { scope: string; key: string; shop?: string | null } & RateLimitRule,
  now = new Date(), client: Client = db,
): Promise<RateLimitDecision> {
  const at = now.getTime();
  const rows = await client.$queryRaw<{ count: number; expiresAt: Date }[]>(Prisma.sql`
    INSERT INTO "RateLimitBucket" AS b ("key", "scope", "shop", "count", "windowStart", "expiresAt")
    VALUES (${input.key}, ${input.scope}, ${input.shop ?? null}, 1, ${utc(at)}, ${utc(at + input.windowMs)})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN b."expiresAt" <= ${utc(at)} THEN 1 ELSE b."count" + 1 END,
      "windowStart" = CASE WHEN b."expiresAt" <= ${utc(at)} THEN ${utc(at)} ELSE b."windowStart" END,
      "expiresAt" = CASE WHEN b."expiresAt" <= ${utc(at)} THEN ${utc(at + input.windowMs)} ELSE b."expiresAt" END
    RETURNING b."count" AS "count", b."expiresAt" AS "expiresAt"`);
  const row = rows[0];
  if (!row) throw new Error("Rate limit counter did not return a row.");
  const count = Number(row.count);
  return {
    allowed: count <= input.limit, count, limit: input.limit,
    retryAfterSeconds: Math.max(1, Math.ceil((new Date(row.expiresAt).getTime() - at) / 1000)),
  };
}

/** Gives back one hit, for attempts that should only count when they fail. Never goes below zero. */
export async function refundRateLimit(key: string, now = new Date(), client: Client = db) {
  await client.$executeRaw(Prisma.sql`
    UPDATE "RateLimitBucket" SET "count" = GREATEST("count" - 1, 0)
    WHERE "key" = ${key} AND "expiresAt" > ${utc(now.getTime())}`);
}

/** Deletes expired counters. Returns the number removed. Call it from the worker on a timer. */
export async function pruneRateLimits(now = new Date(), client: Client = db) {
  return Number(await client.$executeRaw(Prisma.sql`DELETE FROM "RateLimitBucket" WHERE "expiresAt" <= ${utc(now.getTime())}`));
}

/** Shop redaction: removes the shop's per-order buckets. */
export function deleteShopRateLimits(shop: string, client: Pick<typeof db, "rateLimitBucket"> = db) {
  return client.rateLimitBucket.deleteMany({ where: { shop } });
}
