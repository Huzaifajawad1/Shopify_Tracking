import assert from "node:assert/strict";
import { test } from "node:test";
import { clientIp, normalizePkPhone, normalizedOrderNumber, orderNameCandidates } from "../app/services/tracking-lookup";
import { classifyShopifyError, shopifyErrorCodes, ShopifyRequestError } from "../app/services/shopify-errors";
import { phoneMatches, readOrderPhones } from "../app/services/tracking-lookup.server";

test("normalises every Pakistani mobile spelling to one form", () => {
  for (const value of ["03001234567", "0300 1234567", "0300-123-4567", "+923001234567", "923001234567", "+92 300 1234567", "00923001234567", "(0300) 1234567"]) {
    assert.equal(normalizePkPhone(value), "923001234567", value);
  }
});

test("rejects numbers that are not Pakistani mobiles", () => {
  for (const value of ["", "0421234567", "3001234567x", "0300123456", "+14155550123", "0200 1234567", "abc", 5, null, "9".repeat(60)]) {
    assert.equal(normalizePkPhone(value), null, String(value));
  }
});

test("order numbers: # optional, case folded, junk rejected", () => {
  assert.deepEqual(orderNameCandidates("#1001"), ["#1001", "1001"]);
  assert.equal(normalizedOrderNumber(" 1001 "), "#1001");
  assert.equal(normalizedOrderNumber("pk-77"), "#PK-77");
  for (const value of ["", "#", "10 01", "1001'; --", "x".repeat(40), undefined]) assert.equal(normalizedOrderNumber(value), null);
});

test("client IP is only read through trusted proxy hops", () => {
  const headers = new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.9, 10.0.0.2" });
  assert.equal(clientIp(headers, 0), null);
  assert.equal(clientIp(headers, 1), "10.0.0.2");
  assert.equal(clientIp(headers, 2), "203.0.113.9");
  assert.equal(clientIp(headers, 9), null);
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "not an ip" }), 1), null);
  assert.equal(clientIp(new Headers(), 1), null);
});

test("phone comparison matches order or shipping phone in any format and nothing else", () => {
  assert.equal(phoneMatches("923001234567", ["+92 300 1234567"]), true);
  assert.equal(phoneMatches("923001234567", [null as unknown as string, "0300-9999999", "03001234567"]), true);
  assert.equal(phoneMatches("923001234567", ["03001234568"]), false);
  assert.equal(phoneMatches("923001234567", []), false);
  assert.equal(phoneMatches("923001234567", ["garbage"]), false);
});

const client = (response: () => Response | Promise<Response>) => ({ graphql: async () => response() });

test("reads phones from the order and the shipping address", async () => {
  const result = await readOrderPhones(client(() => Response.json({ data: { nodes: [{ phone: "0300", shippingAddress: { phone: "0301" } }] } })), "gid://shopify/Order/1");
  assert.deepEqual(result, { ok: true, phones: ["0300", "0301"] });
});

test("classifies Shopify refusals: permission versus temporary", async () => {
  const gid = "gid://shopify/Order/1";
  const denied = await readOrderPhones(client(() => Response.json({ errors: [{ message: "This app is not approved to access the Order object.", extensions: { code: "ACCESS_DENIED" } }] })), gid);
  assert.deepEqual(denied, { ok: false, reason: "permission", classification: "permission", codes: ["ACCESS_DENIED"] });
  assert.deepEqual(await readOrderPhones(client(() => new Response("no", { status: 403 })), gid), { ok: false, reason: "permission", classification: "permission", codes: ["HTTP_403"] });
  assert.deepEqual(await readOrderPhones(client(() => new Response("no", { status: 502 })), gid), { ok: false, reason: "temporary", classification: "temporary", codes: ["HTTP_502"] });
  assert.deepEqual(await readOrderPhones(client(() => Response.json({ errors: [{ message: "Throttled" }] })), gid), { ok: false, reason: "temporary", classification: "temporary", codes: [] });
  assert.deepEqual(await readOrderPhones(client(() => { throw new Error("network"); }), gid), { ok: false, reason: "temporary", classification: "temporary", codes: [] });
});

const thrownGraphqlError = (graphQLErrors: unknown[]) => Object.assign(new Error("An error occurred"), {
  name: "GraphqlQueryError", response: { status: 200 }, headers: {},
  body: { errors: { networkStatusCode: 200, message: "An error occurred while fetching from the API.", graphQLErrors } },
});

test("a thrown GraphqlQueryError with ACCESS_DENIED is a permission failure carrying only codes", async () => {
  const gid = "gid://shopify/Order/1";
  const denied = await readOrderPhones({ graphql: async () => {
    throw thrownGraphqlError([{ message: "This app is not approved to access the Order.phone field (buyer 0300 1234567).", extensions: { code: "ACCESS_DENIED" } }]);
  } }, gid);
  assert.deepEqual(denied, { ok: false, reason: "permission", classification: "permission", codes: ["ACCESS_DENIED"] });
  assert.ok(!JSON.stringify(denied).includes("1234567"));
  const throttled = await readOrderPhones({ graphql: async () => { throw thrownGraphqlError([{ message: "Throttled", extensions: { code: "THROTTLED" } }]); } }, gid);
  assert.deepEqual(throttled, { ok: false, reason: "temporary", classification: "throttled", codes: ["THROTTLED"] });
  const http = await readOrderPhones({ graphql: async () => { throw Object.assign(new Error("x"), { response: { code: 403, body: {} } }); } }, gid);
  assert.equal(http.ok === false && http.reason, "permission");
});

test("classifyShopifyError covers thrown, returned and unknown failures", () => {
  assert.equal(classifyShopifyError(thrownGraphqlError([{ message: "Access denied for tagsAdd field.", extensions: { code: "ACCESS_DENIED" } }])), "permission");
  assert.equal(classifyShopifyError(thrownGraphqlError([{ message: "Protected customer data is not approved for this app." }])), "permission");
  assert.equal(classifyShopifyError(thrownGraphqlError([{ message: "Field 'x' doesn't exist" }])), "temporary");
  assert.equal(classifyShopifyError({ response: { code: 401 } }), "permission");
  assert.equal(classifyShopifyError({ response: { code: 429 } }), "throttled");
  assert.equal(classifyShopifyError({ body: { errors: [{ extensions: { code: "THROTTLED" } }] } }), "throttled");
  assert.equal(classifyShopifyError(new ShopifyRequestError("m", "permission", ["ACCESS_DENIED"])), "permission");
  assert.equal(classifyShopifyError(new Error("network")), "temporary");
  assert.equal(classifyShopifyError(null), "temporary");
  assert.deepEqual(shopifyErrorCodes(thrownGraphqlError([{ message: "secret 0300", extensions: { code: "ACCESS_DENIED" } }, { extensions: { code: "bad code!" } }])), ["ACCESS_DENIED"]);
});

test("last status update uses the latest applied event when it is later than statusAt", async () => {
  const { lastStatusUpdate } = await import("../app/services/tracking-lookup");
  const orderDate = new Date("2026-12-01T04:23:00+05:00");
  const registered = new Date("2026-12-01T04:30:00+05:00");
  assert.equal(lastStatusUpdate(orderDate, [{ occurredAt: registered }]).getTime(), registered.getTime());
  assert.equal(lastStatusUpdate(orderDate, []).getTime(), orderDate.getTime());
  assert.equal(lastStatusUpdate(registered, [{ occurredAt: orderDate }]).getTime(), registered.getTime());
});
