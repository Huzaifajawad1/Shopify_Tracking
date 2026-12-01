import { storableCourierMessage } from "../stored-message";
import db from "../../../db.server";

export type BookingLogKind = "CANCEL" | "TAG" | "FULFIL" | "CITY_REFRESH" | "CITY_MAP" | "AUTO_BOOK_SWEEP" | "SHARE";
export type BookingLogOutcome = "OK" | "FAILED" | "REVIEW" | "INFO";

export type BookingLogInput = {
  shop: string; kind: BookingLogKind; outcome: BookingLogOutcome; message: string;
  orderId?: string; accountId?: string; shipmentId?: string; trackingNumber?: string; actorId?: string;
};

/** Best effort. A log failure must never change a booking, cancel or sweep outcome. Messages hold no buyer data. */
export async function writeBookingLog(entry: BookingLogInput) {
  try {
    await db.bookingLogEntry.create({ data: { ...entry, message: storableCourierMessage(entry.message, 500) } });
  } catch {
    // Ignored on purpose.
  }
}
