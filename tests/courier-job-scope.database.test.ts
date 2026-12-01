import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";

const enabled = env.RUN_FINANCE_DB_TEST === "1";

test("a shop-scoped job claim never takes another shop's job, and an unscoped claim still serves every shop", { skip: !enabled }, async () => {
  assert.ok(env.DATABASE_URL, "Point DATABASE_URL at a migrated synthetic test database.");
  const { default: db } = await import("../app/db.server");
  const { claimCourierJob, enqueueCourierJob, finishCourierJob } = await import("../app/services/couriers/job-queue.server");
  const { processCourierJob } = await import("../app/services/couriers/run-jobs.server");
  const run = randomUUID();
  const mine = `job-scope-a-${run}.myshopify.com`;
  const other = `job-scope-b-${run}.myshopify.com`;
  try {
    // The other shop's job is older, so an unscoped queue would serve it first.
    await enqueueCourierJob(other, "BOOK", { orderIds: [] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await enqueueCourierJob(mine, "BOOK", { orderIds: [] });

    const claimed = await claimCourierJob(new Date(), mine);
    assert.equal(claimed?.shop, mine);
    assert.equal(await claimCourierJob(new Date(), mine), undefined, "no second claim for this shop, and never the other shop's job");
    assert.equal((await db.courierJob.findFirstOrThrow({ where: { shop: other } })).state, "QUEUED");
    assert.equal((await db.courierJob.findFirstOrThrow({ where: { shop: other } })).attempts, 0);
    await finishCourierJob(claimed!);

    // A scoped run of the job runner leaves the other shop's job alone, while the production call still claims it.
    assert.equal(await processCourierJob({}, { shop: mine }), false);
    assert.equal((await db.courierJob.findFirstOrThrow({ where: { shop: other } })).state, "QUEUED");
    // Make it the oldest due job in the database so the unscoped claim cannot take a parallel test's job instead.
    await db.courierJob.updateMany({ where: { shop: other }, data: { runAfter: new Date("2000-01-01T00:00:00Z") } });
    assert.equal((await claimCourierJob())?.shop, other, "an unscoped claim serves any shop's due job");
  } finally {
    await db.courierJob.deleteMany({ where: { shop: { in: [mine, other] } } });
    await db.$disconnect();
  }
});
