import type { CourierCapability } from "./types";

export type CredentialField = {
  key: string;
  label: string;
  secret: boolean;
  maxLength?: number;
  /** Regular expression source the whole value must match. */
  pattern?: string;
  help?: string;
  optional?: boolean;
};

export const settingKeys = ["originCity", "serviceType", "defaultWeightGrams", "shipperProfileId"] as const;
export type SettingKey = (typeof settingKeys)[number];

export type ApiEvidence = "official" | "secondary" | "none";

type ProviderEntry = {
  name: string;
  merchantPortal: string;
  /** Contains `{tracking}`. Empty when no public URL pattern is confirmed. */
  trackingUrl: string;
  /** Generic public tracking page, used when no per-parcel template is known. */
  trackingPortal: string;
  credentialFields: readonly CredentialField[];
  settingsFields: readonly SettingKey[];
  capabilities: readonly CourierCapability[];
  apiEvidence: ApiEvidence;
  sourceUrl: string;
  /** Official API documentation page or file on the courier's own domain. Empty when none is public. */
  docsUrl?: string;
  /** Official contact or support page on the courier's own domain. Empty when none is confirmed. */
  supportUrl?: string;
  /** True when the connector can look a booking up by our order reference (Leopards getShipmentDetailsByOrderID). */
  duplicateLookup?: boolean;
  /** Shortest gap between tracking polls for one shipment. Undocumented rate limits default to 30 minutes. */
  minTrackingIntervalMinutes: number;
};

/** Courier research documents no rate limit for any courier, so every courier keeps at least this gap. */
export const undocumentedRateLimitFloorMinutes = 30;
export const trackingIntervalOptions = [15, 30, 60, 120] as const;
export const defaultTrackingIntervalMinutes = 60;

const apiKey = (label: string, help?: string): CredentialField => ({ key: "apiKey", label, secret: true, help });
const login = (): CredentialField[] => [
  { key: "username", label: "Login (email or username)", secret: false },
  { key: "password", label: "Password", secret: true },
];
const allSettings: readonly SettingKey[] = ["originCity", "serviceType", "defaultWeightGrams", "shipperProfileId"];
const none: readonly CourierCapability[] = [];

function entry(
  name: string, merchantPortal: string, credentialFields: readonly CredentialField[],
  extra: Partial<ProviderEntry> = {},
): ProviderEntry {
  return {
    name, merchantPortal, trackingUrl: "", trackingPortal: "", credentialFields,
    settingsFields: allSettings, capabilities: none, apiEvidence: "none", sourceUrl: "",
    minTrackingIntervalMinutes: undocumentedRateLimitFloorMinutes, ...extra,
  };
}

const regional = "https://apps.shopify.com/";
const traxHelp = "This Trax connector is unverified until a test booking succeeds on your account.";

// Credential field lists below are best-known placeholders. Adapter authors finalize them
// together with the adapter. Capabilities stay empty until an adapter ships with fixture tests.
export const courierProviders = {
  POSTEX: entry("PostEx", "https://merchant.postex.pk/login", [
    { key: "token", label: "PostEx merchant API token", secret: true, pattern: "[!-~]{1,1024}" },
    {
      key: "pickupAddressCode", label: "Pickup address code", secret: false, optional: true, pattern: "[A-Za-z0-9_-]{1,40}",
      help: "The code of a pickup address registered in the PostEx portal. Leave blank to use the account default.",
    },
    {
      key: "storeAddressCode", label: "Store (return) address code", secret: false, optional: true, pattern: "[A-Za-z0-9_-]{1,40}",
      help: "The code of a registered return address, if PostEx asks for one.",
    },
  ], {
    trackingPortal: "https://merchant.postex.pk/track-order",
    capabilities: ["book", "cancel", "track", "label", "payments", "cities"],
    apiEvidence: "official",
    sourceUrl: "https://merchant-api-guide.s3.ap-south-1.amazonaws.com/PostEx-COD_API_Integration_Guide_V4.1.9.pdf",
    docsUrl: "https://merchant-api-guide.s3.ap-south-1.amazonaws.com/PostEx-COD_API_Integration_Guide_V4.1.9.pdf",
    supportUrl: "https://postex.pk/contact-us",
  }),
  TCS: entry("TCS", "https://envio.tcscourier.com/", [
    { key: "bearerToken", label: "Bearer token (or use client ID and secret)", secret: true, optional: true, pattern: "[!-~]{1,4096}", maxLength: 4096 },
    { key: "clientId", label: "Client ID", secret: false, optional: true, pattern: "[!-~]{1,256}" },
    { key: "clientSecret", label: "Client secret", secret: true, optional: true, pattern: "[!-~]{1,256}" },
    { key: "username", label: "eCom username", secret: false, pattern: "[ -~]{1,200}", help: "Use the e-commerce credentials issued for the TCS Envio COD API." },
    { key: "password", label: "eCom password", secret: true, pattern: "[ -~]{1,200}" },
    { key: "customerNo", label: "Customer number", secret: false, pattern: "[A-Za-z0-9-]{1,40}", help: "Used to check remittance status for your consignments." },
  ], {
    trackingPortal: "https://www.tcsexpress.com/track",
    capabilities: ["label", "payments"],
    apiEvidence: "secondary",
    // TCS's own COD API User Guide (checked 2026-12-02). Its hosts and the auth, token, label and payment routes match this connector.
    // The evidence level stays "secondary" until the founder's account passes a UAT check.
    sourceUrl: "https://envio.tcscourier.com/COD-API-UserManual.pdf",
    docsUrl: "https://envio.tcscourier.com/COD-API-UserManual.pdf",
    supportUrl: "https://www.tcsexpress.com/contact",
  }),
  LEOPARDS: entry("Leopards", "https://ecom.leopardscourier.com/", [
    { key: "apiKey", label: "API key", secret: true, pattern: "[!-~]{1,256}" },
    { key: "apiPassword", label: "API password", secret: true, pattern: "[!-~]{1,256}" },
  ], {
    trackingPortal: "https://pk.leopardscourier.com/shipment_tracking_view",
    capabilities: ["book", "cancel", "track", "cities", "payments"],
    duplicateLookup: true,
    apiEvidence: "official",
    supportUrl: "https://pk.leopardscourier.com/contact/locate-us",
    // No Leopards-hosted copy of the V2 guide is public (checked 2026-12-02). This GitHub copy of the vendor PDF is the only readable one.
    sourceUrl: "https://github.com/arhumayunarain/shopify-courier-tracking/blob/main/Doc/eCom-Merchant-APIs-V2.pdf",
  }),
  TRAX: entry("Trax", "https://sonic.pk/cod/login", [
    { key: "apiKey", label: "API key", secret: true, pattern: "[!-~]{1,1024}", help: traxHelp },
    { key: "productTypeId", label: "Product type ID", secret: false, optional: true, pattern: "\\d{1,6}", help: `${traxHelp} Take the ID from the product type appendix of your Sonic API document.` },
    { key: "defaultEmail", label: "Email for consignees", secret: false, optional: true, pattern: "[^\\s@]{1,64}@[^\\s@]{1,190}", help: `${traxHelp} Trax appears to require a consignee email, and Shopify orders may have none.` },
  ], {
    capabilities: ["book", "cancel", "track", "label", "cities"],
    apiEvidence: "secondary",
    // No official Sonic API document is public (checked 2026-12-02). The vendor PDF is only on Scribd and in third-party code.
    sourceUrl: "https://github.com/scientist444/battery-hub",
  }),
  MP: entry("M&P", "https://mnpcourier.com/cplight", [
    { key: "username", label: "Username", secret: false, pattern: "[ -~]{1,200}" },
    { key: "password", label: "Password", secret: true, pattern: "[ -~]{1,200}" },
    { key: "accountNo", label: "Account number", secret: false, pattern: "[A-Za-z0-9-]{1,40}" },
    { key: "locationId", label: "Location ID", secret: false, pattern: "\\d{1,9}" },
    { key: "insertType", label: "Insert type", secret: false, pattern: "\\d{1,9}", help: "A number M&P assigns to your account, for example 19." },
    { key: "returnLocation", label: "Return location ID", secret: false, pattern: "\\d{1,9}" },
    { key: "subAccountId", label: "Sub-account ID", secret: false, optional: true, pattern: "\\d{1,9}" },
  ], {
    capabilities: ["book", "cancel", "track", "cities"],
    apiEvidence: "official",
    sourceUrl: "https://mnpcourier.com/mycodapi/swagger",
    docsUrl: "https://mnpcourier.com/mycodapi/swagger",
    supportUrl: "https://www.mulphilog.com/contact-us",
  }),
  // Public tracking endpoint needs no credentials. The login ID is kept optional for the account record only.
  CALL_COURIER: entry("Call Courier", "https://cod.callcourier.com.pk/Login", [
    { key: "loginId", label: "Login ID (optional, not needed for tracking)", secret: false, optional: true },
  ], {
    capabilities: ["track"],
    apiEvidence: "secondary",
    // No official Call Courier API document is public (checked 2026-12-02). The brand now redirects to PostEx.
    sourceUrl: "https://github.com/HuzaifaIrfan-Web/callcourier_com_pk-api-plugin",
  }),
  SWYFT: entry("Swyft", "", [apiKey("API key")]),
  BLUEEX: entry("BlueEx", "https://app.blue-ex.com/", login(), { supportUrl: "https://www.blue-ex.com/contact" }),
  DAEWOO: entry("Daewoo FastEx", "", login(), { sourceUrl: "https://fastex.pk/", supportUrl: "https://fastex.pk/contactUs" }),
  PAKISTAN_POST: entry("Pakistan Post", "https://ep.gov.pk/", [], { supportUrl: "https://www.pakpost.gov.pk/contact_us.php" }),
  COURIERX: entry("CourierX", "", [apiKey("API key")]),
  BLINKEX: entry("BlinkEx", "", [apiKey("API key")]),
  ACTIVE: entry("Active Courier", "", [apiKey("API key")]),
  BOURAQ: entry("Bouraq Express", "", [apiKey("API key")]),
  DARAZ_DEX: entry("Daraz Express (DEX)", "", [], {
    apiEvidence: "none", sourceUrl: `${regional}darazlogistics`,
  }),
  DODELIVER: entry("Do Deliver", "https://portal.dodeliver.com.pk/login", [apiKey("API key")], {
    apiEvidence: "secondary", sourceUrl: "https://wordpress.org/plugins/do-deliver-orders/",
  }),
  AHL: entry("AHL (AHLogistic)", "", [apiKey("API key")]),
  CITYLINE: entry("City Line (City Courier)", "", [apiKey("API key")]),
  RUN: entry("Run Courier", "", login(), { sourceUrl: `${regional}run-connect` }),
  DIGIDOKAAN: entry("DigiDokaan", "", [apiKey("API key")]),
  ASAN: entry("Asan Courier", "", [apiKey("API key")]),
  DASTAQ: entry("Dastaq Logistics", "", [apiKey("API key")]),
  // CSV-only entries: no public API contract was found, so they stay on portal CSV, tracking import and manual status.
  // The portal address is set only where an official or first-party source names the domain.
  TRANZO: entry("Tranzo", "https://portal.tranzo.pk/", [], { sourceUrl: "https://tranzo.pk/services" }),
  INSTA_WORLD: entry("Insta World", "", []),
  // withrider.com showed only a "Coming Soon" page on 2026-12-02, so no portal address is set. The Shopify listing links that domain.
  RIDER_TPL: entry("Rider (TPL)", "", [], { sourceUrl: "https://apps.shopify.com/rider-logistics" }),
  OSHI: entry("Oshi Courier", "https://app.oshicourier.pk/login", [], { sourceUrl: "https://oshicourier.pk/" }),
  SMARTLANE: entry("Smartlane", "", [], { sourceUrl: `${regional}smartlane` }),
  ROCKET: entry("Rocket Courier", "", [], { sourceUrl: `${regional}rocket-courier` }),
  BARQ_RAFTAR: entry("Barq Raftar", "https://barqraftar.pk/", []),
  ARTEX: entry("Artex", "", []),
  TING: entry("Ting", "", []),
  NCS: entry("NCS", "", []),
  RADIPO: entry("Radipo", "", []),
  TQS: entry("TQS", "", []),
  SHOOTER: entry("Shooter", "", []),
  DESHI: entry("Deshi", "", []),
  SHIP_NOC: entry("Ship NOC", "", []),
  FALCOMAIL: entry("Falcomail", "", []),
  BARQ_XPRESS: entry("Barq Xpress", "", []),
  COURIERX_NEXT: entry("Courierx Next", "", []),
  // Own riders are handled by the riders module. No credentials, no connector.
  SELF: entry("Own riders", "", [], { settingsFields: [] }),
  OTHER: entry("Other courier", "", [], { settingsFields: [] }),
} as const satisfies Record<string, ProviderEntry>;

export type CourierProvider = keyof typeof courierProviders;

/**
 * Signup pages linked from each courier's own website (checked 2026-12-02). TCS, M&P and Tranzo are not confirmed to load a
 * readable form: tcsexpress.com/ecom and portal.tranzo.pk render in JavaScript, and the M&P page is its COD corporate page.
 * BlueEx, Swyft, Daewoo FastEx, Rider, Call Courier and Pakistan Post have no confirmed signup page in this list.
 */
export const courierSignupLinks = [
  { provider: "POSTEX", url: "https://postex.pk/signup" },
  { provider: "TCS", url: "https://www.tcsexpress.com/ecom" },
  { provider: "LEOPARDS", url: "https://pk.leopardscourier.com/corporate_account" },
  { provider: "MP", url: "https://www.mulphilog.com/cash-on-delivery/corporate" },
  { provider: "TRAX", url: "https://sonic.pk/cod/register" },
  { provider: "TRANZO", url: "https://portal.tranzo.pk/signup" },
  { provider: "OSHI", url: "https://app.oshicourier.pk/register" },
] as const satisfies ReadonlyArray<{ provider: CourierProvider; url: string }>;

export function isCourierProvider(value: string): value is CourierProvider {
  return Object.hasOwn(courierProviders, value);
}

export function courierProvider(value: string): ProviderEntry {
  return isCourierProvider(value) ? courierProviders[value] : courierProviders.OTHER;
}

export function providerCapabilities(value: string): readonly CourierCapability[] {
  return courierProvider(value).capabilities;
}

export function hasCapability(provider: string, capability: CourierCapability) {
  return providerCapabilities(provider).includes(capability);
}

export function trackingLink(provider: string, trackingNumber: string) {
  const { trackingUrl } = courierProvider(provider);
  return trackingUrl ? trackingUrl.replace("{tracking}", encodeURIComponent(trackingNumber)) : "";
}

/** Poll gap actually used for a courier: the shop's choice, never below that courier's minimum. */
export function effectiveTrackingIntervalMinutes(provider: string, shopMinutes: number) {
  return Math.max(shopMinutes, courierProvider(provider).minTrackingIntervalMinutes);
}

export function isTrackingInterval(value: number): value is (typeof trackingIntervalOptions)[number] {
  return (trackingIntervalOptions as readonly number[]).includes(value);
}

/**
 * API bases used by the supported adapters. Additional environments need a provider-specific
 * contract. See docs/research/courier-live-readiness.md for the source and caveats for each.
 */
export const apiBaseOverrides = {
  POSTEX: { production: "https://api.postex.pk/services/integration/api/order/", hosts: ["api.postex.pk"], path: "/services/integration/api/order/" },
  LEOPARDS: { production: "https://merchantapi.leopardscourier.com/api/", hosts: ["merchantapi.leopardscourier.com"], path: "/api/" },
  MP: { production: "https://mnpcourier.com/mycodapi/api/", hosts: ["mnpcourier.com"], path: "/mycodapi/api/" },
  CALL_COURIER: { production: "https://cod.callcourier.com.pk/api/CallCourier/", hosts: ["cod.callcourier.com.pk"], path: "/api/CallCourier/" },
  TCS: { production: "https://ociconnect.tcscourier.com/", hosts: ["ociconnect.tcscourier.com", "devconnect.tcscourier.com"], path: "/" },
  TRAX: { production: "https://sonic.pk/api/", hosts: ["sonic.pk", "app.sonic.pk"], path: "/api/" },
} as const satisfies Partial<Record<CourierProvider, { production: string; hosts: readonly string[]; path: string }>>;

export type ApiBaseResult = { ok: true; url: string } | { ok: false; error: string };

/** Blank means production. Otherwise only https on an allow-listed host of that courier, with the documented path. */
export function normalizeApiBaseUrl(provider: string, input: string | undefined): ApiBaseResult {
  if (!Object.hasOwn(apiBaseOverrides, provider)) return { ok: false, error: "This courier has no API address setting." };
  const rule = apiBaseOverrides[provider as keyof typeof apiBaseOverrides];
  const refuse = { ok: false, error: `Enter an https address on ${rule.hosts.join(" or ")}, for example ${rule.production}` } as const;
  if (input !== undefined && typeof input !== "string") return refuse;
  const text = (input ?? "").trim();
  if (!text) return { ok: true, url: rule.production };
  if (!/^https:\/\//i.test(text) || /[\s\\?#]/.test(text)) return refuse;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refuse;
  }
  const path = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`;
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash
    || !(rule.hosts as readonly string[]).includes(url.hostname) || path !== rule.path) return refuse;
  return { ok: true, url: `https://${url.hostname}${rule.path}` };
}
