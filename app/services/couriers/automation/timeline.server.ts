import db from "../../../db.server";

import { isTimelineType, timelinePageSize, timelineTypes, type TimelineOutcome, type TimelineRow, type TimelineType } from "./timeline";

export { isTimelineType, timelinePageSize, timelineTypes };
export type { TimelineOutcome, TimelineRow, TimelineType };

const maxPage = 20;


const logKindType: Record<string, TimelineType> = {
  CANCEL: "CANCEL", TAG: "TAG", FULFIL: "FULFIL", CITY_REFRESH: "CITY", CITY_MAP: "CITY", AUTO_BOOK_SWEEP: "SWEEP", SHARE: "SHARE",
};
const jobLabels: Record<string, string> = {
  BOOK: "Booking job", TRACK_REFRESH: "Tracking refresh", PAYMENT_REFRESH: "Remittance refresh",
  CITY_REFRESH: "City list refresh", AUTO_BOOK_SWEEP: "Automatic booking sweep",
};

type Filters = { type?: TimelineType; accountId?: string; q?: string; failedOnly?: boolean; page: number };

/**
 * Merge the booking attempts, worker jobs, automation log and applied courier API events of one store.
 * Each source is read newest first up to the requested page, then merged, so paging stays shop-scoped and bounded.
 */
export async function readTimeline(shop: string, filters: Filters) {
  const page = Math.max(1, Math.min(maxPage, filters.page));
  const take = page * timelinePageSize + 1;
  const wants = (type: TimelineType) => !filters.type || filters.type === type;
  const q = filters.q?.trim().slice(0, 80) || "";
  const tracking = q ? { contains: q.toUpperCase() } : undefined;
  const orderIds = q ? (await db.merchantOrder.findMany({
    where: { shop, name: { contains: q, mode: "insensitive" } }, select: { id: true }, take: 100,
  })).map((order) => order.id) : [];
  const search = q ? [{ trackingNumber: tracking }, { orderId: { in: orderIds } }] : undefined;
  const account = filters.accountId ? { accountId: filters.accountId } : {};

  const [attempts, jobs, logs, events] = await Promise.all([
    wants("BOOKING") ? db.courierBookingAttempt.findMany({
      where: { shop, ...account, ...(filters.failedOnly ? { state: { in: ["FAILED", "REVIEW"] } } : {}), ...(search ? { OR: search } : {}) },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take,
      select: { id: true, accountId: true, orderId: true, state: true, trackingNumber: true, errorMessage: true, updatedAt: true },
    }) : [],
    wants("JOB") && !q && !filters.accountId ? db.courierJob.findMany({
      where: { shop, ...(filters.failedOnly ? { OR: [{ state: "FAILED" }, { lastError: { not: null } }] } : {}) },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take, select: { id: true, kind: true, state: true, attempts: true, lastError: true, updatedAt: true },
    }) : [],
    db.bookingLogEntry.findMany({
      where: {
        shop, ...account, ...(filters.failedOnly ? { outcome: { in: ["FAILED", "REVIEW"] } } : {}), ...(search ? { OR: search } : {}),
        ...(filters.type && !["BOOKING", "JOB", "API"].includes(filters.type)
          ? { kind: { in: Object.entries(logKindType).filter(([, type]) => type === filters.type).map(([kind]) => kind) } }
          : filters.type ? { id: "" } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take,
    }),
    wants("API") && !filters.failedOnly ? db.shipmentEvent.findMany({
      where: {
        shop, source: "API", ...account,
        ...(q ? { OR: [{ shipment: { trackingNumber: tracking } }, { shipment: { orderId: { in: orderIds } } }] } : {}),
      },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take,
      select: { id: true, accountId: true, status: true, rawStatus: true, note: true, applied: true, occurredAt: true, shipment: { select: { trackingNumber: true, orderId: true } } },
    }) : [],
  ]);

  const ids = new Set<string>();
  for (const a of attempts) ids.add(a.orderId);
  for (const l of logs) if (l.orderId) ids.add(l.orderId);
  for (const e of events) ids.add(e.shipment.orderId);
  const names = ids.size ? new Map((await db.merchantOrder.findMany({ where: { shop, id: { in: [...ids] } }, select: { id: true, name: true } })).map((o) => [o.id, o.name])) : new Map<string, string>();

  const rows: TimelineRow[] = [
    ...attempts.map((a): TimelineRow => ({
      id: `attempt:${a.id}`, at: a.updatedAt, type: "BOOKING",
      outcome: a.state === "BOOKED" ? (a.errorMessage ? "review" : "ok") : a.state === "FAILED" ? "failed" : "review",
      title: a.state === "BOOKED" ? "Booked" : a.state === "FAILED" ? "Booking failed" : a.state === "REVIEW" ? "Booking needs a portal check" : "Booking in progress",
      detail: a.errorMessage ?? "", accountId: a.accountId, orderName: names.get(a.orderId) ?? null, trackingNumber: a.trackingNumber,
    })),
    ...jobs.map((j): TimelineRow => ({
      id: `job:${j.id}`, at: j.updatedAt, type: "JOB", outcome: j.state === "FAILED" ? "failed" : j.lastError ? "review" : j.state === "DONE" ? "ok" : "info",
      title: `${jobLabels[j.kind] ?? j.kind} ${j.state.toLowerCase()}`, detail: j.lastError ?? (j.attempts > 1 ? `Attempt ${j.attempts}.` : ""),
      accountId: null, orderName: null, trackingNumber: null,
    })),
    ...logs.map((l): TimelineRow => ({
      id: `log:${l.id}`, at: l.createdAt, type: logKindType[l.kind] ?? "SWEEP",
      outcome: l.outcome === "OK" ? "ok" : l.outcome === "FAILED" ? "failed" : l.outcome === "REVIEW" ? "review" : "info",
      title: ({ CANCEL: "Cancel at courier", TAG: "Shopify order tags", FULFIL: "Shopify fulfilment", CITY_REFRESH: "City list refresh", CITY_MAP: "City mapping", AUTO_BOOK_SWEEP: "Automatic booking", SHARE: "Tracking link" } as Record<string, string>)[l.kind] ?? l.kind,
      detail: l.message, accountId: l.accountId, orderName: l.orderId ? names.get(l.orderId) ?? null : null, trackingNumber: l.trackingNumber,
    })),
    ...events.map((e): TimelineRow => ({
      id: `event:${e.id}`, at: e.occurredAt, type: "API", outcome: e.applied ? "ok" : "info",
      title: `Courier status ${e.status.toLowerCase().replace(/_/g, " ")}`, detail: [e.rawStatus, e.note, e.applied ? "" : "Recorded without changing status."].filter(Boolean).join(" · "),
      accountId: e.accountId, orderName: names.get(e.shipment.orderId) ?? null, trackingNumber: e.shipment.trackingNumber,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1));

  const start = (page - 1) * timelinePageSize;
  return { rows: rows.slice(start, start + timelinePageSize), hasNext: rows.length > start + timelinePageSize, page };
}
