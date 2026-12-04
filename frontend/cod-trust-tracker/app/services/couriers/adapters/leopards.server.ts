import type { ShipmentStatus } from "../../logistics/shipment-status";
import { CourierHttp, CourierRequestError, asRecord, cleanReference, courierApiBase } from "../http.server";
import { minorToWholeRupees } from "../money";
import type {
  CourierBookingRequest, CourierBookingResult, CourierCity, CourierConnector, CourierPaymentResult,
  CourierSettings, CourierTrackingEvent, CourierTrackingResult,
} from "../types";
import { pakistanMobile, parsePakistanDateTime, safeCourierMessage } from "./pk-datetime";

// Leopards eCom Merchant API V2 (vendor PDF, "API Documentation Version 2.0").
// https://github.com/arhumayunarain/shopify-courier-tracking/blob/main/Doc/eCom-Merchant-APIs-V2.pdf
const provider = "Leopards";
const format = "/format/json/";
// The guide gives no tracking limit (50 CNs for payment, charges and EPOD), so stay conservative.
const trackBatch = 25;

const leopardsStatuses: Record<string, ShipmentStatus> = {
  "pickup request not send": "BOOKED",
  "pickup request sent": "BOOKED",
  "shipment picked": "IN_TRANSIT",
  "arrived at station": "IN_TRANSIT",
  dispatched: "IN_TRANSIT",
  "assign to courier": "IN_TRANSIT",
  "out for delivery": "OUT_FOR_DELIVERY",
  delivered: "DELIVERED",
  pending: "DELIVERY_FAILED",
  "being return": "RETURN_IN_TRANSIT",
  "ready for return": "RETURN_IN_TRANSIT",
  "returned to shipper": "RETURNED",
};

function mapStatus(raw: string | null): ShipmentStatus | undefined {
  const key = raw?.trim().toLowerCase().replace(/\s+/g, " ");
  return key && Object.hasOwn(leopardsStatuses, key) ? leopardsStatuses[key] : undefined;
}

const normalizeCity = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

export class LeopardsConnector implements CourierConnector {
  readonly provider = "LEOPARDS" as const;
  private readonly http: CourierHttp;
  private readonly auth: { api_key: string; api_password: string };
  private cityCache: { id: string; name: string; origin: boolean; destination: boolean }[] | null = null;

  constructor(
    credentials: Record<string, string>, request: typeof fetch = fetch, private readonly settings: CourierSettings = {},
  ) {
    this.http = new CourierHttp(provider, courierApiBase(this.provider, settings.apiBaseUrl), request);
    this.auth = { api_key: credentials.apiKey ?? "", api_password: credentials.apiPassword ?? "" };
  }

  /**
   * Leopards answers HTTP 200 with `status: 0` for failures, including a bad key. A definite `status: 0`
   * means the request was refused. A reply with neither flag is unreadable and may have been processed.
   */
  private checked(raw: unknown, action: string, writes: boolean) {
    const body = asRecord(raw, provider);
    const flag = String(body.status);
    if (flag === "1") return body;
    if (flag !== "0") {
      throw new CourierRequestError(`${provider} returned an unreadable ${action} response.`, { ambiguous: writes });
    }
    const reason = typeof body.error === "string" ? body.error : "";
    if (/invalid api|api key|api password|authenticat|unauthori/i.test(reason)) {
      throw new CourierRequestError("Leopards did not authorize this merchant account.");
    }
    // A reason that repeats the key or password is dropped whole rather than echoed.
    const echoes = [this.auth.api_key, this.auth.api_password].some((secret) => secret && reason.includes(secret));
    const safe = echoes ? "" : safeCourierMessage(reason);
    throw new CourierRequestError(`Leopards rejected the ${action} request.${safe ? ` ${safe}` : ""}`);
  }

  private async post(endpoint: string, action: string, fields: Record<string, unknown>, writes = false) {
    // Credentials travel in the POST body, never the query string, so they stay out of access logs.
    return this.checked(
      await this.http.json({ method: "POST", path: `${endpoint}${format}`, json: { ...this.auth, ...fields } }),
      action, writes,
    );
  }

  private async loadCities() {
    if (this.cityCache) return this.cityCache;
    const body = await this.post("getAllCities", "city list", {});
    if (!Array.isArray(body.city_list)) throw new CourierRequestError("Leopards did not return a city list.");
    const cities = body.city_list.flatMap((row: unknown) => {
      if (typeof row !== "object" || row === null) return [];
      const record = row as Record<string, unknown>;
      const id = cleanReference(record.id);
      const name = typeof record.name === "string" ? record.name.trim() : "";
      if (!id || !name) return [];
      return [{ id, name, origin: record.allow_as_origin !== false, destination: record.allow_as_destination !== false }];
    });
    if (!cities.length) throw new CourierRequestError("Leopards did not return a city list.");
    return (this.cityCache = cities);
  }

  async checkConnection() {
    await this.loadCities();
  }

  async cities(): Promise<CourierCity[]> {
    return (await this.loadCities()).map(({ id, name }) => ({ code: id, name }));
  }

  private async resolveCity(name: string, role: "origin" | "destination") {
    const wanted = normalizeCity(name);
    const matches = (await this.loadCities()).filter((city) => normalizeCity(city.name) === wanted && city[role]);
    if (matches.length !== 1) {
      throw new CourierRequestError(
        `Leopards has no single ${role} city matching "${name.trim().slice(0, 60)}". Fix the ${role} city to a Leopards city name and book again.`,
      );
    }
    return matches[0].id;
  }

  private async originCityId(request: CourierBookingRequest) {
    const configured = (this.settings.originCity ?? request.shipper.originCity ?? "").trim();
    if (!configured) throw new CourierRequestError("Set the Leopards origin city in the courier settings before booking.");
    if (configured.toLowerCase() === "self" || /^\d+$/.test(configured)) return configured.toLowerCase();
    return this.resolveCity(configured, "origin");
  }

  async book(request: CourierBookingRequest): Promise<CourierBookingResult> {
    const phone = pakistanMobile(request.consignee.phone);
    if (!phone) throw new CourierRequestError("The consignee phone is not a Pakistani mobile number. Fix it before booking.");
    const address = [request.consignee.address1, request.consignee.address2].map((part) => part.trim()).filter(Boolean).join(", ");
    if (!address) throw new CourierRequestError("The consignee address is missing. Fix it before booking.");
    const weight = Math.round(request.weightGrams || this.settings.defaultWeightGrams || 0);
    if (!(weight > 0)) throw new CourierRequestError("Set a parcel weight or a default weight before booking with Leopards.");
    const amount = minorToWholeRupees(request.codMinor, request.currency);
    // City lookups are read-only, so any failure here is definite: nothing was booked yet.
    const destination = request.destinationCity.code && /^\d+$/.test(request.destinationCity.code)
      ? request.destinationCity.code
      : await this.resolveCity(request.destinationCity.name, "destination");
    const origin = await this.originCityId(request);
    const body = await this.post("bookPacket", "booking", {
      booked_packet_weight: weight,
      booked_packet_no_piece: Math.max(1, Math.trunc(request.pieces)),
      booked_packet_collect_amount: amount,
      booked_packet_order_id: request.orderReference,
      origin_city: origin,
      destination_city: destination,
      shipment_name_eng: "self",
      shipment_email: "self",
      shipment_phone: "self",
      shipment_address: "self",
      consignment_name_eng: request.consignee.name.trim(),
      consignment_email: "",
      consignment_phone: phone,
      consignment_phone_two: "",
      consignment_address: address,
      special_instructions: request.specialInstructions.trim().slice(0, 300) || "None",
      shipment_type: request.serviceType || this.settings.serviceType || "overnight",
    }, true);
    const trackingNumber = cleanReference(body.track_number);
    if (!trackingNumber) {
      throw new CourierRequestError("Leopards accepted the booking but returned no tracking number.", { ambiguous: true });
    }
    // `slip_link` is only a browser URL, not a documented PDF endpoint, so no label is claimed.
    return { trackingNumber, labelAvailable: false };
  }

  /**
   * Pre-retry duplicate check. `getShipmentDetailsByOrderID` takes `shipment_order_id[]` and answers
   * `{ status: 1, data: [{ track_number, booked_packet_order_id, booked_packet_status, ... }] }`
   * (eCom Merchant API V2, "Get Shipment Details By Order ID(s)"). The guide does not say what a missing
   * order returns, so only `status: 1` with a `data` array counts as an answer. A `status: 0` reply, a
   * non-matching or cancelled row, several rows for one reference or a row without a tracking number is
   * unclear and throws, which keeps the booking attempt in review.
   */
  async findBookingByReference(orderReference: string): Promise<{ trackingNumber: string } | null> {
    const reference = orderReference.trim();
    const unclear = (why: string) => new CourierRequestError(`Leopards gave an unclear answer to the order lookup (${why}).`, { ambiguous: true });
    if (!reference) throw unclear("no order reference");
    const body = await this.post("getShipmentDetailsByOrderID", "order lookup", { shipment_order_id: [reference] });
    if (!Array.isArray(body.data)) throw unclear("no data list");
    if (body.data.length === 0) return null;
    const rows = body.data.map((row: unknown) => (typeof row === "object" && row !== null ? row as Record<string, unknown> : {}));
    const matches = rows.filter((row) => cleanReference(row.booked_packet_order_id) === reference);
    if (matches.length !== rows.length) throw unclear("rows for another order");
    if (matches.length > 1) throw unclear("several shipments for one order");
    const [match] = matches;
    if (/cancel/i.test(cleanReference(match.booked_packet_status) ?? "")) throw unclear("the shipment is cancelled");
    const trackingNumber = cleanReference(match.track_number);
    if (!trackingNumber) throw unclear("no tracking number");
    return { trackingNumber };
  }

  async cancel(trackingNumber: string): Promise<void> {
    await this.post("cancelBookedPackets", "cancellation", { cn_numbers: trackingNumber }, true);
  }

  private parsePacket(packet: Record<string, unknown>): CourierTrackingResult {
    const rawStatus = cleanReference(packet.booked_packet_status);
    const cn = cleanReference(packet.track_number) ?? "";
    const detail = packet["Tracking Detail"];
    const events: CourierTrackingEvent[] = [];
    if (Array.isArray(detail)) {
      for (const row of detail) {
        if (typeof row !== "object" || row === null) continue;
        const record = row as Record<string, unknown>;
        // The official JSON misspells the key as `Staus`. Receiver names are never read.
        const eventStatus = cleanReference(record.Status ?? record.Staus);
        const activity = typeof record["Activity Date"] === "string" ? record["Activity Date"] : "";
        const occurredAt = parsePakistanDateTime(activity);
        if (!eventStatus || !occurredAt) continue;
        events.push({
          status: mapStatus(eventStatus), rawStatus: eventStatus, occurredAt,
          reference: `${cn}|${activity.trim()}|${eventStatus}`,
        });
      }
    }
    return { status: mapStatus(rawStatus), rawStatus, ...(events.length ? { events } : {}) };
  }

  async trackMany(trackingNumbers: string[]): Promise<Map<string, CourierTrackingResult>> {
    const unique = [...new Set(trackingNumbers)];
    const results = new Map<string, CourierTrackingResult>();
    for (let start = 0; start < unique.length; start += trackBatch) {
      const batch = unique.slice(start, start + trackBatch);
      const body = await this.post("trackBookedPacket", "tracking", { track_numbers: batch.join(",") });
      if (!Array.isArray(body.packet_list)) throw new CourierRequestError("Leopards did not return tracking details.");
      const wanted = new Map(batch.map((number) => [number.toUpperCase(), number]));
      for (const row of body.packet_list) {
        if (typeof row !== "object" || row === null) continue;
        const packet = row as Record<string, unknown>;
        const original = wanted.get(cleanReference(packet.track_number)?.toUpperCase() ?? "");
        if (original) results.set(original, this.parsePacket(packet));
      }
    }
    return results;
  }

  async track(trackingNumber: string): Promise<CourierTrackingResult> {
    const result = (await this.trackMany([trackingNumber])).get(trackingNumber);
    if (!result) throw new CourierRequestError("Leopards returned no tracking for this tracking number.");
    return result;
  }

  /** "Courier reported" only: Leopards documents a payment status string per CN, not a bank credit. */
  async paymentStatus(trackingNumber: string): Promise<CourierPaymentResult> {
    // getPaymentDetails is documented as GET only, so the credentials unavoidably ride in the query string.
    const query = new URLSearchParams({ ...this.auth, cn_numbers: trackingNumber });
    const body = this.checked(
      await this.http.json({ path: `getPaymentDetails${format}?${query}` }), "payment status", false,
    );
    if (!Array.isArray(body.payment_list)) throw new CourierRequestError("Leopards did not return payment details.");
    const row = body.payment_list.find((item: unknown) =>
      typeof item === "object" && item !== null
      && cleanReference((item as Record<string, unknown>).booked_packet_cn)?.toUpperCase() === trackingNumber.toUpperCase());
    if (!row) throw new CourierRequestError("Leopards returned payment details for a different tracking number.");
    const record = row as Record<string, unknown>;
    const date = cleanReference(record.invoice_cheque_date);
    return {
      // The status strings are not enumerated in the guide, so only an exact "Paid" counts as settled.
      settledByProvider: cleanReference(record.status)?.toLowerCase() === "paid",
      settlementDate: date && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : null,
      upfrontReference: cleanReference(record.invoice_cheque_no),
      reserveReference: null,
    };
  }
}
