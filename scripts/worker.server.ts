import { setTimeout } from "node:timers/promises";
import db from "../app/db.server";
import { courierMaintenance, processCourierJob } from "../app/services/couriers/run-jobs.server";
import { pruneRateLimits } from "../app/services/rate-limit.server";
import { generateAllRecurringExpenses } from "../app/services/expenses.server";
import { khataAutopostSweep } from "../app/services/ledger/autopost.server";
import { whatsappReminderSweep } from "../app/services/ledger/reminders.server";
import { processShopifyJob, requeueDueShopifyBackfills } from "../app/services/shopify-jobs.server";

let stopping = false;
let nextReconciliationCheck = 0;
let nextCourierMaintenance = 0;
let nextRateLimitPrune = 0;
let nextRecurringExpenses = 0;
let nextKhataSweep = 0;
let nextWhatsAppReminderSweep = 0;
const stop = () => { stopping = true; };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

/** Runs one maintenance step. Logs only the error class: messages can hold courier, database or customer text. */
async function step(name: string, run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    console.error(`Worker maintenance step failed. step=${name} error=${error instanceof Error ? error.name : "UnknownError"}`);
  }
}

try {
  while (!stopping) {
    try {
      // Each maintenance step has its own try/catch and moves its timestamp first, so a failing step is retried on schedule
      // and can never block the job queues below.
      if (Date.now() >= nextReconciliationCheck) {
        nextReconciliationCheck = Date.now() + 60_000;
        await step("shopify-backfill-requeue", requeueDueShopifyBackfills);
      }
      if (Date.now() >= nextCourierMaintenance) {
        nextCourierMaintenance = Date.now() + 60_000;
        await step("courier-maintenance", courierMaintenance);
      }
      if (Date.now() >= nextRateLimitPrune) {
        nextRateLimitPrune = Date.now() + 3_600_000;
        await step("rate-limit-prune", pruneRateLimits);
      }
      if (Date.now() >= nextRecurringExpenses) {
        nextRecurringExpenses = Date.now() + 3_600_000;
        await step("recurring-expenses", () => generateAllRecurringExpenses());
      }
      if (Date.now() >= nextKhataSweep) {
        nextKhataSweep = Date.now() + 120_000;
        await step("khata-sweep", () => khataAutopostSweep());
      }
      if (Date.now() >= nextWhatsAppReminderSweep) {
        nextWhatsAppReminderSweep = Date.now() + 300_000;
        await step("whatsapp-reminders", () => whatsappReminderSweep());
      }
      const worked = await processShopifyJob();
      const courierWorked = await processCourierJob();
      if (!worked && !courierWorked) await setTimeout(1500);
    } catch (error) {
      // Log only the error class and a short code, never the message: it can hold courier or database text.
      const name = error instanceof Error ? error.name : "UnknownError";
      const rawCode = (error as { code?: unknown } | null)?.code;
      const code = typeof rawCode === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(rawCode) ? rawCode : undefined;
      console.error(`Worker could not access its job queues. Retrying. error=${name}${code ? ` code=${code}` : ""}`);
      await setTimeout(5000);
    }
  }
} finally {
  await db.$disconnect();
}
