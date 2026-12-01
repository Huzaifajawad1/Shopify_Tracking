import db from "../../../db.server";

export const automationJobKinds = ["CITY_REFRESH", "AUTO_BOOK_SWEEP"] as const;
export type AutomationJobKind = (typeof automationJobKinds)[number];

/** One open job per shop and kind. The partial unique index on CourierJob drops a duplicate. */
export async function enqueueAutomationJob(shop: string, kind: AutomationJobKind) {
  const created = await db.courierJob.createMany({ data: [{ shop, kind, payload: {} }], skipDuplicates: true });
  return created.count > 0;
}
