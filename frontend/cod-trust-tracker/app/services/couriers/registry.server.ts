import { LogisticsInputError } from "../logistics/inputs";
import { openCredentials, type CourierCredentials } from "./credentials.server";
import { PostExConnector } from "./adapters/postex.server";
import { LeopardsConnector } from "./adapters/leopards.server";
import { CallCourierConnector } from "./adapters/call-courier.server";
import { MpConnector } from "./adapters/mp.server";
import { TcsConnector } from "./adapters/tcs.server";
import { TraxConnector } from "./adapters/trax.server";
import { isCourierProvider, type CourierProvider } from "./providers";
import type { CourierConnector, CourierSettings } from "./types";

export type AdapterFactory = (
  credentials: CourierCredentials, request: typeof fetch, settings: CourierSettings,
) => CourierConnector;

// Adapter hook: add one line per provider, `PROVIDER: (c, request, settings) => new XConnector(c, request, settings)`.
// A provider without an entry has no direct API and falls back to the portal batch.
export const adapterFactories: Partial<Record<CourierProvider, AdapterFactory>> = {
  POSTEX: (credentials, request, settings) => new PostExConnector(credentials, request, settings),
  LEOPARDS: (credentials, request, settings) => new LeopardsConnector(credentials, request, settings),
  CALL_COURIER: (credentials, request, settings) => new CallCourierConnector(credentials, request, settings),
  MP: (credentials, request, settings) => new MpConnector(credentials, request, settings),
  TCS: (credentials, request, settings) => new TcsConnector(credentials, request, settings),
  TRAX: (credentials, request, settings) => new TraxConnector(credentials, request, settings),
};

type ConnectorAccount = {
  id: string;
  shop: string;
  provider: string;
  status: string;
  tokenCiphertext: string | null;
  settings?: unknown;
};

export function accountSettings(settings: unknown): CourierSettings {
  return typeof settings === "object" && settings !== null && !Array.isArray(settings) ? settings as CourierSettings : {};
}

const portalOnly = "Use the courier portal batch and CSV import for this courier.";

export function connectorFor(account: ConnectorAccount, request: typeof fetch = fetch): CourierConnector {
  const factory = isCourierProvider(account.provider) ? adapterFactories[account.provider] : undefined;
  if (!factory) throw new LogisticsInputError(portalOnly);
  if (account.status !== "ACTIVE" || !account.tokenCiphertext) {
    throw new LogisticsInputError("Configure an active courier account with credentials. Otherwise use the courier portal batch.");
  }
  let credentials: CourierCredentials;
  try {
    credentials = openCredentials(account, account.tokenCiphertext);
  } catch {
    throw new LogisticsInputError("This account's encrypted credentials are unavailable. Ask the owner to replace them.");
  }
  return factory(credentials, request, accountSettings(account.settings));
}
