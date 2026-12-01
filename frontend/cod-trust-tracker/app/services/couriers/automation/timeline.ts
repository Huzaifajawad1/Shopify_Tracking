export const timelineTypes = {
  BOOKING: "Booking attempts", JOB: "Worker jobs", CANCEL: "Cancels", TAG: "Order tags", FULFIL: "Fulfilment",
  CITY: "City lists and mapping", SWEEP: "Automatic booking", API: "Courier API events", SHARE: "Tracking links",
} as const;
export type TimelineType = keyof typeof timelineTypes;
export type TimelineOutcome = "ok" | "failed" | "review" | "info";

export type TimelineRow = {
  id: string; at: Date; type: TimelineType; outcome: TimelineOutcome; title: string; detail: string;
  accountId: string | null; orderName: string | null; trackingNumber: string | null;
};

export const timelinePageSize = 30;
export function isTimelineType(value: string): value is TimelineType {
  return Object.hasOwn(timelineTypes, value);
}
