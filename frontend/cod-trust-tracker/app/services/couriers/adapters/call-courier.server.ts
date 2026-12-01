import type { ShipmentStatus } from "../../logistics/shipment-status";
import { CourierHttp, CourierRequestError, cleanReference } from "../http.server";
import type {
  CourierConnector, CourierTrackingEvent, CourierTrackingResult,
} from "../types";
import { parsePakistanDateTime } from "./pk-datetime";

// Secondary evidence only: unauthenticated probe plus an open-source tracking plugin. No vendor
// document found. https://github.com/HuzaifaIrfan-Web/callcourier_com_pk-api-plugin
const api = "https://cod.callcourier.com.pk/api/CallCourier/";
const provider = "Call Courier";

// Only values seen in the wild are mapped. Everything else stays unmapped with its raw text.
const callCourierStatuses: Record<string, ShipmentStatus> = {
  booked: "BOOKED",
  "consignment booked": "BOOKED",
  "out for delivery": "OUT_FOR_DELIVERY",
  delivered: "DELIVERED",
  "consignment delivered": "DELIVERED",
};

function mapStatus(raw: string | null): ShipmentStatus | undefined {
  const key = raw?.trim().toLowerCase().replace(/\s+/g, " ");
  return key && Object.hasOwn(callCourierStatuses, key) ? callCourierStatuses[key] : undefined;
}

/**
 * The tracking endpoint is public and its rows carry consignee name, phone and address. This
 * adapter reads only the consignment number, operation text and timestamp of each row, and never
 * returns or logs the rest.
 */
export class CallCourierConnector implements CourierConnector {
  readonly provider = "CALL_COURIER" as const;
  private readonly http: CourierHttp;

  // Credentials and settings are accepted for the registry contract but unused: the endpoint is public.
  constructor(_credentials?: Record<string, string>, request: typeof fetch = fetch) {
    this.http = new CourierHttp(provider, api, request);
  }

  /** Reachability only. The tracking endpoint takes no credentials, so this cannot verify an account. */
  async checkConnection() {
    const list = await this.http.json({ path: "GetCityList" });
    if (!Array.isArray(list) || !list.length) throw new CourierRequestError("Call Courier did not return its city list.");
  }

  async track(trackingNumber: string): Promise<CourierTrackingResult> {
    const rows = await this.http.json({ path: `GetTackingHistory?cn=${encodeURIComponent(trackingNumber)}` });
    if (!Array.isArray(rows)) throw new CourierRequestError("Call Courier returned an unexpected response.");
    const events: CourierTrackingEvent[] = [];
    let matched = false;
    for (const row of rows) {
      if (typeof row !== "object" || row === null) continue;
      const record = row as Record<string, unknown>;
      if (cleanReference(record.ConsignmentNo)?.toUpperCase() !== trackingNumber.toUpperCase()) continue;
      matched = true;
      const rawStatus = cleanReference(record.ProcessDescForPortal) ?? cleanReference(record.OperationDesc);
      const when = typeof record.TransactionDate === "string" ? record.TransactionDate : "";
      const occurredAt = parsePakistanDateTime(when);
      if (!rawStatus || !occurredAt) continue;
      events.push({
        status: mapStatus(rawStatus), rawStatus, occurredAt, reference: `${trackingNumber}|${when.trim()}|${rawStatus}`,
      });
    }
    if (!matched) throw new CourierRequestError("Call Courier returned no tracking for this tracking number.");
    if (!events.length) throw new CourierRequestError("Call Courier tracking had no readable events.");
    events.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    const latest = events[events.length - 1];
    return { status: latest.status, rawStatus: latest.rawStatus, events };
  }
}
