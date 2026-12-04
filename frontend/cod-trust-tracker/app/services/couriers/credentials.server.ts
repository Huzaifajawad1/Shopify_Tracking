import { openSecret, sealSecret } from "../secrets.server";
import { LogisticsInputError } from "../logistics/inputs";
import { courierProvider, type CredentialField } from "./providers";

export type CourierCredentials = Record<string, string>;
type CredentialScope = { shop: string; id: string; provider: string };

// Bound to shop, provider and account id. Unchanged from the single-token format so old rows still open.
export function credentialContext(account: CredentialScope) {
  return JSON.stringify(["courier-token", account.shop, account.provider, account.id]);
}

function validField(field: CredentialField, value: string) {
  if (value.length > (field.maxLength ?? 1024) || [...value].some((char) => char < " " || char === "\u007f")) return false;
  return field.pattern ? new RegExp(`^(?:${field.pattern})$`).test(value) : value.length > 0;
}

/** Keep only the provider's declared fields, trimmed, and reject anything missing or malformed. */
export function validateCredentials(provider: string, input: Record<string, string | undefined>): CourierCredentials {
  const { credentialFields, name } = courierProvider(provider);
  const result: CourierCredentials = {};
  for (const field of credentialFields) {
    const value = (input[field.key] ?? "").trim();
    if (!value) {
      if (field.optional) continue;
      throw new LogisticsInputError(`Enter the ${name} ${field.label.toLowerCase()}.`);
    }
    if (!validField(field, value)) {
      throw new LogisticsInputError(`The ${name} ${field.label.toLowerCase()} is not in a valid format.`);
    }
    result[field.key] = value;
  }
  if (provider === "TCS" && !result.bearerToken && !(result.clientId && result.clientSecret)) {
    throw new LogisticsInputError("Enter a TCS bearer token or both the client ID and client secret.");
  }
  return result;
}

export function sealCredentials(account: CredentialScope, credentials: CourierCredentials) {
  const checked = validateCredentials(account.provider, credentials);
  try {
    return sealSecret(JSON.stringify(checked), credentialContext(account));
  } catch {
    throw new LogisticsInputError("Encrypted credential storage is unavailable. Ask the app administrator to configure it.");
  }
}

/** Opens a credential record. A legacy PostEx ciphertext holds the bare token, not JSON. */
export function openCredentials(account: CredentialScope, ciphertext: string): CourierCredentials {
  const plain = openSecret(ciphertext, credentialContext(account));
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain);
  } catch {
    return { token: plain };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { token: plain };
  const entries = Object.entries(parsed);
  if (!entries.every(([, value]) => typeof value === "string")) return { token: plain };
  return Object.fromEntries(entries) as CourierCredentials;
}
