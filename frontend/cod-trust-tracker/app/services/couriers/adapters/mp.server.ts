import type { ShipmentStatus } from "../../logistics/shipment-status";
import { CourierHttp, CourierRequestError, asRecord, cleanReference, courierApiBase } from "../http.server";
import { minorToWholeRupees } from "../money";
import type {
  CourierBookingRequest, CourierBookingResult, CourierCity, CourierConnector, CourierSettings,
  CourierTrackingEvent, CourierTrackingResult,
} from "../types";

// M&P (Mulphilog) COD API Manual 2025022404 and the vendor Swagger (title "Cod", v1).
// Swagger UI: https://mnpcourier.com/mycodapi/swagger. Booking, void, reports and bulk tracking
// live on mnpcourier.com; single-consignment tracking is documented on tracking.mulphilog.com.pk.
const trackingBase = "https://tracking.mulphilog.com.pk/api/";
const provider = "M&P";

/** Documented hard cap: codAmount "Max Amount: 99999". */
export const mpMaxCodRupees = 99_999;
const bulkTrackingLimit = 200;
const pakistanOffsetMs = 5 * 3_600_000;

const isTrue = (value: unknown) => value === true || (typeof value === "string" && value.trim().toLowerCase() === "true");

/** Responses are arrays holding one envelope object. */
function envelope(payload: unknown) {
  return asRecord(Array.isArray(payload) ? payload[0] : payload, provider);
}

/** Tracking times are `MM/dd/yyyy HH:mm:ss` (month first) in Pakistan time (UTC+5, no DST). */
export function parseMpTime(value: unknown): Date | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const [month, day, year, hour, minute, second] = match.slice(1).map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day
    || utc.getUTCHours() !== hour) return undefined;
  return new Date(utc.getTime() - pakistanOffsetMs);
}

// TrackingStatus values are not enumerated by M&P. The rules below are conservative substring rules from
// the vocabulary in the manual. They are checked in order and the first match wins, so a return status is
// never read as "delivered". Anything unmatched stays unmapped (status undefined) and is only recorded with
// its rawStatus. When M&P supplies its status table, replace `mpStatusRules` with exact entries here.
type MpStatusRule = { name: string; matches: (text: string) => boolean; status: ShipmentStatus };

const isReturnText = (text: string) => text.includes("return") || text.startsWith("rs-");

export const mpStatusRules: readonly MpStatusRule[] = [
  { name: "void", matches: (t) => t.includes("void"), status: "VOIDED" },
  {
    name: "returned to shipper",
    matches: (t) => isReturnText(t) && /rs-|delivered to shipper|received by shipper|returned to shipper/.test(t) && !t.includes("in progress"),
    status: "RETURNED",
  },
  { name: "return in transit", matches: isReturnText, status: "RETURN_IN_TRANSIT" },
  {
    name: "delivery failed",
    matches: (t) => /undelivered|re-attempt|reattempt|refused|not responding/.test(t),
    status: "DELIVERY_FAILED",
  },
  { name: "out for delivery", matches: (t) => t.includes("out for delivery"), status: "OUT_FOR_DELIVERY" },
  { name: "delivered", matches: (t) => t.includes("delivered"), status: "DELIVERED" },
  { name: "booked", matches: (t) => t === "booked", status: "BOOKED" },
  { name: "in transit", matches: (t) => /dispatch|arrived|departed|received at|in transit|transit|hub/.test(t), status: "IN_TRANSIT" },
];

export function mapMpStatus(raw: string): ShipmentStatus | undefined {
  const text = raw.toLowerCase();
  return mpStatusRules.find((rule) => rule.matches(text))?.status;
}

function detailToResult(detail: Record<string, unknown>, cn: string): CourierTrackingResult {
  const rows = Array.isArray(detail.CNTrackingDetail) ? detail.CNTrackingDetail : [];
  const events: CourierTrackingEvent[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) continue;
    const record = row as Record<string, unknown>;
    const rawStatus = cleanReference(record.TrackingStatus) ?? cleanReference(record.Event);
    const occurredAt = parseMpTime(record.TransactionTime);
    if (!rawStatus || !occurredAt) continue;
    const tag = cleanReference(record.TrackingTagID) ?? "";
    events.push({
      status: mapMpStatus(rawStatus), rawStatus, occurredAt,
      location: cleanReference(record.Location) ?? undefined,
      reference: `${cn}:${tag}:${record.TransactionTime}`,
    });
  }
  // Stable sort by time; the later array position wins a tie.
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.occurredAt.getTime() - b.event.occurredAt.getTime() || a.index - b.index)
    .map((item) => item.event);
  const latest = ordered.at(-1);
  return { status: latest?.status, rawStatus: latest?.rawStatus ?? null, events: ordered };
}

function normalizeService(value: string | undefined) {
  const text = (value ?? "Overnight").trim().toLowerCase();
  if (text === "overnight" || text === "o") return "Overnight";
  if (text === "second day" || text === "s") return "Second Day";
  throw new CourierRequestError("M&P service must be Overnight or Second Day.");
}

function normalizePhone(value: string) {
  let digits = value.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("92")) digits = `0${digits.slice(2)}`;
  if (!/^03\d{9}$/.test(digits)) {
    throw new CourierRequestError("M&P needs the consignee mobile number in the form 03001234567.");
  }
  return digits;
}

function limited(value: string, max: number, label: string) {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) throw new CourierRequestError(`M&P needs the ${label}.`);
  if (text.length > max) throw new CourierRequestError(`The ${label} is longer than the ${max} characters M&P accepts.`);
  return text;
}

export class MpConnector implements CourierConnector {
  readonly provider = "MP" as const;
  private readonly http: CourierHttp;
  private readonly trackingHttp: CourierHttp;

  constructor(
    private readonly credentials: Record<string, string>,
    request: typeof fetch = fetch,
    private readonly settings: CourierSettings = {},
  ) {
    this.http = new CourierHttp(provider, courierApiBase(this.provider, settings.apiBaseUrl), request);
    this.trackingHttp = new CourierHttp(provider, trackingBase, request);
  }

  private field(key: string) {
    const value = this.credentials[key]?.trim();
    if (!value) throw new CourierRequestError("The M&P credentials are incomplete. Replace them on the courier page.");
    return value;
  }

  private integer(key: string) {
    const value = Number(this.field(key));
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new CourierRequestError("The M&P credentials are incomplete. Replace them on the courier page.");
    }
    return value;
  }

  /** Courier text is shown to the merchant only when it does not contain any credential. */
  private safeMessage(value: unknown, fallback: string) {
    const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 160) : "";
    if (!text) return fallback;
    const lower = text.toLowerCase();
    const secrets = ["username", "password", "accountNo"].map((key) => this.credentials[key]?.trim().toLowerCase());
    return secrets.some((secret) => secret && lower.includes(secret)) ? fallback : text;
  }

  private rejectIfAuth(message: unknown) {
    if (typeof message === "string" && /invalid (user|pass|cred)|authenticat|unauthori[sz]ed|incorrect (user|pass)/i.test(message)) {
      throw new CourierRequestError("M&P did not authorize this merchant account.");
    }
  }

  async checkConnection() {
    // Cheapest call with documented body fields: a one-day payment report window for the location.
    const now = Date.now();
    const iso = (time: number) => `${new Date(time).toISOString().slice(0, 19)}Z`;
    const payload = envelope(await this.http.json({
      path: "Reports/Payment_Report",
      json: {
        UserName: this.field("username"), Password: this.field("password"),
        dateFrom: iso(now - 86_400_000), dateTo: iso(now), locationID: this.field("locationId"),
      },
    }));
    if (!isTrue(payload.isSuccess)) {
      this.rejectIfAuth(payload.message);
      throw new CourierRequestError("M&P rejected the connection check. Check the username, password and location ID.");
    }
  }

  async cities(): Promise<CourierCity[]> {
    const query = new URLSearchParams({
      username: this.field("username"), password: this.field("password"), AccountNo: this.field("accountNo"),
    });
    const payload = envelope(await this.http.json({ path: `Branches/Get_Cities_All?${query}` }));
    this.rejectIfAuth(payload.message);
    const list = payload.City;
    if (!Array.isArray(list)) throw new CourierRequestError("M&P did not return a city list.");
    return list.flatMap((name) => typeof name === "string" && name.trim() ? [{ name: name.trim() }] : []);
  }

  async book(request: CourierBookingRequest): Promise<CourierBookingResult> {
    // Every check below runs before any network call, so these errors are definite (not ambiguous).
    const cod = minorToWholeRupees(request.codMinor, request.currency);
    if (cod > mpMaxCodRupees) {
      throw new CourierRequestError(
        `M&P accepts at most PKR ${mpMaxCodRupees.toLocaleString("en-US")} cash on delivery per parcel. Book this order with another courier or in the M&P portal.`,
      );
    }
    if (!Number.isInteger(request.pieces) || request.pieces < 1 || request.pieces > 99) {
      throw new CourierRequestError("M&P accepts 1 to 99 pieces per booking.");
    }
    const weight = request.weightGrams / 1000;
    if (!Number.isFinite(weight) || weight <= 0 || weight > 9999) {
      throw new CourierRequestError("M&P needs a parcel weight above zero and at most 9999 kg.");
    }
    const address = limited([request.consignee.address1, request.consignee.address2].filter(Boolean).join(", "), 255, "consignee address");
    const body = {
      username: this.field("username"), password: this.field("password"),
      consigneeName: limited(request.consignee.name, 50, "consignee name"),
      consigneeAddress: address,
      consigneeMobNo: normalizePhone(request.consignee.phone),
      consigneeEmail: "",
      destinationCityName: limited(request.destinationCity.name, 100, "destination city"),
      pieces: request.pieces,
      weight,
      codAmount: cod,
      custRefNo: limited(request.orderReference, 50, "order reference"),
      productDetails: request.productDescription.replace(/\s+/g, " ").trim().slice(0, 200) || "Goods",
      fragile: "NO",
      service: normalizeService(request.serviceType || this.settings.serviceType),
      remarks: request.specialInstructions.replace(/\s+/g, " ").trim().slice(0, 200),
      insuranceValue: "0",
      locationID: this.field("locationId"),
      AccountNo: this.field("accountNo"),
      InsertType: this.integer("insertType"),
      ReturnLocation: this.integer("returnLocation"),
      ...(this.credentials.subAccountId?.trim() ? { subAccountId: this.integer("subAccountId") } : {}),
    };
    const payload = envelope(await this.http.json({ path: "Booking/InsertBookingData", json: body }));
    if (!isTrue(payload.isSuccess)) {
      this.rejectIfAuth(payload.message);
      // Without an explicit false, M&P may have saved the consignment.
      const explicitFalse = payload.isSuccess === false
        || (typeof payload.isSuccess === "string" && payload.isSuccess.trim().toLowerCase() === "false");
      throw new CourierRequestError(
        `M&P rejected the booking: ${this.safeMessage(payload.message, "no reason given")}`,
        { ambiguous: !explicitFalse },
      );
    }
    const trackingNumber = cleanReference(payload.orderReferenceId);
    // M&P said "saved" but gave no consignment number: the parcel may exist, so never retry blindly.
    if (!trackingNumber) throw new CourierRequestError("M&P confirmed the booking without a consignment number.", { ambiguous: true });
    return { trackingNumber, courierReference: body.custRefNo, labelAvailable: false };
  }

  async cancel(trackingNumber: string) {
    const payload = envelope(await this.http.json({
      path: "Booking/VoidConsignment",
      json: {
        Username: this.field("username"), password: this.field("password"), locationID: this.field("locationId"),
        consignmentNumberList: [trackingNumber],
      },
    }));
    const list = Array.isArray(payload.orderReferenceIdList) ? payload.orderReferenceIdList : [];
    const row = list.find((item) => typeof item === "object" && item !== null
      && cleanReference((item as Record<string, unknown>).consignmentNumber) === trackingNumber) as Record<string, unknown> | undefined;
    if (!row) {
      this.rejectIfAuth(payload.message);
      if (isTrue(payload.isSuccess) || list.length > 0) {
        throw new CourierRequestError("M&P returned an unexpected cancellation reply.", { ambiguous: true });
      }
      throw new CourierRequestError(`M&P rejected the cancellation: ${this.safeMessage(payload.message, "no reason given")}`);
    }
    if (!isTrue(row.success)) {
      throw new CourierRequestError(`M&P rejected the cancellation: ${this.safeMessage(row.message, "no reason given")}`);
    }
  }

  private parseTracking(payload: unknown) {
    const results = new Map<string, CourierTrackingResult>();
    let message: unknown;
    for (const item of Array.isArray(payload) ? payload : [payload]) {
      const record = asRecord(item, provider);
      message ??= record.message;
      if (!Array.isArray(record.tracking_Details)) continue;
      for (const detail of record.tracking_Details) {
        const row = asRecord(detail, provider);
        const cn = cleanReference(row.ConsignmentNumber);
        if (cn) results.set(cn, detailToResult(row, cn));
      }
    }
    this.rejectIfAuth(message);
    return results;
  }

  async track(trackingNumber: string): Promise<CourierTrackingResult> {
    // Documented single-CN tracking takes no credentials, only the consignment number and id=4.
    const query = new URLSearchParams({ consignment: trackingNumber, id: "4" });
    const results = this.parseTracking(await this.trackingHttp.json({ path: `CNTracking?${query}` }));
    const result = results.get(trackingNumber);
    if (result) return result;
    if (results.size > 0) throw new CourierRequestError("M&P returned a different consignment number.");
    throw new CourierRequestError("M&P could not find this record for the merchant account.");
  }

  async trackMany(trackingNumbers: string[]): Promise<Map<string, CourierTrackingResult>> {
    const wanted = new Set(trackingNumbers);
    const found = new Map<string, CourierTrackingResult>();
    for (let index = 0; index < trackingNumbers.length; index += bulkTrackingLimit) {
      const payload = await this.http.json({
        path: "Tracking/Bulk_Consignment_Tracking_New",
        json: {
          Username: this.field("username"), Password: this.field("password"), AccountNo: this.field("accountNo"),
          Consignments: trackingNumbers.slice(index, index + bulkTrackingLimit),
        },
      });
      for (const [cn, result] of this.parseTracking(payload)) if (wanted.has(cn)) found.set(cn, result);
    }
    return found;
  }
}
