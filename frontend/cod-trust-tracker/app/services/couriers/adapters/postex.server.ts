import type { ShipmentStatus } from "../../logistics/shipment-status";
import { CourierHttp, CourierRequestError, asRecord, cleanReference, courierApiBase } from "../http.server";
import { minorToWholeRupees } from "../money";
import type {
  CourierBookingRequest, CourierBookingResult, CourierCity, CourierConnector, CourierPaymentResult,
  CourierSettings, CourierTrackingResult,
} from "../types";
import { pakistanMobile, safeCourierMessage } from "./pk-datetime";

// PostEx Merchant API Integration Guide v4.1.9, §§3.1, 3.8, 3.10, 3.14.
// https://www.scribd.com/document/709743090/PostEx-COD-API-Integration-Guide-V4-1-9-1

const postExStatuses: Record<string, ShipmentStatus> = {
  unbooked: "BOOKED",
  booked: "BOOKED",
  "postex warehouse": "IN_TRANSIT",
  "at postex warehouse": "IN_TRANSIT",
  "out for delivery": "OUT_FOR_DELIVERY",
  delivered: "DELIVERED",
  returned: "RETURNED",
  "delivery under review": "DELIVERY_FAILED",
  "picked by postex": "IN_TRANSIT",
  "out for return": "RETURN_IN_TRANSIT",
  attempted: "DELIVERY_FAILED",
  "en-route to postex warehouse": "IN_TRANSIT",
};

const postExHistory: Record<string, ShipmentStatus> = {
  "0001": "BOOKED",
  "0002": "RETURNED",
  "0003": "IN_TRANSIT",
  "0004": "IN_TRANSIT",
  "0005": "DELIVERED",
  "0006": "RETURNED",
  "0007": "RETURNED",
  "0008": "DELIVERY_FAILED",
  "0013": "DELIVERY_FAILED",
};

const provider = "PostEx";

function checkTracking(payload: Record<string, unknown>, expected: string) {
  if (cleanReference(payload.trackingNumber)?.toUpperCase() !== expected.toUpperCase()) {
    throw new CourierRequestError("PostEx returned a different tracking number.");
  }
}

// `track-bulk-order` is documented as a GET with a JSON body, which fetch cannot send, so
// `trackMany` runs sequential-limited `track` calls (3 at a time) instead.
const trackConcurrency = 3;

export class PostExConnector implements CourierConnector {
  readonly provider = "POSTEX" as const;
  private readonly http: CourierHttp;
  private readonly pickupAddressCode: string | undefined;
  private readonly storeAddressCode: string | undefined;

  /** Accepts a bare token (legacy) or the credential record `{ token, pickupAddressCode?, storeAddressCode? }`. */
  constructor(credentials: string | Record<string, string>, request: typeof fetch = fetch, settings: CourierSettings = {}) {
    const record = typeof credentials === "string" ? { token: credentials } : credentials;
    this.http = new CourierHttp(provider, courierApiBase(this.provider, settings.apiBaseUrl), request, { token: record.token ?? "" });
    this.pickupAddressCode = record.pickupAddressCode?.trim() || undefined;
    this.storeAddressCode = record.storeAddressCode?.trim() || undefined;
  }

  private envelope(raw: unknown, ambiguousOnFailure = false) {
    const envelope = asRecord(raw, provider);
    const status = String(envelope.statusCode);
    if (status === "401" || status === "403") {
      throw new CourierRequestError("PostEx did not authorize this merchant account.");
    }
    if (status === "404") {
      throw new CourierRequestError("PostEx could not find this record for the merchant account.");
    }
    if (status !== "200") {
      // A missing, non-numeric or server-error code may hide a created order, so it is never a definite refusal.
      const unclear = !/^[1-5]\d\d$/.test(status) || status.startsWith("5");
      const reason = safeCourierMessage(envelope.statusMessage);
      throw new CourierRequestError(
        `PostEx rejected the request.${reason ? ` ${reason}` : " Check the merchant account."}`,
        { ambiguous: ambiguousOnFailure || unclear },
      );
    }
    return envelope;
  }

  private async getData(path: string): Promise<unknown> {
    return this.envelope(await this.http.json({ path })).dist;
  }

  private async operationalCities() {
    const data = await this.getData("v2/get-operational-city");
    if (!Array.isArray(data) || !data.some((row) =>
      row && typeof row === "object" && typeof row.operationalCityName === "string",
    )) {
      throw new CourierRequestError("PostEx did not return an operational city list.");
    }
    return data as { operationalCityName?: unknown }[];
  }

  async book(request: CourierBookingRequest): Promise<CourierBookingResult> {
    const phone = pakistanMobile(request.consignee.phone);
    if (!phone) throw new CourierRequestError("The consignee phone is not a Pakistani mobile number. Fix it before booking.");
    const city = request.destinationCity.name.trim();
    if (!city) throw new CourierRequestError("The consignee city is missing. Fix it before booking.");
    const address = [request.consignee.address1, request.consignee.address2].map((part) => part.trim()).filter(Boolean).join(", ");
    if (!address) throw new CourierRequestError("The consignee address is missing. Fix it before booking.");
    // The guide's sample sends whole rupees; paisa amounts are rejected rather than rounded.
    const invoicePayment = minorToWholeRupees(request.codMinor, request.currency);
    const body = {
      orderRefNumber: request.orderReference,
      invoicePayment,
      orderDetail: request.productDescription.slice(0, 500),
      customerName: request.consignee.name.trim(),
      customerPhone: phone,
      deliveryAddress: address,
      transactionNotes: request.specialInstructions.slice(0, 500),
      cityName: city,
      invoiceDivision: 1,
      items: Math.max(1, Math.trunc(request.pieces)),
      ...(this.pickupAddressCode ? { pickupAddressCode: this.pickupAddressCode } : {}),
      ...(this.storeAddressCode ? { storeAddressCode: this.storeAddressCode } : {}),
      orderType: "Normal",
    };
    const reply = await this.http.json({ method: "POST", path: "v3/create-order", json: body });
    // A definite statusCode failure means PostEx refused the order. Anything unreadable may be a created order.
    const dist = asRecord(this.envelope(reply).dist, provider);
    const trackingNumber = cleanReference(dist.trackingNumber);
    if (!trackingNumber) {
      throw new CourierRequestError("PostEx accepted the booking but returned no tracking number.", { ambiguous: true });
    }
    return { trackingNumber, labelAvailable: true };
  }

  async cancel(trackingNumber: string): Promise<void> {
    const reply = await this.http.json({ method: "PUT", path: "v1/cancel-order", json: { trackingNumber } });
    this.envelope(reply);
  }

  async trackMany(trackingNumbers: string[]): Promise<Map<string, CourierTrackingResult>> {
    const unique = [...new Set(trackingNumbers)];
    const results = new Map<string, CourierTrackingResult>();
    const errors: unknown[] = [];
    let next = 0;
    const worker = async () => {
      while (next < unique.length) {
        const number = unique[next++];
        try {
          results.set(number, await this.track(number));
        } catch (error) {
          errors.push(error);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(trackConcurrency, unique.length) }, worker));
    if (!results.size && errors.length) throw errors[0];
    return results;
  }

  async checkConnection() {
    await this.operationalCities();
  }

  async cities(): Promise<CourierCity[]> {
    return (await this.operationalCities()).flatMap((row) =>
      typeof row?.operationalCityName === "string" ? [{ name: row.operationalCityName }] : []);
  }

  async track(trackingNumber: string): Promise<CourierTrackingResult> {
    const payload = asRecord(await this.getData(`v1/track-order/${encodeURIComponent(trackingNumber)}`), provider);
    checkTracking(payload, trackingNumber);
    const rawStatus = cleanReference(payload.transactionStatus);
    const normalized = rawStatus?.toLowerCase();
    let status = normalized && Object.hasOwn(postExStatuses, normalized) ? postExStatuses[normalized] : undefined;
    if (!rawStatus && Array.isArray(payload.transactionStatusHistory) && payload.transactionStatusHistory.length === 1) {
      const event = asRecord(payload.transactionStatusHistory[0], provider);
      const code = cleanReference(event.transactionStatusMessageCode);
      if (code && Object.hasOwn(postExHistory, code)) status = postExHistory[code];
      return { status, rawStatus: code ? `PostEx ${code}` : null };
    }
    return { status, rawStatus };
  }

  async paymentStatus(trackingNumber: string): Promise<CourierPaymentResult> {
    const payload = asRecord(await this.getData(`v1/payment-status/${encodeURIComponent(trackingNumber)}`), provider);
    checkTracking(payload, trackingNumber);
    if (typeof payload.settle !== "boolean") {
      throw new CourierRequestError("PostEx did not return a valid settlement flag.");
    }
    return {
      settledByProvider: payload.settle,
      settlementDate: cleanReference(payload.settlementDate),
      upfrontReference: cleanReference(payload.cprNumber_1),
      reserveReference: cleanReference(payload.cprNumber_2),
    };
  }

  async label(trackingNumbers: string | string[]): Promise<Uint8Array<ArrayBuffer>> {
    const numbers = Array.isArray(trackingNumbers) ? trackingNumbers : [trackingNumbers];
    if (numbers.length !== 1) throw new CourierRequestError("PostEx labels are fetched one parcel at a time.");
    const query = new URLSearchParams({ trackingNumbers: numbers[0] });
    return this.http.pdf({ path: `v1/get-invoice?${query}` });
  }
}
