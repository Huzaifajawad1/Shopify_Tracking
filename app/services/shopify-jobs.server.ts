import { randomUUID } from "node:crypto";
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { syncShopifyOrder, syncShopifyOrders } from "./orders.server";
import { maxShopifyJobAttempts, retryDelayMs, shopifyBackfillEventId } from "./shopify-event";
import { logShopifyFailure } from "./shopify-errors";
import { assessOrderRisk, assessRecentOrders } from "./order-risk/order-risk.server";

const backfillIntervalMs = 15 * 60_000;

export async function enqueueShopifyOrder(shop: string, eventId: string, topic: string, resourceId: string) {
  return db.shopifyJob.createMany({
    data: [{ shop, eventId: `${topic}:${eventId}`, topic, resourceId }],
    skipDuplicates: true,
  });
}

export async function enqueueShopifyBackfill(shop: string) {
  const eventId = shopifyBackfillEventId;
  await db.shopifyJob.createMany({
    data: [{ shop, eventId, topic: "BACKFILL", resourceId: "" }],
    skipDuplicates: true,
  });
  await db.shopifyJob.updateMany({
    where: { shop, eventId, status: { in: ["COMPLETED", "FAILED"] } },
    data: { status: "PENDING", attempts: 0, completedAt: null, lastError: null, runAfter: new Date() },
  });
}

/** Reuse the last successful backfill to recover events missed by webhook delivery. */
export function requeueDueShopifyBackfills(now = new Date()) {
  const cutoff = new Date(now.getTime() - backfillIntervalMs);
  // Prisma's timestamp columns hold UTC values regardless of the PostgreSQL session timezone.
  return db.$executeRaw`
    UPDATE "ShopifyJob"
    SET "status" = 'PENDING', "attempts" = 0, "completedAt" = NULL,
        "lastError" = NULL, "runAfter" = (${now}::timestamptz AT TIME ZONE 'UTC'),
        "updatedAt" = (${now}::timestamptz AT TIME ZONE 'UTC')
    WHERE "id" IN (
      SELECT job."id" FROM "ShopifyJob" AS job
      JOIN "StoreWorkspace" AS store ON store."shop" = job."shop" AND store."uninstalledAt" IS NULL
      JOIN "Session" AS session ON session."id" = 'offline_' || job."shop"
        AND session."shop" = job."shop" AND NOT session."isOnline"
      WHERE job."eventId" = ${shopifyBackfillEventId} AND job."topic" = 'BACKFILL'
        AND job."status" = 'COMPLETED' AND job."completedAt" <= (${cutoff}::timestamptz AT TIME ZONE 'UTC')
      ORDER BY job."completedAt", job."id"
      FOR UPDATE OF job SKIP LOCKED LIMIT 100
    )
  `;
}

type ClaimedJob = { id: string; shop: string; topic: string; resourceId: string; attempts: number };

async function claimShopifyJob(lockId: string) {
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + 120_000);
  await db.shopifyJob.updateMany({
    where: { status: "RUNNING", lockedUntil: { lt: now }, attempts: { gte: maxShopifyJobAttempts } },
    data: { status: "FAILED", lockId: null, lockedUntil: null, lastError: "The last processing lease expired." },
  });
  const [job] = await db.$queryRaw<ClaimedJob[]>`
    UPDATE "ShopifyJob"
    SET "status" = 'RUNNING',
        "attempts" = "attempts" + 1,
        "lockId" = ${lockId},
        "lockedUntil" = (${lockedUntil}::timestamptz AT TIME ZONE 'UTC'),
        "updatedAt" = (${now}::timestamptz AT TIME ZONE 'UTC')
    WHERE "id" = (
      SELECT job."id" FROM "ShopifyJob" AS job
      JOIN "StoreWorkspace" AS store ON store."shop" = job."shop"
      WHERE store."uninstalledAt" IS NULL AND job."attempts" < ${maxShopifyJobAttempts}
        AND ((job."status" = 'PENDING' AND job."runAfter" <= (${now}::timestamptz AT TIME ZONE 'UTC'))
          OR (job."status" = 'RUNNING' AND job."lockedUntil" < (${now}::timestamptz AT TIME ZONE 'UTC')))
      ORDER BY job."runAfter", job."createdAt"
      FOR UPDATE OF job SKIP LOCKED LIMIT 1
    )
    RETURNING "id", "shop", "topic", "resourceId", "attempts"
  `;
  return job;
}

async function syncClaimedJob(job: ClaimedJob) {
  const { admin } = await unauthenticated.admin(job.shop);
  if (job.topic === "BACKFILL") {
    return (await syncShopifyOrders(admin, job.shop)).hasMore;
  }
  await syncShopifyOrder(admin, job.shop, job.resourceId);
  return false;
}

// Risk checks run after the sync commits so a Shopify read for buyer details never holds the store lock.
// A failure never fails the order sync; staff can re-assess from Order risk.
async function assessSyncedOrders(job: ClaimedJob) {
  try {
    const { admin } = await unauthenticated.admin(job.shop);
    if (job.topic === "BACKFILL") {
      await assessRecentOrders(job.shop, admin, 25);
      return;
    }
    const outcome = await assessOrderRisk(job.shop, admin, job.resourceId);
    if (!outcome.holdRecommended) return;
    await db.$transaction(async (tx) => {
      const order = await tx.merchantOrder.findFirst({
        where: { shop: job.shop, id: outcome.orderId, readiness: { in: ["PENDING", "REVIEW"] } },
        select: { readiness: true },
      });
      if (!order) return;
      await tx.merchantOrder.updateMany({
        where: { shop: job.shop, id: outcome.orderId, readiness: order.readiness },
        data: { readiness: "HOLD" },
      });
      await tx.orderReviewEvent.create({
        data: {
          shop: job.shop, orderId: outcome.orderId, actorId: "order-risk",
          previous: order.readiness, next: "HOLD",
        },
      });
    });
  } catch (error) {
    logShopifyFailure("Order risk assessment was skipped for a synced job.", error, { shop: job.shop });
  }
}

export async function processShopifyJob(sync = syncClaimedJob, assess: (job: ClaimedJob) => Promise<void> = assessSyncedOrders) {
  const lockId = randomUUID();
  const job = await claimShopifyJob(lockId);
  if (!job) return false;
  let synced = false;

  try {
    // Hold a per-shop lock while loading/refreshing the offline token and syncing.
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${job.shop}, 1))`;
      const active = await tx.storeWorkspace.findUnique({
        where: { shop: job.shop, uninstalledAt: null },
        select: { shop: true },
      });
      const currentJob = await tx.shopifyJob.findUnique({ where: { id: job.id, lockId }, select: { id: true } });
      if (!active || !currentJob) return;
      const hasMore = await sync(job);
      await tx.shopifyJob.updateMany({
        where: { id: job.id, lockId },
        data: {
          status: hasMore ? "PENDING" : "COMPLETED",
          lockedUntil: null,
          lockId: null,
          completedAt: hasMore ? null : new Date(),
          runAfter: new Date(),
          attempts: hasMore ? 0 : job.attempts,
          lastError: null,
        },
      });
    }, { timeout: 90_000 });
    synced = true;
  } catch {
    await db.shopifyJob.updateMany({
      where: { id: job.id, lockId },
      data: {
        status: job.attempts >= maxShopifyJobAttempts ? "FAILED" : "PENDING",
        lockedUntil: null,
        lockId: null,
        runAfter: new Date(Date.now() + retryDelayMs(job.attempts)),
        lastError: "Shopify order sync could not be completed. Check the app connection and order permissions.",
      },
    });
  }
  if (synced) await assess(job);
  return true;
}
