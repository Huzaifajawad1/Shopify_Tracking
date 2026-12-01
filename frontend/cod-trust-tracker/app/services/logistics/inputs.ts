import { parseCsv } from "../csv";
import { isShipmentStatus, type ShipmentStatus } from "./shipment-status";

export class LogisticsInputError extends Error {}

export const bookingWorksheetLimit = 200;

export function textField(form: FormData, field: string) {
  const value = form.get(field);
  return typeof value === "string" ? value.trim() : "";
}

export function trackingReference(value: string) {
  const normalized = value.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{1,63}$/.test(normalized)) {
    throw new LogisticsInputError("Enter a tracking number with 2–64 letters, digits or dashes.");
  }
  return normalized;
}

export function pieceCount(value: string, fallback = 1) {
  if (!value) return fallback;
  if (!/^[1-9]\d{0,2}$/.test(value) || Number(value) > 100) {
    throw new LogisticsInputError("Enter a piece count from 1 to 100.");
  }
  return Number(value);
}

export function minorAmount(value: string) {
  if (!value) return undefined;
  if (!/^\d{1,15}$/.test(value)) {
    throw new LogisticsInputError("Enter the COD amount in integer minor units, without a decimal point.");
  }
  return BigInt(value);
}

export function shipmentTimestamp(value: string, now = new Date()) {
  if (!value) return now;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new LogisticsInputError("Use an ISO timestamp with a timezone, for example 2026-10-26T14:30:00+05:00.");
  }
  const date = new Date(value);
  const calendar = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(calendar.getTime())
    || calendar.toISOString().slice(0, 10) !== value.slice(0, 10)
    || date.getTime() > now.getTime()) {
    throw new LogisticsInputError("Enter a valid timestamp at or before the current time.");
  }
  return date;
}

export function carrierStatus(value: string): ShipmentStatus {
  const status = value.trim().toUpperCase();
  if (!isShipmentStatus(status)) {
    throw new LogisticsInputError("Choose a supported shipment status.");
  }
  return status;
}

export const shipmentHeaders = ["order_ref", "tracking_number", "cod_minor", "pieces"] as const;
export const trackingHeaders = ["tracking_number", "status", "occurred_at", "reference"] as const;

export function readShipmentCsv(text: string) {
  return parseCsv(text, [...shipmentHeaders]).map(([ref, tracking, codMinor, pieces], index) => {
    const row = index + 2;
    try {
      if (!ref.trim() || ref.length > 255) throw new LogisticsInputError("Enter an order reference.");
      return {
        orderRef: ref.trim(), trackingNumber: trackingReference(tracking),
        codMinor: minorAmount(codMinor.trim()), pieces: pieceCount(pieces.trim()), row,
      };
    } catch (error) {
      if (!(error instanceof LogisticsInputError)) throw error;
      return { row, error: error.message };
    }
  });
}

export function parseShipmentCsv(text: string) {
  return readShipmentCsv(text).map((row) => {
    if (row.error !== undefined) throw new LogisticsInputError(`Row ${row.row}. ${row.error}`);
    return row;
  });
}

export function parseTrackingCsv(text: string) {
  return parseCsv(text, [...trackingHeaders]).map(([tracking, status, occurredAt, reference], index) => {
    try {
      const trimmed = reference.trim();
      if (!occurredAt.trim() || !trimmed || trimmed.length > 256) {
        throw new LogisticsInputError("Supply a timestamp and a carrier event reference of at most 256 characters.");
      }
      const normalizedStatus = carrierStatus(status);
      if (["VOIDED", "REATTEMPT_REQUESTED", "BOOKED", "DISPATCHED"].includes(normalizedStatus)) {
        throw new LogisticsInputError("Use the shipment controls for booking, void and handoff actions.");
      }
      return {
        trackingNumber: trackingReference(tracking), status: normalizedStatus,
        occurredAt: shipmentTimestamp(occurredAt.trim()), reference: trimmed, row: index + 2,
      };
    } catch (error) {
      throw new LogisticsInputError(`Row ${index + 2}. ${(error as Error).message}`);
    }
  });
}
