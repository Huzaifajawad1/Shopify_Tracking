import { randomUUID } from "node:crypto";
import db from "../../db.server";
import { sealCredentials } from "../couriers/credentials.server";
import { CourierRequestError } from "../couriers/http.server";
import { courierProvider, hasCapability, isCourierProvider, normalizeApiBaseUrl } from "../couriers/providers";
import { accountSettings, connectorFor } from "../couriers/registry.server";
import type { CourierCapability, CourierConnector, CourierSettings } from "../couriers/types";
import { LogisticsInputError } from "./inputs";

export const publicAccountFields = {
  id: true, provider: true, label: true, status: true, connectionStatus: true,
  lastCheckedAt: true, lastError: true, settings: true, directBookingEnabled: true,
} as const;

type AccountForConnector = {
  id: string; shop: string; provider: string; status: string;
  tokenCiphertext: string | null; settings?: unknown;
};

/** The connector for an account that declares the capability, or a clear fallback message. */
export function connectorForAccount(
  account: AccountForConnector, capability: CourierCapability, request: typeof fetch = fetch,
): CourierConnector {
  if (!hasCapability(account.provider, capability)) {
    throw new LogisticsInputError(
      `${courierProvider(account.provider).name} does not support this action through the app. Use the courier portal.`,
    );
  }
  return connectorFor(account, request);
}

/** Backward compatible name for the PostEx-only call sites. */
export function postExFor(account: AccountForConnector) {
  if (account.provider !== "POSTEX") throw new LogisticsInputError("Use the courier portal or configure an active PostEx account.");
  return connectorFor(account);
}

function connectionSettings(provider: string, apiBaseUrl: string): CourierSettings {
  if (!apiBaseUrl) return {};
  const base = normalizeApiBaseUrl(provider, apiBaseUrl);
  if (!base.ok) throw new LogisticsInputError(base.error);
  return { apiBaseUrl: base.url };
}

export async function addCourierAccount(
  shop: string, provider: string, label: string, mode: string, credentials: Record<string, string>, apiBaseUrl = "",
) {
  if (!isCourierProvider(provider)) throw new LogisticsInputError("Choose a supported courier.");
  if (!label || label.length > 80) throw new LogisticsInputError("Enter an account label of at most 80 characters.");
  if (mode !== "api" && mode !== "manual") throw new LogisticsInputError("Choose how to use this account.");
  if (mode === "api" && !courierProvider(provider).capabilities.length) {
    throw new LogisticsInputError("This courier uses its portal and CSV imports in the app.");
  }
  if (mode === "manual" && (apiBaseUrl || Object.values(credentials).some((value) => value.trim()))) {
    throw new LogisticsInputError("Choose API connection to save an API address or credentials.");
  }
  const id = randomUUID();
  const settings = connectionSettings(provider, apiBaseUrl);
  const tokenCiphertext = mode === "api" ? sealCredentials({ shop, id, provider }, credentials) : null;
  const created = await db.courierAccount.createMany({
    data: { id, shop, provider, label, tokenCiphertext, settings, connectionStatus: tokenCiphertext ? "CONFIGURED" : "MANUAL" },
    skipDuplicates: true,
  });
  if (!created.count) throw new LogisticsInputError("An account with this label already exists for this courier.");
  if (mode === "manual") return "Manual courier account added.";
  return provider === "CALL_COURIER" ? "Tracking added. Check whether Call Courier is reachable." : "Account added. Check the connection to verify it.";
}

export type AccountUpdate = "pause" | "resume" | "replace_credentials" | "check";

export async function updateCourierAccount(
  shop: string, id: string, update: AccountUpdate, credentials: Record<string, string> = {}, apiBaseUrl?: string,
) {
  const account = await db.courierAccount.findFirst({ where: { id, shop } });
  if (!account) throw new LogisticsInputError("Choose an account from this store.");

  if (update === "pause" || update === "resume") {
    await db.courierAccount.updateMany({
      where: { id, shop },
      data: { status: update === "pause" ? "PAUSED" : "ACTIVE", ...(update === "pause" ? { directBookingEnabled: false } : {}) },
    });
    return update === "pause" ? "Courier account paused. Direct booking was switched off." : "Courier account resumed.";
  }

  if (update === "replace_credentials") {
    if (!isCourierProvider(account.provider) || !courierProvider(account.provider).capabilities.length) {
      throw new LogisticsInputError("This courier uses its portal and CSV imports in the app.");
    }
    // A separate account keeps sandbox and production shipment references apart.
    if (apiBaseUrl !== undefined && account.tokenCiphertext) {
      throw new LogisticsInputError("Add a separate courier account to use a different API address.");
    }
    const settings = accountSettings(account.settings);
    if (apiBaseUrl !== undefined) {
      delete settings.apiBaseUrl;
      Object.assign(settings, connectionSettings(account.provider, apiBaseUrl));
    }
    const saved = await db.courierAccount.updateMany({
      where: { id, shop, updatedAt: account.updatedAt, tokenCiphertext: account.tokenCiphertext },
      data: {
        tokenCiphertext: sealCredentials(account, credentials),
        ...(apiBaseUrl !== undefined ? { settings } : {}),
        connectionStatus: "CONFIGURED", lastCheckedAt: null, lastError: null, directBookingEnabled: false,
      },
    });
    if (!saved.count) throw new LogisticsInputError("The account changed. Reload the page and try again.");
    if (account.provider === "CALL_COURIER") return "Tracking added. Check whether Call Courier is reachable.";
    return "Credentials replaced. Check the connection to verify them. Direct booking was switched off.";
  }

  const connector = connectorForAccount(account, checkCapability(account.provider));
  let message: string | null = null;
  try {
    await connector.checkConnection();
  } catch (error) {
    if (!(error instanceof CourierRequestError)) throw error;
    message = error.message;
  }
  const checked = await db.courierAccount.updateMany({
    where: { id, shop, status: "ACTIVE", tokenCiphertext: account.tokenCiphertext },
    data: {
      connectionStatus: message ? "ERROR" : "VERIFIED", lastCheckedAt: new Date(), lastError: message,
      ...(message ? { directBookingEnabled: false } : {}),
    },
  });
  if (!checked.count) throw new LogisticsInputError("The account changed during the check. Check it again.");
  if (message) throw new LogisticsInputError(message);
  if (account.provider === "CALL_COURIER") {
    return "Call Courier is reachable. This is reachability only: it cannot verify your account.";
  }
  return `${courierProvider(account.provider).name} accepted the merchant connection.`;
}

// Any declared capability implies a working connector; use the first one to reach connectorFor.
function checkCapability(provider: string): CourierCapability {
  const [first] = courierProvider(provider).capabilities;
  if (!first) throw new LogisticsInputError("Use the courier portal batch and CSV import for this courier.");
  return first;
}

export function parseSettings(provider: string, input: Record<string, string>): CourierSettings {
  const { settingsFields } = courierProvider(provider);
  const settings: CourierSettings = {};
  if (settingsFields.includes("originCity") && input.originCity) {
    if (input.originCity.length > 60) throw new LogisticsInputError("Enter an origin city of at most 60 characters.");
    settings.originCity = input.originCity;
  }
  if (settingsFields.includes("serviceType") && input.serviceType) {
    if (input.serviceType.length > 40) throw new LogisticsInputError("Enter a service type of at most 40 characters.");
    settings.serviceType = input.serviceType;
  }
  if (settingsFields.includes("defaultWeightGrams") && input.defaultWeightGrams) {
    if (!/^\d{1,6}$/.test(input.defaultWeightGrams) || Number(input.defaultWeightGrams) < 1) {
      throw new LogisticsInputError("Enter the default parcel weight in grams, from 1 to 999999.");
    }
    settings.defaultWeightGrams = Number(input.defaultWeightGrams);
  }
  if (settingsFields.includes("shipperProfileId") && input.shipperProfileId) {
    settings.shipperProfileId = input.shipperProfileId;
  }
  if (input.autoFulfill === "on") settings.autoFulfill = true;
  return settings;
}

export async function saveAccountSettings(shop: string, id: string, input: Record<string, string>) {
  const account = await db.courierAccount.findFirst({ where: { id, shop }, select: { provider: true, settings: true, updatedAt: true, tokenCiphertext: true } });
  if (!account) throw new LogisticsInputError("Choose an account from this store.");
  const settings = parseSettings(account.provider, input);
  const { apiBaseUrl } = accountSettings(account.settings);
  if (apiBaseUrl) settings.apiBaseUrl = apiBaseUrl;
  if (settings.shipperProfileId) {
    const profile = await db.shipperProfile.findFirst({ where: { shop, id: settings.shipperProfileId }, select: { id: true } });
    if (!profile) throw new LogisticsInputError("Choose a shipper profile from this store.");
  }
  const saved = await db.courierAccount.updateMany({
    where: { id, shop, updatedAt: account.updatedAt, tokenCiphertext: account.tokenCiphertext }, data: { settings },
  });
  if (!saved.count) throw new LogisticsInputError("The account changed. Reload the page and try again.");
  return "Courier settings saved.";
}

export async function setDirectBooking(shop: string, id: string, enabled: boolean) {
  const account = await db.courierAccount.findFirst({ where: { id, shop } });
  if (!account) throw new LogisticsInputError("Choose an account from this store.");
  if (enabled) {
    if (!hasCapability(account.provider, "book")) {
      throw new LogisticsInputError("This courier does not support booking through the app yet. Use the portal batch.");
    }
    if (account.status !== "ACTIVE" || account.connectionStatus !== "VERIFIED") {
      throw new LogisticsInputError("Check the connection successfully and keep the account active before enabling direct booking.");
    }
    const settings = accountSettings(account.settings);
    if (!settings.shipperProfileId || !settings.originCity) {
      throw new LogisticsInputError("Choose a shipper profile and enter the origin city before enabling direct booking.");
    }
  }
  await db.courierAccount.updateMany({
    where: { id, shop, ...(enabled ? { status: "ACTIVE", connectionStatus: "VERIFIED" } : {}) },
    data: { directBookingEnabled: enabled },
  });
  return enabled
    ? "Direct booking enabled. Book one test order and confirm it in the courier portal before bulk booking."
    : "Direct booking disabled.";
}
