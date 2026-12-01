import assert from "node:assert/strict";
import test from "node:test";
import { isValidEncryptionKey, parseAppToml, validateProductionEnv } from "../scripts/preflight-checks";

const key = Buffer.alloc(32, 7).toString("base64");
const good = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://user:pw@db.internal:5432/app",
  SHOPIFY_APP_URL: "https://ops.shop.pk",
  SHOPIFY_API_KEY: "k",
  SHOPIFY_API_SECRET: "s",
  SHOPIFY_APP_HANDLE: "ops-app",
  OPERATIONS_ENCRYPTION_KEY: key,
  SCOPES: "read_orders,write_orders",
  OPERATIONS_TRUSTED_PROXY_HOPS: "1",
};
const toml = { applicationUrl: "https://ops.shop.pk", redirectUrls: ["https://ops.shop.pk/auth/callback"] };

test("a complete production config passes without warnings", () => {
  const result = validateProductionEnv(good, toml);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});

test("unset or zero proxy hops only warn in production", () => {
  for (const hops of [undefined, "", "0"]) {
    const result = validateProductionEnv({ ...good, OPERATIONS_TRUSTED_PROXY_HOPS: hops }, toml);
    assert.deepEqual(result.errors, []);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /OPERATIONS_TRUSTED_PROXY_HOPS/);
  }
  const dev = validateProductionEnv({ ...good, NODE_ENV: "development", OPERATIONS_TRUSTED_PROXY_HOPS: undefined }, toml);
  assert.equal(dev.warnings.some((warning) => warning.includes("OPERATIONS_TRUSTED_PROXY_HOPS")), false);
});

test("proxy hops must be an integer from 0 to 3", () => {
  for (const hops of ["4", "-1", "1.5", "abc", "01", "1 "]) {
    const result = validateProductionEnv({ ...good, OPERATIONS_TRUSTED_PROXY_HOPS: hops }, toml);
    const valid = hops.trim() === "1";
    assert.equal(result.errors.some((error) => error.includes("OPERATIONS_TRUSTED_PROXY_HOPS")), !valid, hops);
  }
  for (const hops of ["0", "1", "2", "3"]) {
    assert.deepEqual(validateProductionEnv({ ...good, OPERATIONS_TRUSTED_PROXY_HOPS: hops }, toml).errors, []);
  }
});

test("encryption key must decode to exactly 32 bytes", () => {
  assert.equal(isValidEncryptionKey(key), true);
  assert.equal(isValidEncryptionKey(Buffer.alloc(16).toString("base64")), false);
  assert.equal(isValidEncryptionKey(Buffer.alloc(33).toString("base64")), false);
  assert.equal(isValidEncryptionKey("not base64!"), false);
  assert.equal(isValidEncryptionKey(undefined), false);
});

test("bad values are reported and secrets are never printed", () => {
  const secret = "super-secret-value-123";
  const result = validateProductionEnv({
    NODE_ENV: "production",
    DATABASE_URL: "mysql://u:" + secret + "@h/db",
    SHOPIFY_APP_URL: "http://example.com",
    SHOPIFY_API_SECRET: secret,
    OPERATIONS_ENCRYPTION_KEY: secret,
    SHOPIFY_APP_HANDLE: "Bad Handle",
    WHATSAPP_WEBHOOK_SECRET: secret,
    PORT: "99999",
  }, toml);
  assert.ok(result.errors.length >= 6);
  for (const message of [...result.errors, ...result.warnings, ...result.notes]) assert.equal(message.includes(secret), false);
});

test("SHOPIFY_APP_URL must be https and not a placeholder", () => {
  for (const url of ["https://example.com", "https://shop.example.com", "http://ops.shop.pk", "https://localhost", "https://10.0.0.1", "https://ops.shop.pk/path"]) {
    assert.ok(validateProductionEnv({ ...good, SHOPIFY_APP_URL: url }, undefined).errors.some((e) => e.includes("SHOPIFY_APP_URL")), url);
  }
});

test("shopify.app.toml placeholders and mismatches fail, missing file warns", () => {
  const placeholder = parseAppToml('application_url = "https://example.com"\nredirect_urls = [ "https://example.com/auth/callback" ]');
  assert.deepEqual(placeholder?.redirectUrls, ["https://example.com/auth/callback"]);
  assert.ok(validateProductionEnv(good, placeholder).errors.some((e) => e.includes("shopify.app.toml")));
  assert.ok(validateProductionEnv(good, { ...toml, applicationUrl: "https://other.shop.pk" }).errors.some((e) => e.includes("shopify.app.toml")));
  assert.equal(validateProductionEnv(good, null).errors.length, 0);
  assert.ok(validateProductionEnv(good, null).warnings.some((w) => w.includes("shopify.app.toml")));
});

test("WhatsApp variables must be set together with distinct values", () => {
  assert.ok(validateProductionEnv({ ...good, WHATSAPP_WEBHOOK_SECRET: "a" }, toml).errors.length > 0);
  assert.ok(validateProductionEnv({ ...good, WHATSAPP_WEBHOOK_SECRET: "a", WHATSAPP_WEBHOOK_VERIFY_TOKEN: "a" }, toml).errors.length > 0);
  assert.deepEqual(validateProductionEnv({ ...good, WHATSAPP_WEBHOOK_SECRET: "a", WHATSAPP_WEBHOOK_VERIFY_TOKEN: "b" }, toml).errors, []);
});
