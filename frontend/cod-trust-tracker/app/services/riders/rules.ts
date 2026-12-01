
export class RiderInputError extends Error {}

// ---- access tokens ---------------------------------------------------------

export const defaultTokenHours = 24;
export const maxTokenHours = 48;


export function tokenExpiry(now: Date, hours: number = defaultTokenHours) {
  if (!Number.isInteger(hours) || hours < 1 || hours > maxTokenHours) {
    throw new RiderInputError("Choose a link lifetime from 1 to 48 hours.");
  }
  return new Date(now.getTime() + hours * 3_600_000);
}

export const tokenIsLive = (row: { expiresAt: Date; revokedAt: Date | null }, now: Date) =>
  row.revokedAt === null && row.expiresAt.getTime() > now.getTime();

// ---- identity and tracking references -------------------------------------

/** Only the last two digits of a phone number are kept. */
export function phoneHint(phone: string) {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 2 ? digits.slice(-2) : "";
}

export const selfTrackingReference = (sequence: number) => `SELF-${sequence}`;

export function riderName(value: string) {
  const name = value.replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 80) throw new RiderInputError("Enter a rider name of 2 to 80 characters.");
  return name;
}

// ---- money -----------------------------------------------------------------

const maxCollectedMinor = 10_000_000_000n; // Rs 100,000,000

/** Parses rupees ("1250", "1,250.5", "Rs 1250.99") exactly to minor units. Zero is allowed. */
export function parseCollectedRupees(value: string): bigint {
  const text = value.trim().replace(/^(?:rs\.?|pkr)\s*/i, "");
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(text)) {
    throw new RiderInputError("Enter the cash collected in rupees, for example 1250 or 1250.50.");
  }
  const [whole, fraction = ""] = text.replace(/,/g, "").split(".");
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (minor > maxCollectedMinor) throw new RiderInputError("That amount is too large.");
  return minor;
}

export function formatMinor(minor: bigint) {
  const abs = minor < 0n ? -minor : minor;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cents = abs % 100n;
  return `${minor < 0n ? "-" : ""}${whole}${cents === 0n ? "" : `.${cents.toString().padStart(2, "0")}`}`;
}

/** Collected cash must equal the expected COD unless the rider gives a reason. */
export function checkCollection(expectedMinor: bigint, collectedMinor: bigint, reason: string) {
  const cleaned = reason.replace(/\s+/g, " ").trim();
  if (collectedMinor === expectedMinor) return { shortfallReason: null as string | null };
  if (!cleaned) {
    throw new RiderInputError(`Expected Rs ${formatMinor(expectedMinor)}. Enter a reason if you collected a different amount.`);
  }
  if (cleaned.length > 200) throw new RiderInputError("Keep the reason under 200 characters.");
  return { shortfallReason: cleaned };
}

/** Cash a rider still holds: collected COD on delivered parcels minus handovers received. */
export function outstandingCash(collectedMinor: readonly bigint[], handoverMinor: readonly bigint[]) {
  const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);
  return sum(collectedMinor) - sum(handoverMinor);
}

// ---- rider actions ---------------------------------------------------------

export type RiderAction = "OUT_FOR_DELIVERY" | "DELIVERED" | "FAILED";
export const riderActions: readonly RiderAction[] = ["OUT_FOR_DELIVERY", "DELIVERED", "FAILED"];
export const isRiderAction = (value: string): value is RiderAction => (riderActions as readonly string[]).includes(value);

export const failureReasons = {
  NOT_REACHABLE: "Customer not reachable",
  REFUSED: "Customer refused",
  WRONG_ADDRESS: "Wrong address",
  RESCHEDULED: "Rescheduled by customer",
  OTHER: "Other",
} as const;
export type FailureReason = keyof typeof failureReasons;
export const isFailureReason = (value: string): value is FailureReason => Object.hasOwn(failureReasons, value);

/** Statuses that a rider can still work on. */
export const activeStatuses = ["BOOKED", "DISPATCHED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERY_FAILED", "REATTEMPT_REQUESTED"];
export const isActiveParcel = (status: string) => activeStatuses.includes(status);

export function allowedRiderActions(status: string): RiderAction[] {
  if (status === "OUT_FOR_DELIVERY") return ["DELIVERED", "FAILED"];
  if (["BOOKED", "DISPATCHED", "IN_TRANSIT", "DELIVERY_FAILED", "REATTEMPT_REQUESTED"].includes(status)) return ["OUT_FOR_DELIVERY"];
  return [];
}

export const actionStatus = {
  OUT_FOR_DELIVERY: "OUT_FOR_DELIVERY", DELIVERED: "DELIVERED", FAILED: "DELIVERY_FAILED",
} as const;

/** Staff can move a parcel to another rider only until it is out for delivery. */
export const canReassign = (status: string) => isActiveParcel(status) && status !== "OUT_FOR_DELIVERY";

export function failureNote(riderLabel: string, reason: FailureReason, note: string) {
  const extra = note.replace(/\s+/g, " ").trim().slice(0, 200);
  return `Rider ${riderLabel}: ${failureReasons[reason]}${extra ? ` - ${extra}` : ""}`;
}

export const nonceShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function requireNonce(value: string) {
  if (!nonceShape.test(value)) throw new RiderInputError("This page expired. Reload it and try again.");
  return value.toLowerCase();
}

// ---- links -------------------------------------------------------------------

export const telLink = (phone: string) => {
  const digits = phone.replace(/[^\d+]/g, "");
  return digits ? `tel:${digits}` : null;
};
export const mapsLink = (parts: (string | null | undefined)[]) => {
  const query = parts.map((part) => part?.trim()).filter(Boolean).join(", ");
  return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : null;
};
export const whatsappShareLink = (message: string) => `https://wa.me/?text=${encodeURIComponent(message)}`;

/** Start of the Karachi (UTC+5, no DST) calendar day containing `now`, as a UTC instant. */
export function karachiDayStart(now: Date) {
  const offset = 5 * 3_600_000;
  return new Date(Math.floor((now.getTime() + offset) / 86_400_000) * 86_400_000 - offset);
}
