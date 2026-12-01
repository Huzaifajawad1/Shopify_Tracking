import assert from "node:assert/strict";
import test from "node:test";
import { TraxConnector, mapTraxStatus } from "../../app/services/couriers/adapters/trax.server";
import { CourierRequestError } from "../../app/services/couriers/http.server";
import { courierProviders } from "../../app/services/couriers/providers";
import type { CourierBookingRequest } from "../../app/services/couriers/types";

const credentials = { apiKey: "trax-secret-key", productTypeId: "5", defaultEmail: "shop@example.com" };
type Call = { url: URL; method: string; body: Record<string, unknown> | null; auth: string | null };

function connector(routes: Record<string, () => Response>, creds: Record<string, string> = credentials) {
  const calls: Call[] = [];
  const fake = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({
      url, method: init?.method ?? "GET", auth: new Headers(init?.headers).get("authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    const route = routes[url.pathname.replace("/api/", "")];
    return route ? route() : new Response("missing", { status: 404 });
  }) as typeof fetch;
  return { calls, trax: new TraxConnector(creds, fake) };
}

const cities = () => Response.json({ status: 0, cities: [
  { id: 1, name: "Karachi", delivery: { Regular: ["Rush", "Swift"] } },
  { id: 2, name: "Lahore", delivery: { Regular: ["Rush"] } },
] });
const pickups = () => Response.json({ status: 0, pickup_addresses: [{ id: 123, address: "x", city: "Lahore" }] });

const booking = (overrides: Partial<CourierBookingRequest> = {}): CourierBookingRequest => ({
  orderReference: "#1001", idempotencyKey: "k1",
  consignee: { name: "Ali Khan", phone: "03001234567", address1: "House 1", address2: "", city: "Karachi" },
  destinationCity: { name: " karachi " }, codMinor: 250_000n, currency: "PKR", pieces: 1, weightGrams: 500,
  productDescription: "Shirt", specialInstructions: "", serviceType: "Rush",
  shipper: { businessName: "Shop", contactName: "O", contactPhone: "0300", pickupAddress: "Lahore", originCity: "Lahore" },
  ...overrides,
});

test("Trax is secondary evidence with visible help on credential fields", () => {
  const entry = courierProviders.TRAX;
  assert.equal(entry.apiEvidence, "secondary");
  assert.ok(entry.credentialFields.every((field) => /unverified/.test(field.help ?? "")));
});

test("Trax treats status 0 as success and any other status as a rejection despite HTTP 200", async () => {
  const ok = connector({ cities });
  await ok.trax.checkConnection();
  assert.equal(ok.calls[0].auth, "trax-secret-key");
  const bad = connector({ cities: () => Response.json({ status: 1, message: "API Token (Authorization) is Missing." }) });
  await assert.rejects(bad.trax.checkConnection(), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /Authorization/.test(error.message));
  const odd = connector({ cities: () => Response.json({ cities: [] }) });
  await assert.rejects(odd.trax.checkConnection(), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
  const stringZero = connector({ cities: () => Response.json({ status: "0", cities: [] }) });
  await stringZero.trax.checkConnection();
});

test("Trax books with resolved city and pickup IDs and whole-rupee COD", async () => {
  const { trax, calls } = connector({ cities, pickup_addresses: pickups, "shipment/book": () => Response.json({ status: 0, tracking_number: "TRX1" }) });
  const result = await trax.book(booking());
  assert.deepEqual(result, { trackingNumber: "TRX1", courierReference: "#1001", labelAvailable: true });
  const body = calls.at(-1)!.body!;
  assert.equal(body.consignee_city_id, 1);
  assert.equal(body.pickup_address_id, 123);
  assert.equal(body.amount, 2500);
  assert.equal(body.payment_mode_id, 1);
  assert.equal(body.shipping_mode_id, 1);
  assert.equal(body.item_product_type_id, 5);
  assert.match(String(body.pickup_date), /^\d{4}-\d\d-\d\d$/);
  const spaced = connector({ cities, pickup_addresses: pickups, "shipment/book": () => Response.json({ status: 0, "tracking number": "TRX2" }) });
  assert.equal((await spaced.trax.book(booking())).trackingNumber, "TRX2");
});

test("Trax booking rejects before calling when data is missing or unsupported", async () => {
  const noType = connector({ cities }, { apiKey: "k" });
  await assert.rejects(noType.trax.book(booking()), /product type ID/);
  const paisa = connector({ cities });
  await assert.rejects(paisa.trax.book(booking({ codMinor: 125_099n })), /whole-rupee/);
  const unknown = connector({ cities, pickup_addresses: pickups });
  await assert.rejects(unknown.trax.book(booking({ destinationCity: { name: "Atlantis" } })), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /no delivery city/.test(error.message));
  const mode = connector({ cities, pickup_addresses: pickups });
  await assert.rejects(mode.trax.book(booking({ serviceType: "Swift", destinationCity: { name: "Lahore" } })), /does not offer/);
  assert.equal(unknown.calls.some((call) => call.url.pathname.endsWith("shipment/book")), false);
});

test("Trax needs exactly one matching pickup address", async () => {
  const many = connector({ cities, pickup_addresses: () => Response.json({ status: 0, pickup_addresses: [
    { id: 1, city: "Lahore" }, { id: 2, city: "Lahore" }] }) });
  await assert.rejects(many.trax.book(booking()), /single pickup address/);
});

test("Trax booking failure is definite for status errors and ambiguous for 5xx or no tracking number", async () => {
  const rejected = connector({ cities, pickup_addresses: pickups, "shipment/book": () => Response.json({ status: 1, message: "Invalid city" }) });
  await assert.rejects(rejected.trax.book(booking()), (error: unknown) =>
    error instanceof CourierRequestError && !error.ambiguous && /Invalid city/.test(error.message));
  const down = connector({ cities, pickup_addresses: pickups, "shipment/book": () => new Response("x", { status: 503 }) });
  await assert.rejects(down.trax.book(booking()), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
  const none = connector({ cities, pickup_addresses: pickups, "shipment/book": () => Response.json({ status: 0 }) });
  await assert.rejects(none.trax.book(booking()), (error: unknown) => error instanceof CourierRequestError && error.ambiguous);
});

test("Trax never echoes the API key", async () => {
  const echo = connector({ cities: () => Response.json({ status: 1, message: "bad key trax-secret-key" }) });
  await assert.rejects(echo.trax.checkConnection(), (error: unknown) => error instanceof Error && !error.message.includes("trax-secret-key"));
  const denied = connector({ cities: () => new Response("no", { status: 403 }) });
  await assert.rejects(denied.trax.checkConnection(), (error: unknown) => error instanceof Error && !error.message.includes("trax-secret-key"));
});

test("Trax tracking uses unix timestamps and maps return-delivered before delivered", async () => {
  assert.equal(mapTraxStatus("Return Delivered"), "RETURNED");
  assert.equal(mapTraxStatus("Return in transit"), "RETURN_IN_TRANSIT");
  assert.equal(mapTraxStatus("Delivered"), "DELIVERED");
  assert.equal(mapTraxStatus("Out for Delivery"), "OUT_FOR_DELIVERY");
  assert.equal(mapTraxStatus("Mystery"), undefined);
  const { trax, calls } = connector({ "shipment/track": () => Response.json({ status: 0, details: { tracking_history: [
    { status: "Delivered", status_reason: "", date_time: "03/04/2026 10:00 AM", timestamp: 1_772_600_000 },
    { status: "Booked", status_reason: "", date_time: "02/04/2026 09:00 AM", timestamp: 1_772_500_000 },
  ] } }) });
  const result = await trax.track("TRX1");
  assert.equal(calls[0].url.searchParams.get("type"), "0");
  assert.equal(result.status, "DELIVERED");
  assert.equal(result.events?.[0].status, "BOOKED");
  assert.equal(result.events?.[1].occurredAt.getTime(), 1_772_600_000_000);
  const mismatch = connector({ "shipment/track": () => Response.json({ status: 0, details: { tracking_number: "OTHER", tracking_history: [] } }) });
  await assert.rejects(mismatch.trax.track("TRX1"), /different tracking number/);
  const failed = connector({ "shipment/track": () => Response.json({ status: 1, message: "Not found" }) });
  await assert.rejects(failed.trax.track("TRX1"), /Not found/);
});

test("Trax labels accept only PDF and point JPEG to the portal", async () => {
  const pdf = connector({ "shipment/air_waybill": () => new Response("%PDF-1.4 x") });
  assert.ok((await pdf.trax.label(["TRX1"])).byteLength > 0);
  assert.equal(pdf.calls[0].url.searchParams.get("type"), "1");
  const jpeg = connector({ "shipment/air_waybill": () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])) });
  await assert.rejects(jpeg.trax.label(["TRX1"]), /JPEG.*portal/);
  await assert.rejects(pdf.trax.label(["a", "b"]), /one parcel at a time/);
});

test("Trax cancel posts the tracking number and honours status 0", async () => {
  const ok = connector({ "shipment/cancel": () => Response.json({ status: 0 }) });
  await ok.trax.cancel("TRX1");
  assert.deepEqual(ok.calls[0].body, { tracking_number: "TRX1" });
  const no = connector({ "shipment/cancel": () => Response.json({ status: 1, message: "Already picked up" }) });
  await assert.rejects(no.trax.cancel("TRX1"), (error: unknown) => error instanceof CourierRequestError && !error.ambiguous);
});
