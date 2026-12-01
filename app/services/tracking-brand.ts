// Pure validation and presentation helpers for the branded customer tracking page.
export const DEFAULT_PRIMARY_COLOR = "#315d47";
export const MESSAGE_MAX = 280;

export type BrandSettings = {
  displayName: string;
  logoUrl: string | null;
  primaryColor: string;
  supportWhatsapp: string | null;
  supportEmail: string | null;
  message: string;
  showCourierName: boolean;
  showTimeline: boolean;
  upsellUrl: string | null;
};

export type BrandInput = Partial<Record<keyof BrandSettings, unknown>>;

const hexColor = /^#[0-9a-fA-F]{6}$/;
const email = /^[^\s@<>"'`\\]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\.[A-Za-z]{2,}$/;
// eslint-disable-next-line no-control-regex
const controlChars = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && hexColor.test(value);
}

/** Returns the normalised https URL, or null when it is not a safe public https URL. */
export function safeHttpsUrl(value: unknown, maxLength = 500): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || raw.length > maxLength || [...raw].some((ch) => ch <= " ")) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (!url.hostname.includes(".") || /^\d+(\.\d+){3}$/.test(url.hostname) || url.hostname.includes(":")) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function normalizeWhatsapp(value: string): string | null {
  const digits = value.replace(/[\s\-()]/g, "").replace(/^\+/, "");
  return /^\d{8,15}$/.test(digits) ? digits : null;
}

export type BrandValidation =
  | { ok: true; brand: BrandSettings }
  | { ok: false; errors: Partial<Record<keyof BrandSettings, string>> };

export function validateBrand(input: BrandInput): BrandValidation {
  const errors: Partial<Record<keyof BrandSettings, string>> = {};
  const str = (key: keyof BrandSettings) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

  const displayName = str("displayName");
  if (!displayName || displayName.length > 80 || controlChars.test(displayName)) errors.displayName = "Enter a store name of 80 characters or fewer.";

  let logoUrl: string | null = null;
  if (str("logoUrl")) {
    logoUrl = safeHttpsUrl(str("logoUrl"));
    if (!logoUrl) errors.logoUrl = "Use a public https:// image address.";
  }

  const primaryColor = str("primaryColor") || DEFAULT_PRIMARY_COLOR;
  if (!isHexColor(primaryColor)) errors.primaryColor = "Use a colour like #315d47.";

  let supportWhatsapp: string | null = null;
  if (str("supportWhatsapp")) {
    supportWhatsapp = normalizeWhatsapp(str("supportWhatsapp"));
    if (!supportWhatsapp) errors.supportWhatsapp = "Use 8 to 15 digits with the country code, for example 923001234567.";
  }

  let supportEmail: string | null = null;
  if (str("supportEmail")) {
    supportEmail = str("supportEmail");
    if (supportEmail.length > 120 || !email.test(supportEmail)) {
      errors.supportEmail = "Enter a valid email address.";
      supportEmail = null;
    }
  }

  const message = typeof input.message === "string" ? input.message.replace(/\r\n/g, "\n").trim() : "";
  if (message.length > MESSAGE_MAX || controlChars.test(message)) errors.message = `Keep the message to ${MESSAGE_MAX} characters.`;

  let upsellUrl: string | null = null;
  if (str("upsellUrl")) {
    upsellUrl = safeHttpsUrl(str("upsellUrl"));
    if (!upsellUrl) errors.upsellUrl = "Use a public https:// address.";
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    brand: {
      displayName, logoUrl, primaryColor: primaryColor.toLowerCase(), supportWhatsapp, supportEmail, message,
      showCourierName: input.showCourierName === true, showTimeline: input.showTimeline === true, upsellUrl,
    },
  };
}

/** Re-validates stored values before they reach inline styles or links; falls back to safe defaults. */
export function renderableBrand(stored: Partial<BrandSettings> | null, storeName: string): BrandSettings {
  const checked = stored ? validateBrand({
    displayName: stored.displayName, logoUrl: stored.logoUrl ?? "", primaryColor: stored.primaryColor,
    supportWhatsapp: stored.supportWhatsapp ?? "", supportEmail: stored.supportEmail ?? "", message: stored.message ?? "",
    showCourierName: stored.showCourierName ?? true, showTimeline: stored.showTimeline ?? true, upsellUrl: stored.upsellUrl ?? "",
  }) : null;
  if (checked?.ok) return checked.brand;
  return {
    displayName: storeName, logoUrl: null, primaryColor: DEFAULT_PRIMARY_COLOR, supportWhatsapp: null, supportEmail: null,
    message: "", showCourierName: true, showTimeline: true, upsellUrl: null,
  };
}

/** Black or white, whichever reads better on the brand colour. */
export function readableTextColor(hex: string): "#ffffff" | "#1a1a1a" {
  if (!isHexColor(hex)) return "#ffffff";
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.4 ? "#1a1a1a" : "#ffffff";
}

export type Stepper = {
  steps: string[];
  /** Index of the current step; steps before it are done. */
  current: number;
  returning: boolean;
  /** Set when the parcel needs attention at the current step. */
  note: string | null;
};

const forward = ["Booked", "In transit", "Out for delivery", "Delivered"];
const backward = ["Booked", "In transit", "Returning to store", "Returned"];

export function trackingStepper(status: string): Stepper {
  switch (status) {
    case "BOOKED": return { steps: forward, current: 0, returning: false, note: null };
    case "DISPATCHED":
    case "IN_TRANSIT": return { steps: forward, current: 1, returning: false, note: null };
    case "OUT_FOR_DELIVERY": return { steps: forward, current: 2, returning: false, note: null };
    case "DELIVERY_FAILED": return { steps: forward, current: 2, returning: false, note: "The delivery attempt was unsuccessful." };
    case "REATTEMPT_REQUESTED": return { steps: forward, current: 2, returning: false, note: "Another delivery attempt has been requested." };
    case "DELIVERED": return { steps: forward, current: 3, returning: false, note: null };
    case "RETURN_IN_TRANSIT": return { steps: backward, current: 2, returning: true, note: null };
    case "RETURNED": return { steps: backward, current: 3, returning: true, note: null };
    default: return { steps: forward, current: 0, returning: false, note: null };
  }
}

/** Fills a provider tracking template containing {tracking}; only https results are accepted. */
export function courierTrackingLink(template: string | null | undefined, trackingNumber: string): string | null {
  if (!template) return null;
  const filled = template.includes("{tracking}") ? template.replaceAll("{tracking}", encodeURIComponent(trackingNumber)) : template;
  return safeHttpsUrl(filled, 1000);
}
