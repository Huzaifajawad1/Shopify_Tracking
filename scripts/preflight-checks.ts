import { isIP } from "node:net";

export type Env = Record<string, string | undefined>;
export type AppToml = { applicationUrl?: string; redirectUrls: string[] } | null;
export type PreflightResult = { errors: string[]; warnings: string[]; notes: string[] };

const reservedHost = /(?:^|\.)(?:localhost|example|invalid|test|local|example\.com|example\.net|example\.org)$/;

function parseUrl(value: string | undefined) {
  return value && URL.canParse(value) ? new URL(value) : null;
}

function isReservedOrIp(hostname: string) {
  const host = hostname.replace(/\.$/, "");
  return !host.includes(".") || reservedHost.test(host) || Boolean(isIP(host));
}

/** Reads only the two keys preflight needs from shopify.app.toml. Returns null when the text is empty. */
export function parseAppToml(text: string | null | undefined): AppToml {
  if (!text) return null;
  const applicationUrl = /^\s*application_url\s*=\s*"([^"]*)"/m.exec(text)?.[1];
  const list = /^\s*redirect_urls\s*=\s*\[([^\]]*)\]/m.exec(text)?.[1] ?? "";
  const redirectUrls = [...list.matchAll(/"([^"]*)"/g)].map((match) => match[1]);
  return { applicationUrl, redirectUrls };
}

export function isValidEncryptionKey(value: string | undefined) {
  const encoded = value?.trim() ?? "";
  if (!encoded) return false;
  const key = Buffer.from(encoded, "base64");
  return key.length === 32 && key.toString("base64") === encoded;
}

/** Pure validation of the runtime configuration. Never includes a secret value in a message. */
export function validateProductionEnv(env: Env, toml: AppToml | undefined = undefined): PreflightResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];

  const database = parseUrl(env.DATABASE_URL);
  if (!database || !["postgres:", "postgresql:"].includes(database.protocol)
    || (!database.hostname && !database.searchParams.get("host"))) {
    errors.push("DATABASE_URL must be a PostgreSQL connection URL (postgres:// or postgresql://).");
  }

  const app = parseUrl(env.SHOPIFY_APP_URL);
  if (!app || app.protocol !== "https:" || isReservedOrIp(app.hostname)
    || app.username || app.password || app.pathname !== "/" || app.search || app.hash) {
    errors.push("SHOPIFY_APP_URL must be the production HTTPS origin (not example.com, localhost or an IP), without a path, query, or credentials.");
  }

  for (const name of ["SHOPIFY_API_KEY", "SHOPIFY_API_SECRET"] as const) {
    if (!env[name]?.trim()) errors.push(`${name} is required.`);
  }

  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(env.SHOPIFY_APP_HANDLE ?? "")) {
    errors.push("SHOPIFY_APP_HANDLE must be the app's lower-case Shopify handle.");
  }

  if (!isValidEncryptionKey(env.OPERATIONS_ENCRYPTION_KEY)) {
    errors.push("OPERATIONS_ENCRYPTION_KEY must be a base64-encoded 32-byte key (openssl rand -base64 32).");
  }

  const metaSecret = env.WHATSAPP_WEBHOOK_SECRET?.trim();
  const verifyToken = env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim();
  if (Boolean(metaSecret) !== Boolean(verifyToken) || (metaSecret && metaSecret === verifyToken)) {
    errors.push("Set both WHATSAPP_WEBHOOK_SECRET and WHATSAPP_WEBHOOK_VERIFY_TOKEN to distinct values, or leave both unset.");
  }
  if (!metaSecret && !verifyToken) notes.push("WhatsApp callbacks are unconfigured.");

  if (env.SCOPES === undefined || !env.SCOPES.trim()) {
    warnings.push("SCOPES is unset. Set it to the same list as access_scopes.scopes in shopify.app.toml.");
  } else if (env.SCOPES.split(",").some((scope) => !/^[a-z_]+$/.test(scope.trim()) || scope !== scope.trim())) {
    errors.push("SCOPES must be a comma-separated list of scope names with no spaces or empty entries.");
  }

  const custom = env.SHOP_CUSTOM_DOMAIN?.trim();
  if (env.SHOP_CUSTOM_DOMAIN !== undefined && custom !== undefined && custom !== "" && !/^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/i.test(custom)) {
    errors.push("SHOP_CUSTOM_DOMAIN must be a bare host name such as shop.example.pk, or be left unset.");
  }

  const port = env.PORT?.trim();
  if (port !== undefined && port !== "" && !(/^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) {
    errors.push("PORT must be an integer from 1 to 65535, or be left unset.");
  }

  const production = env.NODE_ENV === "production";
  if (!production) warnings.push("NODE_ENV is not production. Set NODE_ENV=production for the web and worker processes.");

  const hopsRaw = env.OPERATIONS_TRUSTED_PROXY_HOPS?.trim();
  if (hopsRaw !== undefined && hopsRaw !== "" && !/^[0-3]$/.test(hopsRaw)) {
    errors.push("OPERATIONS_TRUSTED_PROXY_HOPS must be an integer from 0 to 3, or be left unset.");
  } else if (production && (!hopsRaw || hopsRaw === "0")) {
    warnings.push("OPERATIONS_TRUSTED_PROXY_HOPS is unset or 0. The client IP is unknown, so the public tracking lookup falls back to one shared per-store limit and the per-IP limit is degraded. Set it to 1 only when exactly one reverse proxy you control sets X-Forwarded-For and the app port is not reachable directly.");
  }

  if (toml === null) {
    warnings.push("shopify.app.toml was not found, so application_url and redirect_urls were not checked.");
  } else if (toml) {
    const tomlUrls = [toml.applicationUrl, ...toml.redirectUrls];
    const origin = app?.origin;
    const bad = !toml.applicationUrl || toml.redirectUrls.length === 0 || tomlUrls.some((value) => {
      const url = parseUrl(value);
      return !url || url.protocol !== "https:" || isReservedOrIp(url.hostname) || (origin !== undefined && url.origin !== origin);
    });
    if (bad) {
      errors.push("shopify.app.toml application_url and auth.redirect_urls must be the production HTTPS origin (not example.com) and match SHOPIFY_APP_URL. Set them, then run shopify app deploy before launch.");
    }
  }

  return { errors, warnings, notes };
}
