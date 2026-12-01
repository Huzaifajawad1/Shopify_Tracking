import type { Prisma } from "@prisma/client";
import db from "../../db.server";

export type CourierJobKind = "BOOK" | "TRACK_REFRESH" | "PAYMENT_REFRESH" | "CITY_REFRESH" | "AUTO_BOOK_SWEEP";
export type ClaimedCourierJob = {
  id: string; shop: string; kind: CourierJobKind; payload: unknown; attempts: number; lockedAt: Date;
};

export const maxCourierJobAttempts = 4;
const staleLockMs = 10 * 60_000;

export function courierRetryDelayMs(attempts: number) {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 60 * 60_000);
}

export const uninstalledJobError = "Store uninstalled";

/** The subset of `shops` that is still installed. A shop with no workspace row counts as installed (matches shopify-jobs). */
export async function installedShops(shops: string[]) {
  if (!shops.length) return new Set<string>();
  const gone = await db.storeWorkspace.findMany({
    where: { shop: { in: shops }, uninstalledAt: { not: null } }, select: { shop: true },
  });
  const goneSet = new Set(gone.map((row) => row.shop));
  return new Set(shops.filter((shop) => !goneSet.has(shop)));
}

export async function enqueueCourierJob(
  shop: string, kind: CourierJobKind, payload: Prisma.InputJsonValue, client: Pick<typeof db, "courierJob"> = db,
) {
  // The partial unique index allows one open refresh job per shop. BOOK jobs are never deduplicated.
  const created = await client.courierJob.createMany({ data: [{ shop, kind, payload }], skipDuplicates: true });
  return created.count > 0;
}

/**
 * Claim the next due job. The production worker passes no `shop` and serves every shop. Tests pass
 * `shop` so a run never claims, or fails stale jobs of, another shop's rows in a shared database.
 */
export async function claimCourierJob(now = new Date(), shop?: string): Promise<ClaimedCourierJob | undefined> {
  const stale = new Date(now.getTime() - staleLockMs);
  await db.courierJob.updateMany({
    where: { state: "RUNNING", lockedAt: { lt: stale }, attempts: { gte: maxCourierJobAttempts }, ...(shop ? { shop } : {}) },
    data: { state: "FAILED", lockedAt: null, lastError: "The worker stopped before finishing this job." },
  });
  // Open jobs of an uninstalled shop never run: fail them with a clear reason instead of leaving them queued.
  await db.$executeRaw`
    UPDATE "CourierJob" AS job
    SET "state" = 'FAILED', "lockedAt" = NULL, "lastError" = ${uninstalledJobError},
        "updatedAt" = (${now}::timestamptz AT TIME ZONE 'UTC')
    WHERE job."state" IN ('QUEUED', 'RUNNING')
      AND (${shop ?? null}::text IS NULL OR job."shop" = ${shop ?? null}::text)
      AND EXISTS (SELECT 1 FROM "StoreWorkspace" AS store WHERE store."shop" = job."shop" AND store."uninstalledAt" IS NOT NULL)
  `;
  const [job] = await db.$queryRaw<ClaimedCourierJob[]>`
    UPDATE "CourierJob"
    SET "state" = 'RUNNING',
        "attempts" = "attempts" + 1,
        "lockedAt" = (${now}::timestamptz AT TIME ZONE 'UTC'),
        "updatedAt" = (${now}::timestamptz AT TIME ZONE 'UTC')
    WHERE "id" = (
      SELECT job."id" FROM "CourierJob" AS job
      WHERE job."attempts" < ${maxCourierJobAttempts}
        AND (${shop ?? null}::text IS NULL OR job."shop" = ${shop ?? null}::text)
        AND NOT EXISTS (SELECT 1 FROM "StoreWorkspace" AS store WHERE store."shop" = job."shop" AND store."uninstalledAt" IS NOT NULL)
        AND ((job."state" = 'QUEUED' AND job."runAfter" <= (${now}::timestamptz AT TIME ZONE 'UTC'))
          OR (job."state" = 'RUNNING' AND job."lockedAt" < (${stale}::timestamptz AT TIME ZONE 'UTC')))
      ORDER BY job."runAfter", job."createdAt"
      FOR UPDATE OF job SKIP LOCKED LIMIT 1
    )
    RETURNING "id", "shop", "kind", "payload", "attempts", "lockedAt"
  `;
  return job;
}

export function finishCourierJob(job: ClaimedCourierJob, lastError: string | null = null) {
  return db.courierJob.updateMany({
    where: { id: job.id, state: "RUNNING", lockedAt: job.lockedAt },
    data: { state: "DONE", lockedAt: null, lastError },
  });
}

export function failCourierJob(job: ClaimedCourierJob, message: string) {
  const terminal = job.attempts >= maxCourierJobAttempts;
  return db.courierJob.updateMany({
    where: { id: job.id, state: "RUNNING", lockedAt: job.lockedAt },
    data: {
      state: terminal ? "FAILED" : "QUEUED", lockedAt: null, lastError: message,
      runAfter: new Date(Date.now() + courierRetryDelayMs(job.attempts)),
    },
  });
}
