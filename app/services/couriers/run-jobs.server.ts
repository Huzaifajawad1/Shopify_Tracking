import { processBookJob, sweepStaleBookingAttempts, type BookingDeps } from "./booking.server";
import { enqueueDueCityRefreshes, runCityRefresh } from "./automation/city-cache.server";
import { enqueueDueAutoBookSweeps, runAutoBookSweep } from "./automation/rules.server";
import { claimCourierJob, failCourierJob, finishCourierJob } from "./job-queue.server";
import { enqueueDueTrackRefreshes, runPaymentRefresh, runTrackRefresh } from "./tracking-sync.server";

/**
 * Claim and run one courier job. Returns false when the queue is empty. The worker passes no options and
 * claims across all shops; `options.shop` limits the claim to one shop (used by tests sharing a database).
 */
export async function processCourierJob(deps: BookingDeps = {}, options: { shop?: string } = {}) {
  const job = await claimCourierJob(new Date(), options.shop);
  if (!job) return false;
  try {
    let note: string | null = null;
    // CITY_REFRESH and AUTO_BOOK_SWEEP are not in the shared CourierJobKind type, so compare as text.
    const kind: string = job.kind;
    if (kind === "CITY_REFRESH") note = await runCityRefresh(job.shop, deps);
    else if (kind === "AUTO_BOOK_SWEEP") note = await runAutoBookSweep(job.shop);
    else if (job.kind === "BOOK") await processBookJob(job.shop, job.payload, deps);
    else if (job.kind === "TRACK_REFRESH") note = await runTrackRefresh(job.shop);
    else if (job.kind === "PAYMENT_REFRESH") note = await runPaymentRefresh(job.shop);
    await finishCourierJob(job, note);
  } catch {
    // Messages from unexpected errors can hold buyer data. Keep the row text generic.
    await failCourierJob(job, "The courier job could not be completed. It will retry, or check the worker log.");
  }
  return true;
}

/** Periodic housekeeping for the worker loop. */
export async function courierMaintenance(now = new Date(), scope: { shops?: string[] } = {}) {
  await sweepStaleBookingAttempts(now, scope);
  await enqueueDueTrackRefreshes(now, scope);
  await enqueueDueCityRefreshes(now, scope);
  await enqueueDueAutoBookSweeps(now, scope);
}
