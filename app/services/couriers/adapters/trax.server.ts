import type { ShipmentStatus } from "../../logistics/shipment-status";
import { CourierHttp, CourierRequestError, asRecord, cleanReference } from "../http.server";
import { minorToWholeRupees } from "../money";
import { normalizeApiBaseUrl } from "../providers";
import type {
  CourierBookingRequest, CourierBookingResult, CourierCity, CourierConnector, CourierSettings,
  CourierTrackingEvent, CourierTrackingResult,
} from "../types";

// SECONDARY evidence only: routes and fields come from a TypeScript client written against the
// Sonic API v2.0 document. Trax uses `status: 0` for success and answers errors with HTTP 200.
const provider = "Trax";
const shippingModes: Record<string, number> = { rush: 1, "saver plus": 2, swift: 3 };

const cleanText = (value: string) => value.replace(/\s+/g, " ").trim();

/** Substring rules from the reference client; "return ... delivered" must be checked before "delivered". */
export function mapTraxStatus(raw: string): ShipmentStatus | undefined {
  const text = raw.toLowerCase();
  if (text.includes("cancel")) return "VOIDED";
  if (text.includes("return")) {
    return text.includes("delivered") || text.includes("received by shipper") ? "RETURNED" : "RETURN_IN_TRANSIT";
  }
  if (text.includes("attempt") || text.includes("undelivered") || text.includes("failed") || text.includes("refused")) {
    return "DELIVERY_FAILED";
  }
  if (text.includes("out for delivery")) return "OUT_FOR_DELIVERY";
  if (text.includes("delivered")) return "DELIVERED";
  if (/picked|arrived|transit|dispatched|departed/.test(text)) return "IN_TRANSIT";
  if (text.includes("booked")) return "BOOKED";
  return undefined;
}

type TraxCity = { id: string; name: string; modes: string[] | null };

export class TraxConnector implements CourierConnector {
  readonly provider = "TRAX" as const;
  private readonly http: CourierHttp;
  private cityList?: TraxCity[];
  private readonly secrets: string[];

  constructor(
    private readonly credentials: Record<string, string>,
    request: typeof fetch = fetch,
    private readonly settings: CourierSettings = {},
  ) {
    const apiKey = credentials.apiKey?.trim() ?? "";
    this.secrets = [apiKey].filter(Boolean);
    const base = normalizeApiBaseUrl("TRAX", settings.apiBaseUrl);
    if (!base.ok) throw new CourierRequestError(`The saved Trax API address is not allowed. ${base.error}`);
    this.http = new CourierHttp(provider, base.url, request, { authorization: apiKey });
  }

  private safeMessage(value: unknown, fallback: string) {
    const text = typeof value === "string" ? cleanText(value).slice(0, 160) : "";
    if (!text) return fallback;
    return this.secrets.some((secret) => text.includes(secret)) ? fallback : text;
  }

  /** Success is `status: 0`. Any other number is a definite rejection answered with HTTP 200. */
  private checked(payload: unknown) {
    const record = asRecord(payload, provider);
    const raw = record.status;
    const status = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw) : NaN;
    if (!Number.isInteger(status)) throw new CourierRequestError("Trax returned an unexpected response.", { ambiguous: true });
    if (status !== 0) {
      throw new CourierRequestError(`Trax rejected the request: ${this.safeMessage(record.message, "no reason given")}`);
    }
    return record;
  }

  private async cityRows() {
    if (this.cityList) return this.cityList;
    const record = this.checked(await this.http.json({ path: "cities" }));
    if (!Array.isArray(record.cities)) throw new CourierRequestError("Trax did not return a city list.");
    this.cityList = record.cities.flatMap((item): TraxCity[] => {
      if (typeof item !== "object" || item === null) return [];
      const row = item as Record<string, unknown>;
      const id = cleanReference(row.id);
      const name = cleanReference(row.name);
      if (!id || !name) return [];
      const delivery = typeof row.delivery === "object" && row.delivery !== null
        ? (row.delivery as Record<string, unknown>).Regular : undefined;
      const modes = Array.isArray(delivery) ? delivery.filter((mode): mode is string => typeof mode === "string") : null;
      return [{ id, name, modes }];
    });
    return this.cityList;
  }

  async checkConnection() {
    await this.cityRows();
  }

  async cities(): Promise<CourierCity[]> {
    return (await this.cityRows()).map((city) => ({ code: city.id, name: city.name }));
  }

  private async pickupAddressId(originCity: string) {
    const record = this.checked(await this.http.json({ path: "pickup_addresses" }));
    const rows = (Array.isArray(record.pickup_addresses) ? record.pickup_addresses : []).flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const row = item as Record<string, unknown>;
      const id = cleanReference(row.id);
      return id ? [{ id, city: cleanReference(row.city)?.toLowerCase() ?? "" }] : [];
    });
    const inCity = rows.filter((row) => row.city === cleanText(originCity).toLowerCase());
    const pick = inCity.length === 1 ? inCity[0] : rows.length === 1 ? rows[0] : undefined;
    if (!pick) {
      throw new CourierRequestError(
        "Trax has no single pickup address for this origin city. Keep exactly one pickup address for it in the Trax portal, or book in the portal.",
      );
    }
    return Number(pick.id);
  }

  private async destination(request: CourierBookingRequest, mode: string) {
    const rows = await this.cityRows();
    const wantedName = cleanText(request.destinationCity.name).toLowerCase();
    const code = request.destinationCity.code?.trim();
    const city = (code && /^\d+$/.test(code) ? rows.find((row) => row.id === code) : undefined)
      ?? rows.find((row) => cleanText(row.name).toLowerCase() === wantedName);
    if (!city) {
      throw new CourierRequestError(
        `Trax has no delivery city named "${cleanText(request.destinationCity.name).slice(0, 60)}". Book this parcel in the Trax portal.`,
      );
    }
    if (city.modes && !city.modes.some((item) => item.toLowerCase() === mode)) {
      throw new CourierRequestError(`Trax does not offer the ${mode} service to ${city.name}.`);
    }
    return Number(city.id);
  }

  async book(request: CourierBookingRequest): Promise<CourierBookingResult> {
    // Validation first: nothing here has reached Trax, so these errors are definite.
    const amount = minorToWholeRupees(request.codMinor, request.currency);
    const mode = (request.serviceType || this.settings.serviceType || "Rush").trim().toLowerCase();
    if (!Object.hasOwn(shippingModes, mode)) throw new CourierRequestError("Trax service must be Rush, Saver Plus or Swift.");
    const productType = Number(this.credentials.productTypeId);
    if (!Number.isSafeInteger(productType) || productType <= 0) {
      throw new CourierRequestError("Enter the Trax product type ID from your Sonic API document before booking.");
    }
    const email = this.credentials.defaultEmail?.trim();
    if (!email) throw new CourierRequestError("Enter the email address Trax should use for consignees before booking.");
    const phone = request.consignee.phone.replace(/\D/g, "");
    const normalizedPhone = phone.length === 12 && phone.startsWith("92") ? `0${phone.slice(2)}` : phone;
    if (!/^03\d{9}$/.test(normalizedPhone)) throw new CourierRequestError("Trax needs the consignee mobile number in the form 03001234567.");
    const name = cleanText(request.consignee.name);
    const address = cleanText([request.consignee.address1, request.consignee.address2].filter(Boolean).join(", "));
    if (!name || name.length > 100) throw new CourierRequestError("The consignee name must be 1 to 100 characters for Trax.");
    if (!address || address.length > 190) throw new CourierRequestError("The consignee address must be 1 to 190 characters for Trax.");
    const weight = request.weightGrams / 1000;
    if (!Number.isFinite(weight) || weight <= 0) throw new CourierRequestError("Trax needs a parcel weight above zero.");
    const orderId = cleanText(request.orderReference);
    if (!orderId) throw new CourierRequestError("Trax needs an order reference.");

    // Documented lookups: /pickup_addresses and /cities. IDs are matched by name, so a missing
    // match stops the booking rather than guessing.
    const pickupAddressId = await this.pickupAddressId(request.shipper.originCity || this.settings.originCity || "");
    const cityId = await this.destination(request, mode);

    const record = this.checked(await this.http.json({
      path: "shipment/book",
      json: {
        service_type_id: 1,
        pickup_address_id: pickupAddressId,
        information_display: 0,
        consignee_city_id: cityId,
        consignee_name: name,
        consignee_address: address,
        consignee_phone_number_1: normalizedPhone,
        consignee_email_address: email,
        order_id: orderId,
        item_product_type_id: productType,
        item_description: cleanText(request.productDescription).slice(0, 190) || "Goods",
        item_quantity: request.pieces,
        item_insurance: 0,
        pickup_date: new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10),
        special_instructions: cleanText(request.specialInstructions).slice(0, 190),
        estimated_weight: weight,
        shipping_mode_id: shippingModes[mode],
        amount,
        payment_mode_id: 1,
        charges_mode_id: 4,
        open_shipment: 0,
      },
    }));
    const trackingNumber = cleanReference(record.tracking_number) ?? cleanReference(record["tracking number"]);
    if (!trackingNumber) throw new CourierRequestError("Trax confirmed the booking without a tracking number.", { ambiguous: true });
    return { trackingNumber, courierReference: orderId, labelAvailable: true };
  }

  async cancel(trackingNumber: string) {
    this.checked(await this.http.json({ path: "shipment/cancel", json: { tracking_number: trackingNumber } }));
  }

  async track(trackingNumber: string): Promise<CourierTrackingResult> {
    const query = new URLSearchParams({ tracking_number: trackingNumber, type: "0" });
    const record = this.checked(await this.http.json({ path: `shipment/track?${query}` }));
    const details = asRecord(record.details, provider);
    const echoed = cleanReference(details.tracking_number);
    if (echoed && echoed.toUpperCase() !== trackingNumber.toUpperCase()) {
      throw new CourierRequestError("Trax returned a different tracking number.");
    }
    const rows = Array.isArray(details.tracking_history) ? details.tracking_history : [];
    const events: CourierTrackingEvent[] = rows.flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const row = item as Record<string, unknown>;
      const rawStatus = cleanReference(row.status);
      // `date_time` is "DD/MM/YYYY hh:mm AM", so only the unix `timestamp` (seconds) is trusted.
      const seconds = typeof row.timestamp === "number" ? row.timestamp : Number(row.timestamp);
      if (!rawStatus || !Number.isFinite(seconds) || seconds <= 0) return [];
      return [{
        status: mapTraxStatus(rawStatus), rawStatus,
        occurredAt: new Date(seconds * 1000),
        reference: `${trackingNumber}:${seconds}:${rawStatus}`,
      }];
    }).sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    const latest = events.at(-1);
    return { status: latest?.status, rawStatus: latest?.rawStatus ?? null, events };
  }

  async label(trackingNumbers: string[]): Promise<Uint8Array<ArrayBuffer>> {
    if (trackingNumbers.length !== 1) throw new CourierRequestError("Trax labels are fetched one parcel at a time.");
    const query = new URLSearchParams({ tracking_number: trackingNumbers[0], type: "1" });
    const bytes = await this.http.bytes({ path: `shipment/air_waybill?${query}`, accept: "application/pdf", limit: 8_000_000 });
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      throw new CourierRequestError("Trax returned the label as a JPEG image. Download the airway bill from the Trax portal.");
    }
    if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new CourierRequestError("Trax did not return a PDF label. Download the airway bill from the Trax portal.");
    }
    return Uint8Array.from(bytes);
  }
}
