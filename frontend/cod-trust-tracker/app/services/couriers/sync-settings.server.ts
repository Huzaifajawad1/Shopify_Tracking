import db from "../../db.server";
import { LogisticsInputError } from "../logistics/inputs";
import { defaultTrackingIntervalMinutes, isTrackingInterval, trackingIntervalOptions } from "./providers";

export async function getTrackingIntervalMinutes(shop: string) {
  const row = await db.courierSyncSettings.findUnique({ where: { shop } });
  return row && isTrackingInterval(row.trackingIntervalMinutes) ? row.trackingIntervalMinutes : defaultTrackingIntervalMinutes;
}

export async function saveTrackingIntervalMinutes(shop: string, minutes: number) {
  if (!isTrackingInterval(minutes)) throw new LogisticsInputError(`Choose ${trackingIntervalOptions.join(", ")} minutes.`);
  await db.courierSyncSettings.upsert({ where: { shop }, create: { shop, trackingIntervalMinutes: minutes }, update: { trackingIntervalMinutes: minutes } });
  return "Tracking refresh interval saved.";
}

/** Most recent time any shipment of this shop was polled for tracking. Null when none has been. */
export async function lastTrackingRefresh(shop: string) {
  const result = await db.shipment.aggregate({ where: { shop }, _max: { lastPolledAt: true } });
  return result._max.lastPolledAt;
}
