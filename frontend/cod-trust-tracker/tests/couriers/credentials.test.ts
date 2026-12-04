import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";

process.env.OPERATIONS_ENCRYPTION_KEY = randomBytes(32).toString("base64");

const { openCredentials, sealCredentials, validateCredentials } = await import("../../app/services/couriers/credentials.server");
const { sealSecret } = await import("../../app/services/secrets.server");
const { connectorFor } = await import("../../app/services/couriers/registry.server");

const account = { shop: "a.myshopify.com", id: "acct-1", provider: "POSTEX" };

test("credential fields round-trip as one encrypted JSON object bound to the account", () => {
  const sealed = sealCredentials(account, { token: "fixture-token", extra: "dropped" });
  assert.ok(!sealed.includes("fixture-token"));
  assert.deepEqual(openCredentials(account, sealed), { token: "fixture-token" });
  assert.throws(() => openCredentials({ ...account, shop: "b.myshopify.com" }, sealed));
  assert.throws(() => openCredentials({ ...account, provider: "TCS" }, sealed));
});

test("a legacy PostEx ciphertext holding a bare token still opens as { token }", () => {
  const legacy = sealSecret("legacy-token-123", JSON.stringify(["courier-token", account.shop, account.provider, account.id]));
  assert.deepEqual(openCredentials(account, legacy), { token: "legacy-token-123" });
  const numeric = sealSecret("123456789", JSON.stringify(["courier-token", account.shop, account.provider, account.id]));
  assert.deepEqual(openCredentials(account, numeric), { token: "123456789" });
});

test("credentials are validated against the provider's fields", () => {
  assert.throws(() => validateCredentials("POSTEX", {}), /token/i);
  assert.throws(() => validateCredentials("POSTEX", { token: "has space" }), /valid format/);
  assert.throws(() => validateCredentials("POSTEX", { token: "a\u0001b" }), /valid format/);
  assert.deepEqual(validateCredentials("POSTEX", { token: " abc " }), { token: "abc" });
});

test("TCS credentials need either a bearer token or the client ID and secret", () => {
  const ecom = { username: "fixture", password: "fixture", customerNo: "12" };
  assert.throws(() => validateCredentials("TCS", ecom), /bearer token or both/);
  assert.throws(() => validateCredentials("TCS", { ...ecom, clientId: "id" }), /bearer token or both/);
  assert.deepEqual(validateCredentials("TCS", { ...ecom, bearerToken: "token" }), { ...ecom, bearerToken: "token" });
  const bearerToken = "t".repeat(2048);
  assert.deepEqual(validateCredentials("TCS", { ...ecom, bearerToken }), { ...ecom, bearerToken });
  const client = { ...ecom, clientId: "id", clientSecret: "secret" };
  assert.deepEqual(validateCredentials("TCS", client), client);
});

test("connectorFor builds the PostEx connector from new and legacy ciphertexts without the network", async () => {
  const requests: Headers[] = [];
  const request: typeof fetch = async (_input, init) => {
    requests.push(new Headers(init?.headers));
    return Response.json({ statusCode: "200", dist: [{ operationalCityName: "Karachi" }] });
  };
  const modern = { ...account, status: "ACTIVE", tokenCiphertext: sealCredentials(account, { token: "new-token" }) };
  await connectorFor(modern, request).checkConnection();
  const legacy = {
    ...account, status: "ACTIVE",
    tokenCiphertext: sealSecret("old-token", JSON.stringify(["courier-token", account.shop, account.provider, account.id])),
  };
  await connectorFor(legacy, request).checkConnection();
  assert.deepEqual(requests.map((headers) => headers.get("token")), ["new-token", "old-token"]);
});
